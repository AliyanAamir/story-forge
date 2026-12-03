import React, {lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Agent, call, Clip, Gesture, Commit, Direction, end, on, op, Project, Snapshot, tc, projectDuration} from './api';
import {Timeline} from './components/Timeline';
import {Preview, PreviewHandle} from './components/Preview';
import {LeftPanel} from './components/LeftPanel';
import {AgentPanel} from './components/AgentPanel';
import {Inspector} from './components/Inspector';
import {ProjectPicker, SettingsModal, HistoryModal, OpenIntent, ExportModal, ExportOpts, LeaveDialog} from './components/Modals';
import {Avatar} from './components/Avatar';
import {Icon} from './components/Icon';
import {Splitter, useLayout, PANEL_ORDER, PanelId, Dock} from './components/Layout';
import {VisualMode} from './components/VisualMode';
import type {SceneMode} from './components/Preview';

const TITLE_OF: Record<string, string> = {library: 'Library', inspector: 'Clip inspector', agents: 'Agents'};
import {ExportDock, ExportState} from './components/ExportDock';
import {Job, QueueDrawer} from './components/Queue';
import {MenuBar, TopMenu} from './components/MenuBar';
// the Canvas loads the first time it opens
const Canvas = lazy(() => import('./components/Canvas').then((m) => ({default: m.Canvas})));

type Toast = {id: number; text: string; kind: 'error' | 'info'; ms: number; leaving?: boolean};
const MEDIA_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg|flac|png|jpe?g|webp|gif|svg)$/i;

export function App() {
  const [opened, setOpened] = useState<{name: string; previewUrl: string} | null>(null);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [gestures, setGestures] = useState<Gesture[]>([]);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [directions, setDirections] = useState<Direction[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [modal, setModal] = useState<'settings' | 'history' | 'export' | null>(null);
  const [history, setHistory] = useState<Commit[]>([]);
  // scenes made with the old engine (Remotion) that are not converted to HyperFrames yet
  const [pending, setPending] = useState<string[]>([]);
  const [converting, setConverting] = useState(false);
  const [exporting, setExporting] = useState<ExportState | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  // "Text behind subject": the clip being set up, from a clip's right-click menu or the Clip menu
  const [behindFor, setBehindFor] = useState<string | null>(null);
  useEffect(() => {
    const o = (e: Event) => setBehindFor((e as CustomEvent<string>).detail);
    window.addEventListener('vs-behind-text', o);
    return () => window.removeEventListener('vs-behind-text', o);
  }, []);
  const [canvasOpen, setCanvasOpen] = useState(false);
  useEffect(() => {
    const o = () => setCanvasOpen(true);
    window.addEventListener('vs-canvas', o);
    return () => window.removeEventListener('vs-canvas', o);
  }, []);
  const [auth, setAuth] = useState<{mode: string; hasSecret: boolean}>({mode: 'local', hasSecret: false});
  const preview = useRef<PreviewHandle>(null);
  const endedExports = useRef(new Set<string>());
  const [layout, setLayout, resetLayout] = useLayout();
  const [dockHint, setDockHint] = useState<Dock | null>(null);
  const [sceneMode, setSceneMode] = useState<SceneMode | null>(null);
  const [sceneNonce, setSceneNonce] = useState(0);
  const [visualMode, setVisualMode] = useState(false);
  const [focusComposer, setFocusComposer] = useState(0);
  const project = snap?.project;
  // the playhead changes every frame while playing; panels read it through this instead of re-rendering
  const [winW, setWinW] = useState(window.innerWidth);
  useEffect(() => {
    const r = () => setWinW(window.innerWidth);
    window.addEventListener('resize', r);
    return () => window.removeEventListener('resize', r);
  }, []);
  const frameRef = useRef(0);
  frameRef.current = frame;
  const getFrame = useCallback(() => frameRef.current, []);
  const selectedClips = useMemo(() => (project ? project.clips.filter((c) => selection.includes(c.id)) : []), [project, selection]);
  const onCollapseAgents = useCallback(() => setLayout({agentOpen: false}), [setLayout]);
  const onAgentView = useCallback((agentView: 'sidebar' | 'full') => setLayout({agentView}), [setLayout]);
  const onFinished = useCallback(async () => setHistory(await call('history')), []);

  // toasts bounce in, drain a timer bar, then drop out; click one to dismiss it early
  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.map((x) => (x.id === id ? {...x, leaving: true} : x)));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 320);
  }, []);
  const toast = useCallback((text: string, kind: Toast['kind'] = 'error') => {
    const id = Date.now() + Math.random();
    const ms = kind === 'error' ? 7000 : 4000;
    setToasts((t) => [...t.slice(-3), {id, text, kind, ms}]);
    setTimeout(() => dismiss(id), ms);
  }, [dismiss]);

  // every main-process call goes through here so failures surface as toasts
  const run = useCallback(async <T,>(p: Promise<T>): Promise<T | undefined> => {
    try {
      return await p;
    } catch (e: any) {
      toast(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  }, [toast]);

  useEffect(() => {
    call('auth:get').then(setAuth);
    call<boolean>('window:fullscreen').then((f) => document.body.classList.toggle('fullscreen', f), () => {});
    const offs = [
      on('project', setSnap),
      on('agent', (a: Agent) => setAgents((list) => {
        const i = list.findIndex((x) => x.id === a.id);
        return i < 0 ? [a, ...list] : list.map((x) => (x.id === a.id ? a : x));
      })),
      on('agents-cleared', (keep: string[]) => setAgents((list) => list.filter((a) => keep.includes(a.id)))),
      on('scenes', () => (preview.current?.refresh(), setSceneNonce((n) => n + 1), call<string[]>('project:pending').then(setPending, () => {}))),
      // each real agent edit shows a cursor for ~2.4s, then it is gone
      on('gesture', (g: Gesture) => {
        setGestures((l) => [...l.slice(-12), g]);
        setTimeout(() => setGestures((l) => l.filter((x) => x.id !== g.id)), 2400);
      }),
      on('queue', setJobs),
      on('window:fullscreen', (f: boolean) => document.body.classList.toggle('fullscreen', f)),
      // an agent saved a preset or file: the Library lists refresh
      on('library-changed', (s: {kind: string; title?: string; file?: string}) => (window.dispatchEvent(new Event('vs-library')), s.kind === 'preset' && toast(`Saved preset "${s.title}" to your Library`, 'info'))),
      // queued exports report under their own job id: a new id means the next export in line started
      on('export:progress', (p: {progress: number; stage?: ExportState['stage']; rendered?: number; total?: number; job?: string}) => !(p.job && endedExports.current.has(p.job)) && setExporting((x) => {
        // a cancel in progress keeps the card on "Cancelling" until the end event
        if (x?.cancelling && x.stage !== 'done' && x.stage !== 'failed' && (!p.job || !x.job || x.job === p.job)) return x;
        const fresh = !x || (p.job && x.job && x.job !== p.job) || x.stage === 'done' || x.stage === 'failed';
        const base: ExportState = fresh ? {progress: 0, stage: 'preparing', startedAt: Date.now(), format: x?.format ?? 'video', job: p.job} : {...x!, job: x!.job ?? p.job};
        return {...base, ...p, stage: p.stage ?? 'rendering'};
      })),
      // the export ended (done, failed or stopped): close out its card even if late progress events trail behind
      on('export:end', (e: {job: string; out?: string; error?: string}) => {
        endedExports.current.add(e.job);
        setExporting((x) => {
          if (!x || (x.job && x.job !== e.job)) return x;
          if (e.out) return {...x, progress: 1, stage: 'done', out: e.out, cancelling: false};
          const stopped = /Export stopped/.test(e.error ?? '');
          setTimeout(() => setExporting((y) => (y?.stage === 'failed' && y.job === e.job ? null : y)), stopped ? 2500 : 12000);
          return {...x, stage: 'failed', cancelling: stopped, error: e.error};
        });
      }),
      // an agent waiting on the user: open the agents panel so its question is in view
      on('ask', (q: {name: string; question: string}) => {
        setLayout({agentOpen: true});
        toast(`${q.name} is asking you: ${q.question.length > 110 ? `${q.question.slice(0, 110)}…` : q.question}`, 'info');
      }),
    ];
    return () => offs.forEach((f) => f());
  }, []);

  const [autoBrief, setAutoBrief] = useState<{text: string; n: number} | null>(null);
  const [dragging, setDragging] = useState(false);

  // Files dragged from Finder: show drop zones; a drop that lands nowhere must not navigate the window to the file.
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => files(e) && (depth++, setDragging(true));
    const leave = (e: DragEvent) => files(e) && (depth = Math.max(0, depth - 1)) === 0 && setDragging(false);
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => (e.preventDefault(), (depth = 0), setDragging(false));
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
  const droppedPaths = (e: React.DragEvent) => {
    const all = [...e.dataTransfer.files].map((f) => window.studio.pathForFile(f)).filter(Boolean);
    const ok = all.filter((p) => MEDIA_EXT.test(p));
    if (all.length > ok.length) toast(`Skipped ${all.length - ok.length} file${all.length - ok.length > 1 ? 's' : ''} that aren't video, audio or images`, 'info');
    return ok;
  };
  const open = async (name: string, intent?: OpenIntent) => {
    const r = await run(call('project:open', name));
    if (!r) return;
    setOpened({name: r.name, previewUrl: r.previewUrl});
    setSnap({project: r.project, canUndo: r.canUndo, canRedo: r.canRedo});
    setHistory(r.history);
    setPending(r.pendingConversion ?? []);
    setAgents(r.agents ?? []);
    call<Job[]>('queue:list').then(setJobs, () => setJobs([]));
    setSelection([]);
    setFrame(0);
    // launcher shortcuts: plan a brief right away, or go straight to importing footage
    if (intent?.brief) setAutoBrief({text: intent.brief, n: Date.now()});
    if (intent?.importMedia) run(call('media:pick', {place: true, at: 0}));
    if (intent?.files?.length) run(call('media:import', intent.files, {place: true, at: 0}));
  };

  const seek = useCallback((f: number) => {
    const max = project ? Math.max(0, projectDuration(project) - 1) : 0;
    const v = Math.max(0, Math.min(Math.round(f), max));
    setFrame(v);
    preview.current?.seek(v);
  }, [project]);

  const doOp = useCallback((name: string, args: object) => run(op(name, args)), [run]);
  // a click on something in the video selects its clip (shift adds); a click on empty space clears
  const onPick = useCallback((id: string | null, add: boolean) => setSelection((s) => (!id ? (add ? s : []) : add ? (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : [id])), []);

  const splitAtPlayhead = useCallback(() => {
    if (!project) return;
    const targets = (selection.length ? project.clips.filter((c) => selection.includes(c.id)) : project.clips).filter((c) => c.start < frame && end(c) > frame);
    if (!targets.length) return toast('Nothing under the playhead to split', 'info');
    targets.forEach((c) => doOp('splitClip', {id: c.id, frame}));
  }, [project, selection, frame, doOp, toast]);

  const deleteSelection = useCallback((ripple: boolean) => {
    if (selection.length) doOp('deleteClips', {ids: selection, ripple}).then(() => setSelection([]));
  }, [selection, doOp]);

  const addText = useCallback(async () => {
    const id = await doOp('addClip', {clip: {type: 'text', text: 'Your text', start: frame, duration: (project?.fps ?? 30) * 3, fontSize: 72, align: 'bottom', name: 'Text'}});
    if (typeof id === 'string') setSelection([id]);
  }, [doOp, frame, project]);

  // "Ask in chat" on an agent card or "Ask an agent" on media: make sure the agent panel is open (the panel inserts the tags)
  useEffect(() => {
    const show = () => setLayout({agentOpen: true});
    window.addEventListener('vs-mention', show);
    window.addEventListener('vs-tag-assets', show);
    return () => (window.removeEventListener('vs-mention', show), window.removeEventListener('vs-tag-assets', show));
  }, []);

  const askAgent = useCallback((ids: string[]) => {
    setSelection(ids);
    setLayout({agentOpen: true});
    setFocusComposer((n) => n + 1);
  }, [setLayout]);

  const exportVideo = async (opts: ExportOpts) => {
    setModal(null);
    // another export already running: this one waits in the queue and takes over the progress card when it starts
    if (exporting && exporting.stage !== 'done' && exporting.stage !== 'failed') {
      toast('Export queued. It starts when the current one finishes.', 'info');
      const out = await run(call<string>('export', opts));
      if (out) (toast(`Exported ${out.split('/').pop()}`, 'info'), setExporting((x) => x && {...x, progress: 1, stage: 'done', out}));
      return;
    }
    setExporting({progress: 0, stage: 'preparing', startedAt: Date.now(), format: opts.format});
    try {
      const out = await call<string>('export', opts);
      setExporting((x) => x && {...x, progress: 1, stage: 'done', out});
      toast(`Exported ${out.split('/').pop()}`, 'info');
      setHistory(await call('history'));
    } catch (e: any) {
      const msg = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      const stopped = /Export stopped/.test(msg);
      setExporting((x) => x && {...x, stage: 'failed', cancelling: stopped, error: msg});
      if (!stopped) toast(msg);
      setTimeout(() => setExporting((x) => (x?.stage === 'failed' ? null : x)), stopped ? 3000 : 12000);
    }
  };
  const exportLive = exporting !== null && exporting.stage !== 'done' && exporting.stage !== 'failed';
  // stop the running export (a queued one then takes over the card); the card closes on export:end (or after 8s if the renderer never answers)
  const stopExport = () => {
    setExporting((x) => x && {...x, cancelling: true});
    call('export:stop').catch(() => {});
    setTimeout(() => setExporting((x) => (x?.cancelling && x.stage !== 'done' && x.stage !== 'failed' ? {...x, stage: 'failed', error: 'Export stopped'} : x)), 8000);
    setTimeout(() => setExporting((x) => (x?.cancelling && x.stage === 'failed' ? null : x)), 10500);
  };

  // keyboard: NLE-style shortcuts, ignored while typing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (!project || t.closest('input, textarea, select, [contenteditable]')) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      // the Canvas has its own keys; only ⌘K (close it) reaches the editor
      if (canvasOpen) return void (mod && k === 'k' && (e.preventDefault(), setCanvasOpen(false)));
      if (k === ' ') (e.preventDefault(), preview.current?.toggle());
      else if (mod && k === 'z') (e.preventDefault(), run(call(e.shiftKey ? 'redo' : 'undo')));
      else if (mod && k === 'b') (e.preventDefault(), splitAtPlayhead());
      else if (mod && k === 'e') (e.preventDefault(), project.clips.length && setModal('export'));
      else if (mod && k === 'y') (e.preventDefault(), call('history').then((h) => (setHistory(h), setModal('history'))));
      else if (mod && k === 'i') (e.preventDefault(), run(call('media:pick', {place: false})));
      else if (mod && k === 'j') (e.preventDefault(), setQueueOpen((o) => !o));
      else if (mod && k === 'k') (e.preventDefault(), setCanvasOpen((o) => !o));
      else if (mod && e.shiftKey && k === 't') (e.preventDefault(), setLayout({timelineOpen: !layout.timelineOpen}));
      else if (mod && e.shiftKey && k === 'v') (e.preventDefault(), setVisualMode(true));
      else if (mod && e.shiftKey && k === 'a') (e.preventDefault(), setLayout({agentOpen: true, agentView: layout.agentView === 'full' ? 'sidebar' : 'full'}));
      else if (e.code === 'KeyS' && e.altKey && !mod) (e.preventDefault(), project.clips.filter((c) => selection.includes(c.id) && c.type === 'video' && (c.volume ?? 1) > 0 && project.media.find((m) => m.src === c.src)?.hasAudio).forEach((c) => doOp('detachAudio', {id: c.id})));
      else if (k === 's' && !mod) splitAtPlayhead();
      else if ((k === 'q' || k === 'w') && !mod && selection.length === 1) {
        const c = project.clips.find((x) => x.id === selection[0]);
        if (c && frame > c.start && frame < c.start + c.duration) doOp('trimClip', {id: c.id, edges: k === 'q' ? {start: frame} : {end: frame}});
      }
      else if (mod && k === 'd') (e.preventDefault(), selection.forEach((id) => doOp('duplicateClip', {id})));
      else if (mod && k === 'a' && !e.shiftKey) (e.preventDefault(), setSelection(project.clips.map((c) => c.id)));
      else if (k === 'backspace' || k === 'delete') (e.preventDefault(), deleteSelection(e.shiftKey));
      else if (k === 'arrowleft') (e.preventDefault(), seek(frame - (e.shiftKey ? project.fps : 1)));
      else if (k === 'arrowright') (e.preventDefault(), seek(frame + (e.shiftKey ? project.fps : 1)));
      else if (k === 'home') seek(0);
      else if (k === 'end') seek(projectDuration(project));
      else if (k === 'escape') layout.agentOpen && layout.agentView === 'full' ? setLayout({agentView: 'sidebar'}) : setSelection([]);
      else if (k === 't' && !mod) addText();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [project, frame, selection, seek, run, splitAtPlayhead, deleteSelection, doOp, addText, layout.agentOpen, layout.agentView, layout.timelineOpen, canvasOpen]);

  if (!opened || !project || !snap) {
    return (
      <>
        <ProjectPicker onOpen={open} run={run} toast={toast} dragging={dragging} droppedPaths={droppedPaths} />
        <Toasts toasts={toasts} dismiss={dismiss} />
      </>
    );
  }

  const running = agents.filter((a) => a.status === 'running');
  // The preview keeps a fixed share of the window. The two side panels split what is left: whatever one
  // side takes, the other cannot, so widening one never squeezes the preview away.
  const LIB_MIN = 220, AGENT_MIN = 300, LIB_RAIL = 40, AGENT_RAIL = 52;
  const centerMin = Math.max(420, Math.round(winW * 0.34));
  const budget = Math.max(0, winW - centerMin);
  const agentFull = layout.agentOpen && layout.agentView === 'full';
  // what each column holds: panels docked there that are showing, and closed ones (shown as rail buttons)
  const dockOf = (id: PanelId) => (id === 'library' ? layout.dock.library ?? layout.libSide : layout.dock[id]);
  const showing: Record<PanelId, boolean> = {
    library: layout.libOpen,
    agents: layout.agentOpen,
    inspector: selectedClips.length === 1 && !agentFull,
    scene: false, // the scene's layers and timing live in the Clip inspector now
  };
  const closable: PanelId[] = ['library', 'agents'];
  const column = (side: 'left' | 'right') => ({
    open: PANEL_ORDER.filter((id) => dockOf(id) === side && showing[id] && !(id === 'agents' && agentFull)),
    closed: closable.filter((id) => dockOf(id) === side && !showing[id]),
  });
  const leftCol = column('left'), rightCol = column('right');
  const railW = (c: ReturnType<typeof column>) => (c.closed.length ? LIB_RAIL + 6 : 0);
  let libW = leftCol.open.length ? Math.max(LIB_MIN, layout.libW) : railW(leftCol);
  let agentW = rightCol.open.length ? Math.max(AGENT_MIN, layout.agentW) : railW(rightCol) || (dockOf('agents') === 'right' && agentFull ? AGENT_RAIL : 0);
  if (!agentFull && libW + agentW > budget) {
    // window got narrower: shrink both toward their minimums, proportionally to how far above it they are
    const over = libW + agentW - budget;
    const room = (leftCol.open.length ? libW - LIB_MIN : 0) + (rightCol.open.length ? agentW - AGENT_MIN : 0);
    if (room > 0) {
      const k = Math.min(1, over / room);
      if (leftCol.open.length) libW -= (libW - LIB_MIN) * k;
      if (rightCol.open.length) agentW -= (agentW - AGENT_MIN) * k;
    }
  }
  libW = Math.round(libW);
  agentW = Math.round(agentW);
  const libMax = Math.max(LIB_MIN, Math.min(720, budget - agentW));
  const agentMax = Math.max(AGENT_MIN, Math.min(820, budget - libW));
  const libCol = `${libW}px`;
  const agentCol = `${agentW}px`;
  const gridStyle = {gridTemplateColumns: `${libCol} minmax(0, 1fr) ${agentCol}`, gridTemplateAreas: "'top top top' 'left center right' 'bottom bottom bottom'"};

  // video clips in the selection whose sound can be split onto an audio track
  const splittable = selectedClips.filter((c) => c.type === 'video' && (c.volume ?? 1) > 0 && project.media.find((m) => m.src === c.src)?.hasAudio);
  const splitAudio = () => splittable.forEach((c) => doOp('detachAudio', {id: c.id}));
  // the Clip menu works on the first selected clip
  const one = selectedClips[0];
  const fps = project.fps;
  const isAV = !!one && (one.type === 'video' || one.type === 'audio');
  const under = !!one && frame > one.start && frame < one.start + one.duration;
  const chunk = (sec: number) => one && doOp('splitEvery', {id: one.id, frames: Math.round(sec * fps)});
  const parts = (n: number) => one && doOp('splitInto', {id: one.id, parts: n});
  const silences = (threshold: number) => one && doOp('removeSilences', {id: one.id, threshold}).then((r) => r !== undefined && toast('Pauses removed. ⌘Z brings them back.', 'info'));
  const freeze = (seconds: number) => one && run(call('clip:freeze', {id: one.id, frame, seconds})).then((id) => typeof id === 'string' && setSelection([id]));
  const trimTo = (side: 'start' | 'end') => one && under && doOp('trimClip', {id: one.id, edges: side === 'start' ? {start: frame} : {end: frame}});
  const clipMenu: TopMenu = {label: 'Clip', items: [
    {label: 'Split at playhead', hint: 'S', onClick: splitAtPlayhead},
    {label: 'Split into chunks', disabled: !one, sub: [
      ...[1, 2, 3, 5, 10, 15, 30].map((s) => ({label: `Every ${s} s`, disabled: !one || one.duration <= s * fps, onClick: () => chunk(s)})),
      '-',
      ...[2, 3, 4, 5, 10].map((n) => ({label: `${n} equal parts`, disabled: !one || one.duration < n, onClick: () => parts(n)})),
    ]},
    {label: 'Split at pauses', disabled: !isAV, onClick: () => one && doOp('splitAtSilences', {id: one.id})},
    {label: 'Remove silences', disabled: !isAV, sub: [
      {label: 'Gentle (only long, clear pauses)', onClick: () => silences(0.025)},
      {label: 'Normal', onClick: () => silences(0.04)},
      {label: 'Tight (every breath)', onClick: () => silences(0.08)},
    ]},
    '-',
    {label: 'Split audio', hint: '⌥S', disabled: !splittable.length, onClick: splitAudio},
    {label: 'Text behind subject…', disabled: !one || one.type !== 'video' || !!one.alpha, onClick: () => one && setBehindFor(one.id)},
    {label: 'Freeze frame at playhead', disabled: !one || one.type !== 'video' || !under, sub: [1, 2, 3, 5].map((s) => ({label: `Hold ${s} s`, onClick: () => freeze(s)}))},
    '-',
    {label: 'Trim start to playhead', hint: 'Q', disabled: !under, onClick: () => trimTo('start')},
    {label: 'Trim end to playhead', hint: 'W', disabled: !under, onClick: () => trimTo('end')},
    {label: 'Close gaps on this track', disabled: !one, onClick: () => one && doOp('closeGaps', {track: one.track})},
    '-',
    {label: 'Speed', disabled: !isAV, sub: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((v) => ({label: `${v}×`, checked: (one?.speed ?? 1) === v, onClick: () => one && doOp('updateClip', {id: one.id, patch: {speed: v, duration: Math.max(1, Math.round((one.duration * (one.speed ?? 1)) / v))}})}))},
    {label: (one?.volume ?? 1) === 0 ? 'Unmute' : 'Mute', disabled: !isAV, onClick: () => one && doOp('updateClip', {id: one.id, patch: {volume: (one.volume ?? 1) === 0 ? 1 : 0}})},
    {label: 'Fade in and out', disabled: !one, onClick: () => one && doOp('updateClip', {id: one.id, patch: {fadeIn: Math.round(fps / 2), fadeOut: Math.round(fps / 2)}})},
  ]};
  const openHistory = async () => (setHistory(await call('history')), setModal('history'));
  const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
  const anyRunning = agents.some((a) => a.status === 'running');
  // leaving the project while agents or jobs run: ask first, and stop them if the user leaves
  const leave = (then: () => void = () => setOpened(null)) => (anyRunning || active ? setLeaving(() => then) : then());
  const menus: TopMenu[] = [
    {label: 'File', items: [
      {label: 'All projects', onClick: () => leave()},
      {label: 'Show project in Finder', onClick: () => call('project:reveal', opened.name)},
      '-',
      {label: 'Import media…', hint: '⌘I', onClick: () => run(call('media:pick', {place: false}))},
      {label: 'Import to timeline…', onClick: () => run(call('media:pick', {place: true, at: frame}))},
      '-',
      {label: 'Version history…', hint: '⌘Y', onClick: openHistory},
      {label: 'Claude access…', onClick: () => setModal('settings')},
    ]},
    {label: 'Edit', items: [
      {label: 'Undo', hint: '⌘Z', disabled: !snap.canUndo, onClick: () => run(call('undo'))},
      {label: 'Redo', hint: '⇧⌘Z', disabled: !snap.canRedo, onClick: () => run(call('redo'))},
      '-',
      {label: 'Split at playhead', hint: 'S', onClick: splitAtPlayhead},
      {label: 'Duplicate', hint: '⌘D', disabled: !selection.length, onClick: () => selection.forEach((id) => doOp('duplicateClip', {id}))},
      {label: 'Split audio', hint: '⌥S', disabled: !splittable.length, onClick: splitAudio},
      {label: 'Delete', hint: '⌫', disabled: !selection.length, onClick: () => deleteSelection(false)},
      {label: 'Ripple delete', hint: '⇧⌫', disabled: !selection.length, onClick: () => deleteSelection(true)},
      '-',
      {label: 'Add text at playhead', hint: 'T', onClick: addText},
      {label: 'Add video track', onClick: () => doOp('addTrack', {kind: 'video'})},
      {label: 'Add audio track', onClick: () => doOp('addTrack', {kind: 'audio'})},
      '-',
      {label: 'Select all clips', hint: '⌘A', onClick: () => setSelection(project.clips.map((c) => c.id))},
      {label: 'Deselect', hint: 'Esc', disabled: !selection.length, onClick: () => setSelection([])},
    ]},
    clipMenu,
    {label: 'View', items: [
      {label: 'Agents panel', checked: layout.agentOpen, onClick: () => setLayout({agentOpen: !layout.agentOpen})},
      {label: 'Agents in full window', hint: '⇧⌘A', checked: layout.agentOpen && layout.agentView === 'full', onClick: () => setLayout({agentOpen: true, agentView: layout.agentView === 'full' ? 'sidebar' : 'full'})},
      {label: 'Timeline', hint: '⇧⌘T', checked: layout.timelineOpen, onClick: () => setLayout({timelineOpen: !layout.timelineOpen})},
      {label: 'Library', checked: layout.libOpen, onClick: () => setLayout({libOpen: !layout.libOpen})},
      ...(['library', 'agents', 'inspector'] as PanelId[]).map((id) => ({label: `${TITLE_OF[id]} side`, sub: [
        {label: 'Left', checked: (id === 'library' ? layout.dock.library ?? layout.libSide : layout.dock[id]) === 'left', onClick: () => setLayout({dock: {...layout.dock, [id]: 'left'}, ...(id === 'library' && {libSide: 'left' as const})})},
        {label: 'Right', checked: (id === 'library' ? layout.dock.library ?? layout.libSide : layout.dock[id]) === 'right', onClick: () => setLayout({dock: {...layout.dock, [id]: 'right'}, ...(id === 'library' && {libSide: 'right' as const})})},
      ]})),
      {label: 'Reset panel layout', onClick: () => resetLayout()},
      {label: 'Visual Mode (the making of)', hint: '⇧⌘V', onClick: () => setVisualMode(true)},
      {label: 'Canvas', hint: '⌘K', checked: canvasOpen, onClick: () => setCanvasOpen((o) => !o)},
      {label: 'Queue', hint: '⌘J', onClick: () => setQueueOpen(true)},
      '-',
      {label: 'Go to start', hint: 'Home', onClick: () => seek(0)},
      {label: 'Go to end', hint: 'End', onClick: () => seek(projectDuration(project))},
      {label: 'Play / pause', hint: 'Space', onClick: () => preview.current?.toggle()},
      '-',
      {label: 'Reset layout', onClick: resetLayout},
    ]},
    {label: 'Export', items: [
      {label: exportLive ? 'Queue another export…' : 'Export video…', hint: '⌘E', disabled: !project.clips.length, onClick: () => setModal('export')},
      {label: 'Cancel export', disabled: !exportLive, onClick: stopExport},
      {label: 'Remove metadata from a video…', onClick: () => run(call<string[]>('media:clean')).then((o) => o?.length && toast(`Cleaned ${o.length} file${o.length === 1 ? '' : 's'}: saved next to the original as …-clean`, 'info'))},
      '-',
      {label: 'Show last export in Finder', disabled: !exporting?.out, onClick: () => exporting?.out && call('reveal', exporting.out)},
      {label: 'Play last export', disabled: !exporting?.out, onClick: () => exporting?.out && call('space:open', exporting.out)},
      {label: 'All exports…', onClick: () => leave(() => (sessionStorage.setItem('vs-open-space', 'videos'), setOpened(null)))},
    ]},
    {label: 'Agents', items: [
      {label: 'Open Canvas (pipelines)', hint: '⌘K', onClick: () => setCanvasOpen(true)},
      '-',
      {label: 'Ask about selection…', disabled: !selection.length, onClick: () => askAgent(selection)},
      {label: 'Open agents', onClick: () => setLayout({agentOpen: true})},
      {label: 'Watch agents in full window', onClick: () => setLayout({agentOpen: true, agentView: 'full'})},
      '-',
      {label: 'Stop all agents', disabled: !anyRunning, onClick: () => call('agent:stop')},
      {label: 'Clear finished agents', disabled: !agents.some((a) => a.status !== 'running'), onClick: () => call('agents:clear')},
      '-',
      {label: 'Models and rules…', onClick: () => leave(() => (sessionStorage.setItem('vs-open-space', 'agents'), setOpened(null)))},
    ]},
  ];


  // Drag any side panel by its header: near the left or right edge it docks there; the scene editor can also be
  // dropped in the middle to float over the preview. The choice is remembered.
  function dragPanel(e: React.PointerEvent, id: PanelId) {
    if ((e.target as HTMLElement).closest('button, input, select, textarea')) return;
    const floats = id === 'scene';
    const pick = (ev: PointerEvent): Dock | null => {
      const x = ev.clientX / window.innerWidth;
      return x < 0.3 ? 'left' : x > 0.7 ? 'right' : floats ? 'float' : null;
    };
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 6) return;
      moved = true;
      document.body.classList.add('dragging-panel');
      setDockHint(pick(ev));
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('dragging-panel');
      setDockHint(null);
      const to = moved ? pick(ev) : null;
      if (to && to !== dockOf(id)) setLayout({dock: {...layout.dock, [id]: to}, ...(id === 'library' && to !== 'float' && {libSide: to})});
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  const TITLES: Record<PanelId, string> = {library: 'Library', inspector: 'Clip', agents: 'Agents', scene: 'Scene'};
  // the motion graphic's layers and timing, inside the inspector; picking a layer opens the scene on the stage
  const sceneProps = selectedClips[0]?.type === 'scene' ? {
    url: opened.previewUrl,
    nonce: sceneNonce,
    sel: sceneMode?.clip === selectedClips[0].id ? sceneMode.sel : null,
    onSelect: (id: string | null) => {
      const clip = selectedClips[0].id;
      if (sceneMode?.clip !== clip) preview.current?.send({type: 'sceneEnter', clip});
      setSceneMode({scene: selectedClips[0].scene!, clip, sel: id});
      setTimeout(() => preview.current?.send({type: 'sceneSelect', id}), 60);
    },
  } : undefined;

  const bar = (id: PanelId, side: 'left' | 'right', extra?: React.ReactNode) => (
    <div className="dock-bar" onPointerDown={(e) => dragPanel(e, id)} title="Drag to dock it on the other side">
      <span className="grip"><Icon name="grip" size={14} /></span><span>{TITLES[id]}</span><span className="spacer" />
      {extra}
      <button className="icon" title={`Move ${side === 'left' ? 'right' : 'left'}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => setLayout({dock: {...layout.dock, [id]: side === 'left' ? 'right' : 'left'}, ...(id === 'library' && {libSide: side === 'left' ? 'right' : 'left'})})}><Icon name="swap" size={14} /></button>
      {closable.includes(id) && <button className="icon" title="Collapse" onPointerDown={(e) => e.stopPropagation()} onClick={() => setLayout(id === 'library' ? {libOpen: false} : {agentOpen: false})}><Icon name={side === 'left' ? 'panelLeft' : 'panelRight'} size={14} /></button>}
    </div>
  );
  const panel = (id: PanelId, side: 'left' | 'right') => {
    if (id === 'library') return (
      <section key={id} className="dock-panel grow lib-panel">
        {bar(id, side)}
        <LeftPanel project={project} previewUrl={opened.previewUrl} getFrame={getFrame} directions={directions} setDirections={setDirections} run={run} toast={toast} />
      </section>
    );
    if (id === 'inspector') return (
      <section key={id} className="dock-panel">
        <div className="insp-wrap" style={{maxHeight: layout.inspH}}><Inspector clip={selectedClips[0]} project={project} doOp={doOp} run={run} getFrame={getFrame} seek={seek} side={side} scene={sceneProps} onDragHeader={(e) => dragPanel(e, 'inspector')} onSwap={() => setLayout({dock: {...layout.dock, inspector: side === 'left' ? 'right' : 'left'}})} /></div>
        <Splitter axis="y" dir={1} min={80} max={700} value={layout.inspH} onChange={(inspH) => setLayout({inspH})} className="inline" />
      </section>
    );
    return (
      <section key={id} className={`dock-panel grow agents ${agentFull ? 'full' : ''}`}>
        <AgentPanel
          agents={agents}
          project={project}
          selection={selectedClips}
          directions={directions}
          setDirections={setDirections}
          getFrame={getFrame}
          run={run}
          toast={toast}
          focus={focusComposer}
          autoBrief={autoBrief}
          previewUrl={opened.previewUrl}
          onCollapse={onCollapseAgents}
          view={layout.agentView}
          onView={onAgentView}
          onFinished={onFinished}
          side={side}
          onDragHeader={(e) => dragPanel(e, 'agents')}
          onSwap={() => setLayout({dock: {...layout.dock, agents: side === 'left' ? 'right' : 'left'}})}
        />
      </section>
    );
  };
  const rail = (id: PanelId, side: 'left' | 'right') => id === 'library' ? (
    <button key={id} className="rail-btn" onClick={() => setLayout({libOpen: true})} title="Open library">
      <Icon name={side === 'left' ? 'panelLeft' : 'panelRight'} /><span className="vlabel">Library · Media</span>
      {directions.length > 0 && <span className="rail-badge">{directions.length}</span>}
    </button>
  ) : (
    <button key={id} className="rail-btn" onClick={() => setLayout({agentOpen: true})} title="Open agents">
      <Icon name={side === 'left' ? 'panelLeft' : 'panelRight'} /><span className="vlabel">Agents</span>
      <span className="rail-avatars">{agents.slice(0, 6).map((a) => <Avatar key={a.id} agent={a} size={28} />)}</span>
    </button>
  );
  const dockColumn = (side: 'left' | 'right', col: ReturnType<typeof column>) => (
    <aside className={`dock-col ${side} ${col.open.length ? '' : 'rail'}`}>
      {col.open.map((id) => panel(id, side))}
      {/* the agents in full window stay mounted wherever they dock */}
      {agentFull && dockOf('agents') === side && panel('agents', side)}
      {col.open.length > 0 && col.closed.length > 0 && <div className="dock-tabs">{col.closed.map((id) => <button key={id} className="ghost small" onClick={() => setLayout(id === 'library' ? {libOpen: true} : {agentOpen: true})}><Icon name={side === 'left' ? 'panelLeft' : 'panelRight'} size={12} /> {TITLES[id]}</button>)}</div>}
      {!col.open.length && col.closed.map((id) => rail(id, side))}
      {col.open.length > 0 && (side === 'left'
        ? <Splitter axis="x" dir={1} min={LIB_MIN} max={libMax} value={libW} onChange={(libW) => setLayout({libW})} className="edge-r" />
        : <Splitter axis="x" dir={-1} min={AGENT_MIN} max={agentMax} value={agentW} onChange={(agentW) => setLayout({agentW})} className="edge-l" />)}
    </aside>
  );

  return (
    <div className="app" style={{...gridStyle, gridTemplateRows: `44px minmax(0, 1fr) ${layout.timelineOpen ? layout.bottomH : 0}px`}}>
      <header className="topbar">
        <div className="tb-left">
          <button className="brand" onClick={() => leave()} title="All projects"><img className="logo-img" src="./logo.png" alt="" /></button>
          <MenuBar menus={menus} />
        </div>
        <div className="tb-center">
          <input className="title" value={project.title} spellCheck={false} title="Rename project" onChange={(e) => doOp('setTitle', {title: e.target.value})} />
        </div>
        <div className="tb-right">
          <button className="tb-icon" disabled={!snap.canUndo} onClick={() => run(call('undo'))} title="Undo (⌘Z)"><Icon name="undo" size={15} /></button>
          <button className="tb-icon" disabled={!snap.canRedo} onClick={() => run(call('redo'))} title="Redo (⇧⌘Z)"><Icon name="redo" size={15} /></button>
          <span className="tb-div" />
          <button className="tb-queue tb-visual" onClick={() => setVisualMode(true)} title="Visual Mode: the making of this video (⇧⌘V)">
            <Icon name="sparkles" size={14} /><span>Visual Mode</span>
          </button>
          <button className={`tb-queue ${active ? 'on' : ''}`} onClick={() => setQueueOpen(true)} title="Queue: everything running and waiting">
            <Icon name="layers" size={14} /><span>Queue</span>{active > 0 && <em>{active}</em>}
          </button>
        </div>
      </header>

      {/* side columns: every panel docks left or right by dragging its header */}
      {dockColumn('left', leftCol)}

      <main className="center">
        {pending.length > 0 && (
          <div className="convert-bar">
            <span>{pending.length === 1 ? `${pending[0]} was` : `${pending.length} scenes were`} made with the old engine. Convert {pending.length === 1 ? 'it' : 'them'} to HyperFrames to see and export {pending.length === 1 ? 'it' : 'them'}; builders rewrite each scene and keep its look and words.</span>
            <button className="primary" disabled={converting} onClick={async () => {
              setConverting(true);
              const r = await run(call<{converted: string[]; failed: string[]}>('project:convert'));
              setConverting(false);
              setPending(await call<string[]>('project:pending').catch(() => []));
              if (r) toast(r.failed.length ? `Converted ${r.converted.length}; ${r.failed.join(', ')} need${r.failed.length === 1 ? 's' : ''} a rebuild` : `Converted ${r.converted.length} scene${r.converted.length === 1 ? '' : 's'}`, r.failed.length ? 'error' : 'info');
            }}>{converting ? 'Converting…' : `Convert ${pending.length === 1 ? 'scene' : `${pending.length} scenes`}`}</button>
          </div>
        )}
        <Preview ref={preview} url={opened.previewUrl} project={project} agents={running} onFrame={setFrame} onPlaying={setPlaying} selection={selection} onPick={onPick} doOp={doOp} run={run} getFrame={getFrame} gestures={gestures} onSceneMode={(m) => (setSceneMode(m), m && setSelection([m.clip]))} />
        <div className="transport">
          <button className="ghost" onClick={() => seek(0)} title="Start (Home)"><Icon name="skipBack" /></button>
          <button className="ghost" onClick={() => seek(frame - 1)} title="Back 1 frame (←)"><Icon name="chevronLeft" /></button>
          <button className="play" onClick={() => preview.current?.toggle()} title="Play/Pause (Space)"><Icon name={playing ? 'pause' : 'play'} size={18} /></button>
          <button className="ghost" onClick={() => seek(frame + 1)} title="Forward 1 frame (→)"><Icon name="chevronRight" /></button>
          <span className="timecode">{tc(frame, project.fps)} <span className="muted">/ {tc(projectDuration(project), project.fps)}</span></span>
          <select className="muted small canvas" value={`${project.width}x${project.height}`} title="Frame size" onChange={(e) => { const [width, height] = e.target.value.split('x').map(Number); doOp('setCanvas', {width, height}); }}>
            {[...new Set([`${project.width}x${project.height}`, '1080x1920', '1920x1080', '1080x1080', '1080x1350'])].map((v) => <option key={v} value={v}>{v.replace('x', '×')}{({'1080x1920': ' · 9:16', '1920x1080': ' · 16:9', '1080x1080': ' · 1:1', '1080x1350': ' · 4:5'} as Record<string, string>)[v] ?? ''}</option>)}
          </select>
          <span className="muted small">{project.fps} fps</span>
          <button className={`ghost tl-toggle ${layout.timelineOpen ? '' : 'off'}`} onClick={() => setLayout({timelineOpen: !layout.timelineOpen})} title={`${layout.timelineOpen ? 'Hide' : 'Show'} the timeline (⇧⌘T)`}><Icon name={layout.timelineOpen ? 'eyeOff' : 'eye'} size={14} /><span>Timeline</span></button>
        </div>
        {dockHint && <div className={`dock-hint ${dockHint}`}>{dockHint === 'float' ? 'Drop to float over the preview' : `Drop to dock ${dockHint}`}</div>}
        {dragging && (
          <div className="drop-zones">
            {([['media', 'Add to media', 'upload'], ['timeline', `Add to timeline at ${tc(frame, project.fps)}`, 'film']] as const).map(([k, label, icon]) => (
              <div
                key={k}
                className="drop-zone"
                onDragOver={(e) => (e.preventDefault(), e.currentTarget.classList.add('hot'))}
                onDragLeave={(e) => e.currentTarget.classList.remove('hot')}
                onDrop={(e) => {
                  e.preventDefault();
                  const paths = droppedPaths(e);
                  if (paths.length) run(call('media:import', paths, k === 'timeline' ? {place: true, at: frame} : {place: false}));
                }}
              >
                <Icon name={icon} size={22} /><b>{label}</b><span className="muted small">Video, audio or images</span>
              </div>
            ))}
          </div>
        )}
      </main>

      {dockColumn('right', rightCol)}

      {layout.timelineOpen && <section className="bottom">
        <Splitter axis="y" dir={-1} min={160} max={720} value={layout.bottomH} onChange={(bottomH) => setLayout({bottomH})} className="edge-t" />
        <Timeline
          project={project}
          frame={frame}
          seek={seek}
          selection={selection}
          setSelection={setSelection}
          agents={running}
          previewUrl={opened.previewUrl}
          doOp={doOp}
          run={run}
          onSplit={splitAtPlayhead}
          onDelete={deleteSelection}
          onAddText={addText}
          onAskAgent={askAgent}
          gestures={gestures}
          toast={toast}
        />
      </section>}

      {modal === 'settings' && <SettingsModal onClose={async () => (setModal(null), setAuth(await call('auth:get')))} run={run} />}
      {modal === 'export' && <ExportModal width={project.width} height={project.height} frames={projectDuration(project)} fps={project.fps} onClose={() => setModal(null)} onExport={exportVideo} />}
      {leaving && (
        <LeaveDialog
          agents={agents.filter((a) => a.status === 'running')}
          jobs={jobs.filter((j) => j.status === 'running' || j.status === 'queued')}
          onStay={() => setLeaving(null)}
          onLeave={async () => {
            await call('agent:stop').catch(() => {});
            await call('queue:cancel-queued').catch(() => {});
            for (const j of jobs.filter((x) => x.status === 'running' && x.cancellable)) await call('queue:cancel', j.id).catch(() => {});
            const then = leaving;
            setLeaving(null);
            then();
          }}
        />
      )}
      {modal === 'history' && <HistoryModal history={history} onClose={() => setModal(null)} onRestore={async (sha) => (await run(call('restore', sha)), setHistory(await call('history')), setModal(null))} />}
      {canvasOpen && <Suspense fallback={<div className="cv cv-loading"><i className="spin" /></div>}><Canvas project={project} previewUrl={opened.previewUrl} run={run} toast={toast} onClose={() => setCanvasOpen(false)} /></Suspense>}
      {queueOpen && <QueueDrawer jobs={jobs} onClose={() => setQueueOpen(false)} />}
      {behindFor && <BehindTextModal clip={project.clips.find((c) => c.id === behindFor)} fps={project.fps} onClose={() => setBehindFor(null)} onRun={(text, subject) => {
        const id = behindFor;
        setBehindFor(null);
        toast('Cutting out the subject in the background. The text appears when it is done (see the Queue).', 'info');
        run(call<{textClip: string | null}>('clip:behind-text', {id, text, subject})).then((r) => r && toast(text ? 'Text is behind the subject. Select it to change the words, font or size.' : 'The cut-out is on the Subject track. Put text or graphics on the Behind track under it.', 'info'));
      }} />}
      {exporting && <ExportDock x={exporting} onDismiss={() => setExporting(null)} onCancel={stopExport} />}
      {visualMode && <VisualMode previewUrl={opened.previewUrl} onClose={() => setVisualMode(false)} />}
      <Toasts toasts={toasts} dismiss={dismiss} />
    </div>
  );
}

// Words for the "text behind subject" effect; empty = only add the cut-out on top.
function BehindTextModal({clip, fps, onClose, onRun}: {clip?: Clip; fps: number; onClose: () => void; onRun: (text: string, subject: 'person' | 'object' | 'best') => void}) {
  const [text, setText] = useState('');
  const [subject, setSubject] = useState<'person' | 'object' | 'best'>('person');
  const secs = clip ? clip.duration / fps : 0;
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body behind-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Text behind subject</h2>
        <p className="muted small">The person (or object) is cut out of every frame and placed on top, so the text sits between them and the background. About {Math.max(1, Math.round((secs * fps * (subject === 'best' ? 11 : 0.4)) / 60))} min for these {Math.round(secs * fps)} frames{subject === 'best' ? ' (best quality is slow: use it on 1-3 s clips)' : ''}.</p>
        <input autoFocus maxLength={40} placeholder="e.g. BUILT IN A WEEK" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => (e.key === 'Enter' && onRun(text.trim(), subject), e.key === 'Escape' && onClose())} />
        <div className="seg">{(['person', 'object', 'best'] as const).map((s) => <button key={s} className={subject === s ? 'on' : ''} onClick={() => setSubject(s)}>{s === 'person' ? 'A person' : s === 'object' ? 'Object or animal' : 'Person, best edges'}</button>)}</div>
        <div className="row"><span className="muted small">Leave the text empty to only add the cut-out.</span><span className="spacer" /><button className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={!clip} onClick={() => onRun(text.trim(), subject)}>{text.trim() ? 'Make it' : 'Cut out only'}</button></div>
      </div>
    </div>
  );
}

const Toasts = ({toasts, dismiss}: {toasts: Toast[]; dismiss: (id: number) => void}) => (
  <div className="toasts" role="status" aria-live="polite">
    {toasts.map((t) => (
      <button key={t.id} className={`toast ${t.kind} ${t.leaving ? 'leaving' : ''}`} onClick={() => dismiss(t.id)} title="Dismiss">
        <span className="toast-ico"><Icon name={t.kind === 'error' ? 'x' : 'check'} size={14} /></span>
        <span className="toast-text">{t.text}</span>
        <i className="toast-bar" style={{animationDuration: `${t.ms}ms`}} />
      </button>
    ))}
  </div>
);
