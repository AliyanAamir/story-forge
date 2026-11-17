import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Agent, call, Clip, Gesture, Commit, Direction, end, on, op, Project, Snapshot, tc, projectDuration} from './api';
import {Timeline} from './components/Timeline';
import {Preview, PreviewHandle} from './components/Preview';
import {LeftPanel} from './components/LeftPanel';
import {AgentPanel} from './components/AgentPanel';
import {Inspector} from './components/Inspector';
import {ProjectPicker, SettingsModal, HistoryModal, OpenIntent, ExportModal, ExportOpts} from './components/Modals';
import {Avatar} from './components/Avatar';
import {Icon} from './components/Icon';
import {Roster} from './components/Roster';
import {Splitter, useLayout} from './components/Layout';

type Toast = {id: number; text: string; kind: 'error' | 'info'; ms: number; leaving?: boolean};
const MEDIA_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg|flac|png|jpe?g|webp|gif|svg)$/i;

export function App() {
  const [opened, setOpened] = useState<{name: string; previewUrl: string} | null>(null);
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
  const [exporting, setExporting] = useState<number | null>(null);
  const [auth, setAuth] = useState<{mode: string; hasSecret: boolean}>({mode: 'local', hasSecret: false});
  const preview = useRef<PreviewHandle>(null);
  const [layout, setLayout, resetLayout] = useLayout();
  const [dockHint, setDockHint] = useState<'left' | 'right' | null>(null);
  const [focusComposer, setFocusComposer] = useState(0);
  const project = snap?.project;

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
    const offs = [
      on('project', setSnap),
      on('agent', (a: Agent) => setAgents((list) => {
        const i = list.findIndex((x) => x.id === a.id);
        return i < 0 ? [a, ...list] : list.map((x) => (x.id === a.id ? a : x));
      })),
      on('agents-cleared', (keep: string[]) => setAgents((list) => list.filter((a) => keep.includes(a.id)))),
      on('scenes', () => preview.current?.refresh()),
      // each real agent edit shows a cursor for ~2.4s, then it is gone
      on('gesture', (g: Gesture) => {
        setGestures((l) => [...l.slice(-12), g]);
        setTimeout(() => setGestures((l) => l.filter((x) => x.id !== g.id)), 2400);
      }),
      on('export:progress', (p: number) => setExporting(p)),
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
    setAgents([]);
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

  // "Ask in chat" on an agent card: make sure the agent panel is open (the panel inserts the @mention)
  useEffect(() => {
    const show = () => setLayout({agentOpen: true});
    window.addEventListener('vs-mention', show);
    return () => window.removeEventListener('vs-mention', show);
  }, []);

  const askAgent = useCallback((ids: string[]) => {
    setSelection(ids);
    setLayout({agentOpen: true});
    setFocusComposer((n) => n + 1);
  }, [setLayout]);

  const exportVideo = async (opts: ExportOpts) => {
    setModal(null);
    setExporting(0);
    const out = await run(call<string>('export', opts));
    setExporting(null);
    if (out) {
      toast(`Exported ${out.split('/').pop()}`, 'info');
      call('reveal', out);
      setHistory(await call('history'));
    }
  };

  // keyboard: NLE-style shortcuts, ignored while typing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (!project || t.closest('input, textarea, select, [contenteditable]')) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (k === ' ') (e.preventDefault(), preview.current?.toggle());
      else if (mod && k === 'z') (e.preventDefault(), run(call(e.shiftKey ? 'redo' : 'undo')));
      else if (mod && k === 'b') (e.preventDefault(), splitAtPlayhead());
      else if (k === 's' && !mod) splitAtPlayhead();
      else if (mod && k === 'd') (e.preventDefault(), selection.forEach((id) => doOp('duplicateClip', {id})));
      else if (mod && k === 'a') (e.preventDefault(), setSelection(project.clips.map((c) => c.id)));
      else if (k === 'backspace' || k === 'delete') (e.preventDefault(), deleteSelection(e.shiftKey));
      else if (k === 'arrowleft') (e.preventDefault(), seek(frame - (e.shiftKey ? project.fps : 1)));
      else if (k === 'arrowright') (e.preventDefault(), seek(frame + (e.shiftKey ? project.fps : 1)));
      else if (k === 'home') seek(0);
      else if (k === 'end') seek(projectDuration(project));
      else if (k === 'escape') setSelection([]);
      else if (k === 't' && !mod) addText();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [project, frame, selection, seek, run, splitAtPlayhead, deleteSelection, doOp, addText]);

  if (!opened || !project || !snap) {
    return (
      <>
        <ProjectPicker onOpen={open} run={run} toast={toast} dragging={dragging} droppedPaths={droppedPaths} />
        <Toasts toasts={toasts} dismiss={dismiss} />
      </>
    );
  }

  const selectedClips = project.clips.filter((c) => selection.includes(c.id));
  const running = agents.filter((a) => a.status === 'running');
  const libCol = layout.libOpen ? `${layout.libW}px` : '40px';
  const agentCol = layout.agentOpen ? `${layout.agentW}px` : '52px';
  const gridStyle = layout.libSide === 'left'
    ? {gridTemplateColumns: `${libCol} minmax(0, 1fr) ${agentCol}`, gridTemplateAreas: "'top top top' 'lib center agents' 'bottom bottom bottom'"}
    : {gridTemplateColumns: `minmax(0, 1fr) ${libCol} ${agentCol}`, gridTemplateAreas: "'top top top' 'center lib agents' 'bottom bottom bottom'"};

  // drag the library header across the preview's midline to re-dock it
  function dragDock(e: React.PointerEvent) {
    if ((e.target as HTMLElement).closest('button')) return;
    const pick = (ev: PointerEvent): 'left' | 'right' => (ev.clientX > window.innerWidth / 2 ? 'right' : 'left');
    const move = (ev: PointerEvent) => setDockHint(pick(ev));
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDockHint(null);
      if (Math.abs(ev.clientX - e.clientX) > 40) setLayout({libSide: pick(ev)});
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  return (
    <div className="app" style={{...gridStyle, gridTemplateRows: `44px minmax(0, 1fr) ${layout.bottomH}px`}}>
      <header className="topbar">
        <button className="brand" onClick={() => setOpened(null)} title="All projects"><img className="logo-img" src="./logo.png" alt="" /> Storyforge</button>
        <span className="crumb-sep">/</span>
        <input className="title" value={project.title} onChange={(e) => doOp('setTitle', {title: e.target.value})} />
        <div className="spacer" />
        <Roster agents={agents} run={run} />
        <span className="sep" />
        <button className="ghost" disabled={!snap.canUndo} onClick={() => run(call('undo'))} title="Undo (⌘Z)"><Icon name="undo" /></button>
        <button className="ghost" disabled={!snap.canRedo} onClick={() => run(call('redo'))} title="Redo (⇧⌘Z)"><Icon name="redo" /></button>
        <button className="ghost" onClick={async () => (setHistory(await call('history')), setModal('history'))}><Icon name="history" /> History</button>
        <button className="ghost" title="Reset panel sizes and positions" onClick={resetLayout}><Icon name="layout" /></button>
        <button className="ghost auth" onClick={() => setModal('settings')} title="Claude access">
          <span className={`dot ${auth.mode}`} /> {auth.mode === 'local' ? 'Claude Code login' : auth.mode === 'token' ? 'Setup token' : 'API key'}
        </button>
        <button className="primary" disabled={exporting !== null || !project.clips.length} onClick={() => setModal('export')}>
          {exporting !== null ? `Exporting ${Math.round(exporting * 100)}%` : <><Icon name="download" /> Export</>}
        </button>
      </header>

      {/* library: collapsible, dockable on either side of the preview, resizable */}
      <aside className={`lib dock-${layout.libSide} ${layout.libOpen ? '' : 'rail'}`}>
        {layout.libOpen ? (
          <>
            <div className="dock-bar" onPointerDown={(e) => dragDock(e)} title="Drag to the other side of the preview to move">
              <span className="grip"><Icon name="grip" size={14} /></span><span>Library</span><span className="spacer" />
              <button className="icon" title={`Dock ${layout.libSide === 'left' ? 'right' : 'left'}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => setLayout({libSide: layout.libSide === 'left' ? 'right' : 'left'})}><Icon name="swap" size={14} /></button>
              <button className="icon" title="Collapse" onPointerDown={(e) => e.stopPropagation()} onClick={() => setLayout({libOpen: false})}><Icon name={layout.libSide === 'left' ? 'panelLeft' : 'panelRight'} size={14} /></button>
            </div>
            <LeftPanel project={project} previewUrl={opened.previewUrl} frame={frame} directions={directions} setDirections={setDirections} run={run} toast={toast} />
            <Splitter axis="x" dir={layout.libSide === 'left' ? 1 : -1} min={220} max={560} value={layout.libW} onChange={(libW) => setLayout({libW})} className={layout.libSide === 'left' ? 'edge-r' : 'edge-l'} />
          </>
        ) : (
          <button className="rail-btn" onClick={() => setLayout({libOpen: true})} title="Open library">
            <Icon name={layout.libSide === 'left' ? 'panelLeft' : 'panelRight'} /><span className="vlabel">Library · Media</span>
            {directions.length > 0 && <span className="rail-badge">{directions.length}</span>}
          </button>
        )}
      </aside>

      <main className="center">
        <Preview ref={preview} url={opened.previewUrl} project={project} agents={running} onFrame={setFrame} onPlaying={setPlaying} />
        <div className="transport">
          <button className="ghost" onClick={() => seek(0)} title="Start (Home)"><Icon name="skipBack" /></button>
          <button className="ghost" onClick={() => seek(frame - 1)} title="Back 1 frame (←)"><Icon name="chevronLeft" /></button>
          <button className="play" onClick={() => preview.current?.toggle()} title="Play/Pause (Space)"><Icon name={playing ? 'pause' : 'play'} size={18} /></button>
          <button className="ghost" onClick={() => seek(frame + 1)} title="Forward 1 frame (→)"><Icon name="chevronRight" /></button>
          <span className="timecode">{tc(frame, project.fps)} <span className="muted">/ {tc(projectDuration(project), project.fps)}</span></span>
          <span className="muted small">{project.width}×{project.height} · {project.fps} fps</span>
        </div>
        {dockHint && <div className={`dock-hint ${dockHint}`}>Drop to dock {dockHint}</div>}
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

      <aside className={`agents ${layout.agentOpen ? '' : 'rail'}`}>
        {layout.agentOpen ? (
          <>
            {selectedClips.length === 1 && (
              <>
                <div className="insp-wrap" style={{maxHeight: layout.inspH}}><Inspector clip={selectedClips[0]} project={project} doOp={doOp} /></div>
                <Splitter axis="y" dir={1} min={80} max={700} value={layout.inspH} onChange={(inspH) => setLayout({inspH})} className="inline" />
              </>
            )}
            <AgentPanel
              agents={agents}
              project={project}
              selection={selectedClips}
              directions={directions}
              setDirections={setDirections}
              frame={frame}
              run={run}
              toast={toast}
              focus={focusComposer}
              autoBrief={autoBrief}
              previewUrl={opened.previewUrl}
              onCollapse={() => setLayout({agentOpen: false})}
              onFinished={async () => setHistory(await call('history'))}
            />
            <Splitter axis="x" dir={-1} min={300} max={640} value={layout.agentW} onChange={(agentW) => setLayout({agentW})} className="edge-l" />
          </>
        ) : (
          <button className="rail-btn" onClick={() => setLayout({agentOpen: true})} title="Open agents">
            <Icon name="panelRight" /><span className="vlabel">Agents</span>
            <span className="rail-avatars">{agents.slice(0, 6).map((a) => <Avatar key={a.id} agent={a} size={28} />)}</span>
          </button>
        )}
      </aside>

      <section className="bottom">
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
      </section>

      {modal === 'settings' && <SettingsModal onClose={async () => (setModal(null), setAuth(await call('auth:get')))} run={run} />}
      {modal === 'export' && <ExportModal width={project.width} height={project.height} onClose={() => setModal(null)} onExport={exportVideo} />}
      {modal === 'history' && <HistoryModal history={history} onClose={() => setModal(null)} onRestore={async (sha) => (await run(call('restore', sha)), setHistory(await call('history')), setModal(null))} />}
      <Toasts toasts={toasts} dismiss={dismiss} />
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
