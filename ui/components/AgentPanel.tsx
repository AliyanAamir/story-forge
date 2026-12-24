import React, {memo, useEffect, useRef, useState} from 'react';
import {Icon} from './Icon';
import {Avatar} from './Avatar';
import {AgentView, QuestionBox} from './AgentView';
import {useInfinite} from './Virtual';
import {ContextMenu, MenuItem, MenuState} from './ContextMenu';
import {completeLocal, remember, SuggestCtx} from '../suggest';
import {Agent, AGENT_CAPS, agentColor, call, currentRun, JobClock, on, Clip, Direction, LibraryItem, linksIn, modelFamily, modelLabel, Plan, platformOf, Project, projectDuration, Role, ROLE_NAME, saveSettings, Settings} from '../api';

type Props = {
  agents: Agent[]; project: Project; selection: Clip[]; directions: Direction[]; setDirections: (d: Direction[]) => void; getFrame: () => number;
  run: <T>(p: Promise<T>) => Promise<T | undefined>; toast: (t: string, k?: 'error' | 'info') => void; onFinished: () => void;
  focus: number; onCollapse: () => void; view: 'sidebar' | 'full'; onView: (v: 'sidebar' | 'full') => void; autoBrief?: {text: string; n: number} | null; previewUrl: string;
  // docking: drag the header to the other side, or swap with the button
  onDragHeader?: (e: React.PointerEvent) => void; onSwap?: () => void; side?: 'left' | 'right';
};

const ROLE_LABEL: Record<Agent['role'], string> = {orchestrator: 'Divides the work', director: 'In charge of the reel', builder: 'Builds a scene', reviewer: 'Audits the result', editor: 'Edits the timeline', scout: 'Breaks down a reference', specialist: 'Specialist', music: 'Researches the soundtrack', soundtrack: 'Finds and lays in the track', visual: 'Picks the signature frames', slop: 'Kills AI slop'};

// Built-in @mentions; user-made agents are listed after these.
const BUILTIN = [
  {name: 'orchestrator', role: 'orchestrator' as Role, desc: 'Give it a goal; it runs the whole team itself'},
  {name: 'director', role: 'director' as Role, desc: 'Plans a new video from your brief'},
  {name: 'visual', role: 'visual' as Role, desc: 'Picks and applies the signature frames: impact, aura, blank frames, slides, 3D titles'},
  {name: 'editor', role: 'editor' as Role, desc: 'Cuts, trims and layers the timeline'},
  {name: 'library', role: 'specialist' as Role, desc: 'Searches your whole library (styles, presets, prompts, skills, past scenes) for direction; say use or build to apply it'},
  {name: 'slop', role: 'slop' as Role, desc: 'Checks the video for AI slop and fixes it now'},
  {name: 'scout', role: 'scout' as Role, desc: 'Turns a reel or video into a style direction'},
];
type Mention = {name: string; desc: string; model: string; custom: boolean};
type Pickable = {kind: 'style'; item: LibraryItem} | {kind: 'link'; url: string; platform: string} | {kind: 'asset'; src: string; type: string};

// The running job's clock: which iteration it is in and the time left. Only this chip redraws each second.
function ClockChip() {
  const [clock, setClock] = useState<JobClock | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    call<JobClock | null>('job:clock').then(setClock, () => {});
    return on('clock', setClock);
  }, []);
  useEffect(() => {
    if (!clock || clock.paused) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [clock]);
  if (!clock) return null;
  const left = clock.endsAt === null ? clock.left : Math.max(0, clock.endsAt - Date.now());
  const s = Math.ceil(left / 1000);
  const time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return (
    <span className={`ap-clock ${clock.paused ? 'paused' : ''}`} title={`${clock.label}, ${clock.paused ? 'waiting for your answer' : `${time} left`}. The next one starts by itself.`}>
      <i style={{transform: `scaleX(${clock.of ? Math.min(1, left / clock.of) : 0})`}} />
      {clock.paused ? <b>Your turn</b> : <><b>{clock.n ? `${clock.n}/${clock.max}` : 'Prep'}</b><span>{time}</span></>}
    </span>
  );
}

export const AgentPanel = memo(function AgentPanel({agents, project, selection, directions, setDirections, getFrame, run, toast, onFinished, focus, onCollapse, view, onView, autoBrief, previewUrl, onDragHeader, onSwap, side = 'right'}: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [mode, setMode] = useState<'orchestrate' | 'generate' | 'edit'>('generate');
  const [text, setText] = useState('');
  // reference images on this prompt: the agents see them, the video doesn't use them (unless "Use in video")
  const [refs, setRefs] = useState<{src: string; name: string; thumb: string}[]>([]);
  const [refDrop, setRefDrop] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  // every run the panel started and is still waiting on; the backend queue runs them in order
  const [inflight, setInflight] = useState<{id: number; label: string}[]>([]);
  const seq = useRef(0);
  const busy = inflight.length ? `${inflight[0].label}${inflight.length > 1 ? ` · ${inflight.length - 1} queued` : ''}` : null;
  const track = async <T,>(label: string, p: Promise<T>): Promise<T> => {
    const id = ++seq.current;
    setInflight((l) => [...l, {id, label}]);
    try {
      return await p;
    } finally {
      setInflight((l) => l.filter((x) => x.id !== id));
    }
  };
  const [viewing, setViewing] = useState<string | null>(null);
  const viewed = agents.find((a) => a.id === viewing);
  // full window: the agent whose details are open as a modal over the two panes
  const [details, setDetails] = useState<string | null>(null);
  const detailed = agents.find((a) => a.id === details);
  const [placeAt, setPlaceAt] = useState<'end' | 'playhead'>('end');
  const running = agents.some((a) => a.status === 'running');
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    const load = () => call<Settings>('settings:get').then(setSettings, () => {});
    load();
    window.addEventListener('vs-settings', load);
    return () => window.removeEventListener('vs-settings', load);
  }, []);
  // a retried Director delivers its plan as an event
  useEffect(() => on('plan', (p: Plan) => p && setPlan(p)), []);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [creating, setCreating] = useState<string | null>(null);
  // styles and saved links from the Space, offered in the @ menu next to agents
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [saved, setSaved] = useState<{url: string; platform: string}[]>([]);
  useEffect(() => {
    const load = () => {
      call<LibraryItem[]>('library:get').then((l) => setLibrary(l.filter((i) => i.kind === 'prompt' && i.prompt)), () => {});
      call<{url: string; platform: string}[]>('space:links').then(setSaved, () => {});
    };
    load();
    window.addEventListener('vs-library', load);
    return () => window.removeEventListener('vs-library', load);
  }, []);
  const mentions: Mention[] = settings ? [
    ...BUILTIN.map((b) => ({name: b.name, desc: b.desc, model: settings.models[b.role], custom: false})),
    ...settings.customAgents.map((a) => ({name: a.name, desc: a.instructions.split('\n')[0], model: a.model, custom: true})),
  ] : [];
  // the @word being typed right before the caret, if any
  const frag = text.slice(0, caret).match(/(^|\s)@([\w.-]*)$/)?.[2];
  // imported media can be tagged as @file-name.ext and is handed to the agents
  const assetName = (src: string) => src.split('/').pop()!;
  const media = project.media;
  const taggedAssets = media.filter((m) => new RegExp(`(^|\\s)@${assetName(m.src).replace(/[.]/g, '\\.')}(?=\\s|$)`).test(text)).map((m) => m.src);
  const options = frag === undefined ? [] : mentions.filter((m) => m.name.toLowerCase().startsWith(frag.toLowerCase()));
  // after agents: my styles first, then presets and synced prompts, then saved links (max 8 shown)
  const extras: Pickable[] = frag === undefined ? [] : [
    ...media.filter((m) => !taggedAssets.includes(m.src) && (!frag || assetName(m.src).toLowerCase().includes(frag.toLowerCase()))).slice(0, 6).map((m) => ({kind: 'asset' as const, src: m.src, type: m.type})),
    ...library
      .filter((i) => !directions.some((d) => d.title === i.title) && (!frag || i.title.toLowerCase().includes(frag.toLowerCase())))
      .sort((a, b) => (a.source === 'reference' ? -1 : 0) - (b.source === 'reference' ? -1 : 0))
      .slice(0, 6)
      .map((item) => ({kind: 'style' as const, item})),
    ...saved.filter((l) => !text.includes(l.url) && (!frag || `${l.platform} ${l.url}`.toLowerCase().includes(frag.toLowerCase()))).slice(0, 3).map((l) => ({kind: 'link' as const, ...l})),
  ];
  const menuSize = options.length + extras.length + 1;
  const target = mentions.find((m) => new RegExp(`(^|\\s)@${m.name}(\\s|$)`, 'i').test(text));
  const links = linksIn(text);
  const hl = useRef<HTMLDivElement>(null);
  // the prompt text with known @agents wrapped in their colour; drawn under the transparent textarea
  const known = new Set(mentions.map((m) => m.name.toLowerCase()));
  const assetSet = new Set(media.map((m) => assetName(m.src)));
  const painted = text.split(/(@[\w.-]*[\w-])/).map((part, i) =>
    part.startsWith('@') && known.has(part.slice(1).toLowerCase())
      ? <mark key={i} className="tag-agent" style={{['--c' as any]: agentColor(part.slice(1))}}>{part}</mark>
      : part.startsWith('@') && assetSet.has(part.slice(1))
        ? <mark key={i} className="tag-asset">{part}</mark>
        : <React.Fragment key={i}>{part}</React.Fragment>,
  );

  // ---- inline suggestions: grey text after the caret, Tab to accept (like an IDE) ----
  const [ghost, setGhost] = useState('');
  const suggestCtx: SuggestCtx = {
    mode,
    media: project.media,
    clips: project.clips.length,
    hasMusic: project.clips.some((c) => c.role === 'music'),
    hasCaptions: project.clips.some((c) => c.type === 'captions'),
    styles: library.filter((i) => i.source === 'reference').map((i) => i.title).slice(0, 3),
    agents: mentions.map((m) => m.name),
    selection: selection.length,
  };
  const atEnd = caret >= text.length;
  useEffect(() => {
    setGhost('');
    if (!atEnd || frag !== undefined || text.trim().length < 3) return;
    const local = completeLocal(text, suggestCtx);
    if (local) return setGhost(local);
    // nothing local: ask a fast model once the user pauses
    let live = true;
    const t = setTimeout(() => {
      const context = `Media in the bin: ${project.media.slice(0, 8).map((m) => m.src.split('/').pop()).join(', ') || 'none'}. Timeline clips: ${project.clips.length}. Saved styles: ${suggestCtx.styles.join(', ') || 'none'}. Agents: ${suggestCtx.agents.map((a) => '@' + a).join(' ')}.`;
      call<string>('suggest:complete', {text, mode, context}).then((g) => live && g && setGhost(g), () => {});
    }, 900);
    return () => ((live = false), clearTimeout(t));
  }, [text, caret, mode, frag]);
  const acceptGhost = (word = false) => {
    const add = word ? ghost.match(/^\s*\S+/)?.[0] ?? ghost : ghost;
    const next = text + add;
    setText(next);
    setGhost(word ? ghost.slice(add.length) : '');
    requestAnimationFrame(() => (input.current?.focus(), input.current?.setSelectionRange(next.length, next.length), setCaret(next.length)));
  };

  // a style becomes an attached direction; a saved link is dropped into the text as a link chip
  const attach = (x: Pickable) => {
    const before = text.slice(0, caret).replace(/@[\w.-]*$/, x.kind === 'link' ? `${x.url} ` : x.kind === 'asset' ? `@${assetName(x.src)} ` : '');
    if (x.kind === 'style') setDirections([...directions, {title: x.item.title, prompt: x.item.prompt ?? ''}]);
    setText(before + text.slice(caret));
    setPick(0);
    requestAnimationFrame(() => (input.current?.focus(), input.current?.setSelectionRange(before.length, before.length), setCaret(before.length)));
  };

  const complete = (name: string) => {
    const before = text.slice(0, caret).replace(/@[\w.-]*$/, `@${name} `);
    setText(before + text.slice(caret));
    setPick(0);
    requestAnimationFrame(() => (input.current?.focus(), input.current?.setSelectionRange(before.length, before.length), setCaret(before.length)));
  };

  // upload one or more files into the bin and tag them in the prompt
  const attachAsset = async () => {
    const r = await run(call<{media: string[]}>('media:pick', {place: false}));
    if (!r?.media?.length) return;
    const tags = r.media.map((src) => `@${assetName(src)}`).join(' ');
    setText((t) => `${t.trimEnd()}${t.trim() ? ' ' : ''}${tags} `);
    requestAnimationFrame(() => input.current?.focus());
  };

  const addRefs = async (opts: {paths?: string[]; data?: {name: string; type: string; base64: string}[]; pick?: boolean}) => {
    const room = 8 - refs.length;
    if (room <= 0) return toast('Up to 8 reference images per prompt', 'info');
    const r = await run(call<{src: string; name: string; thumb: string}[]>('attach:add', {...opts, paths: opts.paths?.slice(0, room), data: opts.data?.slice(0, room)}));
    if (r?.length) setRefs((x) => [...x, ...r].slice(0, 8));
    requestAnimationFrame(() => input.current?.focus());
  };
  const fileData = (f: File) => new Promise<{name: string; type: string; base64: string}>((ok, bad) => {
    const rd = new FileReader();
    rd.onload = () => ok({name: f.name || 'Pasted image', type: f.type, base64: String(rd.result).split(',')[1] ?? ''});
    rd.onerror = () => bad(rd.error);
    rd.readAsDataURL(f);
  });
  const onPaste = async (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    addRefs({data: await Promise.all(files.map(fileData))});
  };
  const onRefDrop = async (e: React.DragEvent) => {
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic|heif|avif|tiff?|bmp)$/i.test(f.name));
    setRefDrop(false);
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    const paths = files.map((f) => window.studio.pathForFile(f)).filter(Boolean);
    if (paths.length === files.length) addRefs({paths});
    else addRefs({data: await Promise.all(files.map(fileData))});
  };
  const useRef_ = async (src: string) => {
    const m = await run(call<string>('attach:use', src));
    if (!m) return;
    setRefs((x) => x.filter((r) => r.src !== src));
    setText((t) => `${t.trimEnd()}${t.trim() ? ' ' : ''}@${assetName(m)} `);
    toast('Added to the media bin and tagged in the prompt', 'info');
  };

  // Scout: study a link or a picked file, save the direction to the Library and attach it to this prompt
  const inspire = async (opts: {url?: string; pick?: boolean; src?: string}, note?: string) => {
    const ref = await track('Scout is studying the reference…', run(call<LibraryItem | null>('agent:inspire', {...opts, note})));
    if (!ref) return;
    setDirections([...directions.filter((d) => d.title !== ref.title), {title: ref.title, prompt: ref.prompt ?? ''}]);
    toast(`Saved "${ref.title}" to your Library and attached it to this prompt`, 'info');
    window.dispatchEvent(new Event('vs-library'));
  };

  // footage on the timeline or a clip selection means the user is editing, not generating from scratch
  useEffect(() => {
    if (selection.length) setMode('edit');
  }, [selection.length]);

  // a brief typed on the launcher is planned as soon as the project opens
  useEffect(() => {
    if (!autoBrief) return;
    setMode('generate');
    setText(autoBrief.text);
    submit(autoBrief.text);
  }, [autoBrief?.n]);

  // the roster's "Ask in chat" puts @name at the start of the prompt
  useEffect(() => {
    const onMention = (e: Event) => {
      const name = (e as CustomEvent<string>).detail;
      setText((t) => {
        const next = `@${name} ${t.replace(/^@[\w-]+\s*/, '')}`;
        requestAnimationFrame(() => (input.current?.focus(), input.current?.setSelectionRange(next.length, next.length), setCaret(next.length)));
        return next;
      });
    };
    window.addEventListener('vs-mention', onMention);
    return () => window.removeEventListener('vs-mention', onMention);
  }, []);

  // "Ask an agent" on media in the bin: tag the files in the prompt
  useEffect(() => {
    const onTag = (e: Event) => {
      const srcs = (e as CustomEvent<string[]>).detail;
      setMode((m) => (m === 'generate' ? 'edit' : m));
      setText((t) => {
        const tags = srcs.map((s) => `@${assetName(s)}`).filter((tag) => !t.includes(tag)).join(' ');
        const next = `${t.trimEnd()}${t.trim() && tags ? ' ' : ''}${tags} `;
        requestAnimationFrame(() => (input.current?.focus(), input.current?.setSelectionRange(next.length, next.length), setCaret(next.length)));
        return next;
      });
    };
    window.addEventListener('vs-tag-assets', onTag);
    return () => window.removeEventListener('vs-tag-assets', onTag);
  }, []);

  // "Ask an agent" from a clip's context menu lands here
  useEffect(() => {
    if (!focus) return;
    setMode('edit');
    input.current?.focus();
  }, [focus]);

  const submit = async (override?: string) => {
    const raw = (override ?? text).trim();
    if (!raw) return;
    remember(raw);
    setGhost('');
    const who = override === undefined ? target : undefined;
    const sent = override === undefined ? refs.map((r) => r.src) : [];
    const assetsOut = [...taggedAssets, ...sent];
    if (sent.length && ['scout', 'slop', 'library', 'visual'].includes(who?.name ?? '')) toast(`@${who!.name} works from the cut itself; the reference images were not sent`, 'info');
    if (override === undefined) setRefs([]);
    const brief = who ? raw.replace(new RegExp(`(^|\\s)@${who.name}(?=\\s|$)`, 'i'), ' ').trim() : raw;
    // the box empties as soon as you send, whatever runs it
    if (override === undefined) setText('');
    if (who?.name === 'orchestrator' || (override === undefined && !who && mode === 'orchestrate')) {
      setText('');
      await track('Orchestrator is running the team…', run(call('agent:orchestrate', {goal: brief, directions, assets: assetsOut})));
      toast('The Orchestrator finished. Every step is saved to history.', 'info');
      return onFinished();
    }
    if (who?.name === 'scout') {
      const url = linksIn(brief)[0];
      // Scout studies a link, or videos tagged from the media bin (@clip.mp4), one breakdown each
      const videos = taggedAssets.filter((s) => media.find((m) => m.src === s)?.type === 'video');
      if (!url && !videos.length) return toast('Give @scout a reel link, or tag a video from your media (@name.mp4) or attach one with +', 'info');
      setText('');
      const note = videos.reduce((t, s) => t.replace(`@${assetName(s)}`, ''), url ? brief.replace(url, '') : brief).trim() || undefined;
      if (url) await inspire({url}, note);
      for (const src of videos) await inspire({src}, note);
      return;
    }
    if (who?.name === 'library') {
      setText('');
      // its direction joins the attached styles, so the next @director or @orchestrator job follows it
      const r = await track('Librarian is searching the library…', run(call<{directions: Direction[]}>('agent:library', {brief})));
      if (r?.directions?.length) setDirections([...directions.filter((d) => !r.directions.some((x) => x.title === d.title)), ...r.directions]);
      return onFinished();
    }
    if (who?.name === 'slop') {
      setText('');
      await track('Slop Killer is checking…', run(call('agent:slop', {note: brief})));
      return onFinished();
    }
    if (who?.name === 'visual') {
      setText('');
      await track('Visual Director is picking the frames…', run(call('agent:visual', {brief, directions})));
      return onFinished();
    }
    if (who?.custom || who?.name === 'editor') {
      setText('');
      await track(`${who.custom ? who.name : 'Editor'} is working…`, run(call('agent:edit', {instruction: brief, selection: selection.map((c) => c.id), directions, assets: assetsOut, agent: who.custom ? who.name : undefined})));
      return onFinished();
    }
    if (override !== undefined || who?.name === 'director' || mode === 'generate') {
      const p = await track('Director is planning…', run(call<Plan>('agent:plan', {brief, directions, assets: assetsOut})));
      if (p) setPlan(p);
      // nothing came back (an error is already shown): give the words back to edit and resend
      else if (override === undefined) setText((t) => t || raw);
    } else {
      setText('');
      await track('Editor is working…', run(call('agent:edit', {instruction: brief, selection: selection.map((c) => c.id), directions, assets: assetsOut})));
      onFinished();
    }
  };

  const build = async () => {
    if (!plan) return;
    const p = plan;
    setPlan(null);
    setText('');
    await track(`Building ${p.shots.length} scenes…`, run(call('agent:build', {plan: p, at: placeAt === 'playhead' ? getFrame() : undefined})));
    toast(`"${p.title}" is built and saved to history`, 'info');
    onFinished();
  };

  const patchShot = (i: number, patch: Partial<Plan['shots'][number]>) => setPlan((p) => p && {...p, shots: p.shots.map((s, j) => (j === i ? {...s, ...patch} : s))});

  const full = view === 'full';
  // full window: the main pane follows the running agent until you pick one
  const shown = full ? viewed ?? agents.find((a) => a.status === 'running') ?? agents[0] : viewed;
  // Run again: the same job from the start. Continue: finish what a stopped run left. Both wait their turn in the queue.
  const retry = (id: string) => async (mode: 'again' | 'continue' = 'again') => (await run(call('agent:retry', {id, mode})), onFinished());

  const nRunning = agents.filter((a) => a.status === 'running').length;
  const header = (
    <div className={`panel-title ap-header ${onDragHeader && !full ? 'draggable' : ''}`} onPointerDown={(e) => !full && !(e.target as HTMLElement).closest('button') && onDragHeader?.(e)} title={onDragHeader && !full ? 'Drag to dock it on the other side' : undefined}>
      {onDragHeader && !full && <span className="grip"><Icon name="grip" size={14} /></span>}
      <span className="ap-h-title">Agents</span>
      {agents.length > 0 && <span className="ap-h-count" title={`${nRunning} working, ${agents.length} in this project`}>{nRunning ? <><i />{nRunning}<span> working</span></> : `${agents.length}`}</span>}
      {nRunning > 0 && <ClockChip />}
      <span className="spacer" />
      {running && <button className="icon danger" title="Stop all agents" onClick={() => call('agent:stop')}><Icon name="stop" size={14} /></button>}
      {agents.some((a) => a.status !== 'running') && <button className="icon" title="Clear finished agents" onClick={() => (call('agents:clear'), setViewing(null))}><Icon name="trash" size={14} /></button>}
      <button className="icon" title="Canvas: draw a pipeline of agents and tools (⌘K)" onClick={() => window.dispatchEvent(new Event('vs-canvas'))}><Icon name="diagram" size={14} /></button>
      {full
        ? <button className="icon" title="Back to the sidebar (Esc)" onClick={() => onView('sidebar')}><Icon name="minimize" size={14} /></button>
        : <button className="icon" title="Full window: watch every agent work (⇧⌘A)" onClick={() => onView('full')}><Icon name="maximize" size={14} /></button>}
      {!full && onSwap && <button className="icon" title={`Move ${side === 'left' ? 'right' : 'left'}`} onClick={onSwap}><Icon name="swap" size={14} /></button>}
      {!full && <button className="icon" title="Collapse" onClick={onCollapse}><Icon name={side === 'left' ? 'panelLeft' : 'panelRight'} size={14} /></button>}
    </div>
  );

  const empty = (
    <div className="feed-empty">
      <div className="fe-cast">{(['orchestrator', 'director', 'editor', 'music', 'scout'] as Role[]).map((r, i) => <span key={r} style={{['--i' as any]: i}}><Avatar agent={{name: ROLE_NAME[r], role: r, color: agentColor(r), status: 'done'}} size={34} /></span>)}</div>
      <b className="fe-title">What should we make?</b>
      <span className="fe-sub">{mode === 'orchestrate' ? 'Describe the goal. The Orchestrator divides it into tasks and the Director runs the reel.' : mode === 'generate' ? 'Describe a video. The Director plans the shots, Builders make them.' : 'Ask for a change. The Editor works on the timeline live.'}</span>
      <span className="fe-keys"><kbd>@</kbd> agents, assets, styles · <kbd>⌘V</kbd> paste a reference image · <kbd>Tab</kbd> accept a suggestion · <kbd>⌘↵</kbd> send</span>
    </div>
  );

  const planCard = plan && (
    <div className="plan-card">
      <div className="row"><input className="plan-title" value={plan.title} onChange={(e) => setPlan({...plan, title: e.target.value})} /></div>
      <label className="muted small">Style (every Builder gets this)</label>
      <textarea rows={4} value={plan.style} onChange={(e) => setPlan({...plan, style: e.target.value})} />
      <label className="muted small">{plan.shots.length} shots · {(plan.shots.reduce((n, s) => n + s.durationInFrames, 0) / project.fps).toFixed(1)}s</label>
      {plan.shots.map((s, i) => (
        <div key={i} className="shot">
          <div className="row">
            <span className="shot-n">{i + 1}</span>
            <input value={s.name} onChange={(e) => patchShot(i, {name: e.target.value.replace(/[^A-Za-z0-9]/g, '')})} />
            <input type="number" className="secs" min={0.5} step={0.5} value={+(s.durationInFrames / project.fps).toFixed(2)} onChange={(e) => patchShot(i, {durationInFrames: Math.max(15, Math.round(Number(e.target.value) * project.fps))})} />
            <span className="muted small">s</span>
            <button className="icon" title="Remove shot" onClick={() => setPlan({...plan, shots: plan.shots.filter((_, j) => j !== i)})}><Icon name="x" size={14} /></button>
          </div>
          <textarea rows={3} value={s.brief} onChange={(e) => patchShot(i, {brief: e.target.value})} />
        </div>
      ))}
      <div className="row">
        <select value={placeAt} onChange={(e) => setPlaceAt(e.target.value as any)}>
          <option value="end">Add after {(projectDuration(project) / project.fps).toFixed(1)}s (end)</option>
          <option value="playhead">Add at playhead ({(getFrame() / project.fps).toFixed(1)}s)</option>
        </select>
        <span className="spacer" />
        <button className="ghost" onClick={() => setPlan(null)}>Discard</button>
        <button className="primary" disabled={!plan.shots.length} onClick={build}>Build {plan.shots.length} scenes</button>
      </div>
    </div>
  );

  // agents waiting on the user: pinned above the chat box so a question is never missed
  const asking = agents.filter((a) => a.question && a.status === 'running');
  // working agents first (asking, running, queued), then the rest newest first
  const rank = (a: Agent) => (a.question ? 0 : a.status === 'running' ? 1 : a.queued ? 2 : 3);
  const ordered = [...agents].sort((x, y) => rank(x) - rank(y) || y.startedAt - x.startedAt);
  const feedPage = useInfinite(ordered, 40, full);
  // right-click on an agent: everything you can do with it in one place
  const [cardMenu, setCardMenu] = useState<MenuState>(null);
  // a specialist the Orchestrator made, being kept as one of the user's own @agents
  const [keeping, setKeeping] = useState<Agent | null>(null);
  const agentMenu = (e: React.MouseEvent, a: Agent) => {
    e.preventDefault();
    const live = a.status === 'running';
    const lastText = [...a.log].reverse().find((x) => x.type === 'text' && x.text)?.text;
    const handle = a.role === 'editor' && a.name !== 'Editor' ? a.name : ['orchestrator', 'director', 'editor', 'scout'].includes(a.role) ? a.role : null;
    const parent = agents.find((x) => x.id === a.parent);
    const items: MenuItem[] = [
      {label: a.question ? 'Answer its question…' : live ? 'Open and message…' : 'Open', onClick: () => setViewing(a.id)},
      ...(!live && !a.queued ? [
        {label: 'Continue where it stopped', disabled: !(a.status === 'error' && a.continuable), onClick: () => retry(a.id)('continue')} as MenuItem,
        {label: 'Run again from the start', disabled: !a.retryable, onClick: () => retry(a.id)('again')} as MenuItem,
      ] : []),
      '-',
      ...(handle ? [{label: `Ask @${handle} in chat`, onClick: () => window.dispatchEvent(new CustomEvent('vs-mention', {detail: handle}))} as MenuItem] : []),
      {label: 'Copy its task', disabled: !a.purpose, onClick: () => a.purpose && navigator.clipboard.writeText(a.purpose).then(() => toast('Task copied', 'info'))},
      {label: 'Copy its last message', disabled: !lastText, onClick: () => lastText && navigator.clipboard.writeText(lastText).then(() => toast('Message copied', 'info'))},
      ...(a.role === 'specialist' ? [{label: settings?.customAgents.some((c) => c.name.toLowerCase() === handleOf(a.name)) ? `Update my @${handleOf(a.name)}…` : 'Save as my agent…', onClick: () => setKeeping(a)} as MenuItem] : []),
      ...(parent ? [{label: `Open ${parent.name} (started it)`, onClick: () => setViewing(parent.id)} as MenuItem] : []),
      '-',
      ...(live ? [
        {label: agents.some((x) => x.parent === a.id && x.status === 'running') ? `Stop ${a.name} and its helpers` : `Stop ${a.name}`, danger: true, onClick: () => run(call('agent:stop-one', a.id))} as MenuItem,
        {label: 'Stop all agents', danger: true, onClick: () => call('agent:stop')} as MenuItem,
      ] : [{label: 'Remove from list', danger: true, onClick: () => (run(call('agents:remove', a.id)), viewing === a.id && setViewing(null))} as MenuItem]),
    ];
    setCardMenu({x: e.clientX, y: e.clientY, items});
  };
  // sub-agents follow the agent that started them, oldest first, so a run reads top to bottom
  const tree: {a: Agent; depth: number}[] = [];
  {
    const ids = new Set(feedPage.shown.map((a) => a.id));
    const kids = new Map<string, Agent[]>();
    for (const a of feedPage.shown) if (a.parent && ids.has(a.parent)) kids.set(a.parent, [...(kids.get(a.parent) ?? []), a]);
    const walk = (a: Agent, depth: number) => {
      tree.push({a, depth});
      for (const k of (kids.get(a.id) ?? []).sort((x, y) => x.startedAt - y.startedAt)) walk(k, depth + 1);
    };
    for (const a of feedPage.shown) if (!a.parent || !ids.has(a.parent)) walk(a, 0);
  }
  const cards = tree.map(({a, depth}) => <AgentCard key={a.id} a={a} depth={depth} run={run} selected={full && shown?.id === a.id} onOpen={() => setViewing(a.id)} onRetry={retry(a.id)} onMenu={(e) => agentMenu(e, a)} />);
  // the task box goes away once every task is done and the Orchestrator has finished, or when closed
  const [closedBoard, setClosedBoard] = useState('');
  const rawBoard = tasksOf(agents);
  const boardKey = rawBoard ? rawBoard.tasks.map((t) => t.owner + t.title).join('|') : '';
  const board = rawBoard && boardKey !== closedBoard && (rawBoard.live || rawBoard.tasks.some((t) => t.state !== 'done')) ? rawBoard : null;

  const MODES = [{id: 'orchestrate', icon: 'layers', label: 'Orchestrate', tip: 'The Orchestrator divides the goal into tasks; the Director runs the reel'}, {id: 'generate', icon: 'sparkles', label: 'Generate', tip: 'The Director plans shots for you to approve, then Builders make them'}, {id: 'edit', icon: 'scissors', label: 'Edit', tip: 'The Editor changes the timeline live'}] as const;
  const composer = (
    <div className="composer">
      {asking.length > 0 && (
        <div className="ask-tray" role="alert">
          <div className="ask-tray-head"><span className="ask-dot" />{asking.length === 1 ? `${asking[0].name} is waiting for your answer` : `${asking.length} agents are waiting for your answer`}</div>
          <div className="ask-tray-list">
            {asking.map((a) => (
              <div key={a.id} className="ask-tray-item" style={{['--c' as any]: a.color}}>
                <button className="ask-tray-who" onClick={() => setViewing(a.id)} title="Open this agent"><i />{a.name}</button>
                <QuestionBox a={a} run={run} compact />
              </div>
            ))}
          </div>
        </div>
      )}
      {board && <TaskBoard board={board} onClose={() => setClosedBoard(boardKey)} />}
      <div className={`composer-box ${refDrop ? 'ref-drop' : ''}`} onDragOver={(e) => [...e.dataTransfer.items].some((i) => i.type.startsWith('image/')) && (e.preventDefault(), e.stopPropagation(), setRefDrop(true))} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setRefDrop(false)} onDrop={onRefDrop}>
      {refDrop && <div className="ref-drop-hint"><Icon name="image" size={18} /> Drop to attach as a reference</div>}
      {refs.length > 0 && (
        <div className="ref-strip">
          {refs.map((r) => (
            <figure key={r.src} className="ref-thumb" title={`${r.name}: a reference the agents will see`}>
              <img src={r.thumb} alt="" />
              <button className="ref-x" title="Remove" onClick={() => setRefs((x) => x.filter((y) => y.src !== r.src))}><Icon name="x" size={10} /></button>
              <button className="ref-use" title="Put this image into the media bin so it can be used in the video" onClick={() => useRef_(r.src)}>Use in video</button>
            </figure>
          ))}
          <span className="ref-note">Agents will see {refs.length === 1 ? 'this image' : `these ${refs.length} images`}</span>
        </div>
      )}
      {(directions.length > 0 || selection.length > 0 || links.length > 0) && (
        <div className="chips">
          {selection.map((c) => <span key={c.id} className="chip clip-chip"><Icon name="clip" size={12} /> {c.name ?? c.scene ?? c.type}</span>)}
          {directions.map((d) => (
            <span key={d.title} className="chip ref-chip" title="Style reference, blended into the brief"><Icon name="layers" size={12} /> {d.title}<button onClick={() => setDirections(directions.filter((x) => x !== d))}><Icon name="x" size={11} /></button></span>
          ))}
          {links.map((u) => (
            <span key={u} className="chip link-chip" title={u}>
              <span className={`plat plat-${platformOf(u).toLowerCase()}`}>{platformOf(u)}</span>
              <span className="link-path">{u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 34)}</span>
              <button title="Study this video with Scout" disabled={!!busy} onClick={() => (setText(text.replace(u, '').trim()), inspire({url: u}))}><Icon name="sparkles" size={11} /> Inspire</button>
            </span>
          ))}
        </div>
      )}
      <div className="input-wrap">
        {frag !== undefined && settings && (
          <div className="mention-menu" role="listbox">
            {options.map((m, i) => (
              <div key={m.name} role="option" aria-selected={i === pick} className={`mention ${i === pick ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), complete(m.name))} onMouseEnter={() => setPick(i)}>
                <b style={{color: agentColor(m.name)}}>@{m.name}</b><span className="ellipsis">{m.desc}</span><em>{modelLabel(m.model)}</em>
              </div>
            ))}
            {extras.length > 0 && <div className="mention-sep">Assets, styles and references</div>}
            {extras.map((x, j) => {
              const i = options.length + j;
              if (x.kind === 'asset') return (
                <div key={x.src} className={`mention ${i === pick ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), attach(x))} onMouseEnter={() => setPick(i)}>
                  {x.type === 'audio' ? <span className="asset-thumb"><Icon name="music" size={12} /></span> : <img loading="lazy" decoding="async" className="asset-thumb" src={x.type === 'image' ? `${previewUrl}${x.src}` : `${previewUrl}.cache/thumbs/${assetName(x.src)}.jpg`} alt="" />}
                  <span className="ellipsis grow asset-name">@{assetName(x.src)}</span><em>Asset · {x.type}</em>
                </div>
              );
              return x.kind === 'style' ? (
                <div key={x.item.id} className={`mention ${i === pick ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), attach(x))} onMouseEnter={() => setPick(i)}>
                  <span className="ref-ico"><Icon name="layers" size={13} /></span><span className="ellipsis grow">{x.item.title}</span><em>{x.item.source === 'reference' ? 'My style' : x.item.source === 'preset' ? 'Preset' : 'prompt-motion'}</em>
                </div>
              ) : (
                <div key={x.url} className={`mention ${i === pick ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), attach(x))} onMouseEnter={() => setPick(i)}>
                  <span className={`plat plat-${x.platform.toLowerCase()}`}>{x.platform}</span><span className="ellipsis grow">{x.url.replace(/^https?:\/\/(www\.)?/, '')}</span><em>Saved link</em>
                </div>
              );
            })}
            <div className={`mention create ${pick === menuSize - 1 ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), setCreating(frag ?? ''))} onMouseEnter={() => setPick(menuSize - 1)}>
              <Icon name="plus" size={13} /> Create agent{frag ? ` @${frag}` : ''}…
            </div>
          </div>
        )}
        <div className="hl" ref={hl} aria-hidden>{painted}{ghost && atEnd && <span className="ghost">{ghost}<kbd>Tab</kbd></span>}{'\n'}</div>
        <textarea
          className="hl-input"
          onScroll={(e) => hl.current && (hl.current.scrollTop = e.currentTarget.scrollTop)}
          ref={input}
          rows={2}
          value={text}
          placeholder={mode === 'orchestrate' ? 'Describe the goal. The Orchestrator plans, builds and edits with the whole team until it is done. Type @ to tag assets or styles.' : mode === 'generate' ? 'Describe the video, or type @ to pick an agent. Paste a reel link and @scout turns it into a style.' : selection.length ? 'What should change in the selected clips? Type @ for agents.' : 'e.g. cut the first 2 seconds, add a title over the intro. Type @ for agents.'}
          onPaste={onPaste}
          onChange={(e) => (setText(e.target.value), setCaret(e.target.selectionStart), setPick(0))}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (frag !== undefined) {
              const n = menuSize;
              if (e.key === 'ArrowDown') return (e.preventDefault(), setPick((pick + 1) % n));
              if (e.key === 'ArrowUp') return (e.preventDefault(), setPick((pick - 1 + n) % n));
              if (e.key === 'Enter' || e.key === 'Tab') return (e.preventDefault(), pick < options.length ? complete(options[pick].name) : pick < options.length + extras.length ? attach(extras[pick - options.length]) : setCreating(frag));
              if (e.key === 'Escape') return (e.preventDefault(), setCaret(0));
            }
            if (ghost && atEnd) {
              if (e.key === 'Tab' && !e.shiftKey) return (e.preventDefault(), acceptGhost());
              if (e.key === 'ArrowRight' && (e.metaKey || e.altKey)) return (e.preventDefault(), acceptGhost(true));
              if (e.key === 'Escape') return (e.preventDefault(), setGhost(''));
            }
            // Enter sends; Shift+Enter starts a new line (⌘↵ still sends)
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), submit());
          }}
        />
      </div>
      <div className="cb-bar">
        <div className="cb-modes" role="radiogroup" aria-label="Mode">
          {MODES.map((m) => <button key={m.id} role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'on' : ''} title={m.tip} onClick={() => setMode(m.id)}><Icon name={m.icon} size={13} />{mode === m.id && <span>{m.label}</span>}</button>)}
        </div>
        <button className="icon" title="Add media to the prompt, or a reference video for Scout" onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setCardMenu({x: r.left, y: r.top - 118, items: [
            {label: 'Attach reference images…', onClick: () => addRefs({pick: true})},
            {label: 'Add media to this prompt…', onClick: attachAsset},
            {label: 'Break down a reference video (Scout)…', disabled: !!busy, onClick: () => inspire({pick: true}, text.trim() || undefined)},
          ]});
        }}><Icon name="plus" size={15} /></button>
        <span className="cb-hint ellipsis">{busy ?? (target ? `To @${target.name}` : '')}</span>
        <button className={`cb-send ${text.trim() ? 'ready' : ''}`} disabled={!text.trim()} onClick={() => submit()} title={`${busy ? 'Queue: runs when the current agent finishes' : target?.name === 'scout' ? 'Study' : target?.name === 'orchestrator' || (!target && mode === 'orchestrate') ? 'Go' : mode === 'generate' && !target?.custom ? 'Plan' : 'Run'} (⌘↵)`}>
          {busy ? <span className="cb-q">Queue</span> : <Icon name="arrowUp" size={15} />}
        </button>
      </div>
      </div>
    </div>
  );

  const formModal = creating !== null && settings && (
    <AgentForm
      initial={creating}
      models={settings.available}
      defaultModel={settings.models.editor}
      run={run}
      onClose={(name) => {
        setCreating(null);
        window.dispatchEvent(new Event('vs-settings'));
        if (name) complete(name);
      }}
    />
  );

  const form = (
    <>
      <ContextMenu menu={cardMenu} onClose={() => setCardMenu(null)} />
      {formModal}
      {keeping && settings && (
        <AgentForm
          initial={handleOf(keeping.name)}
          instructionsInit={specialistInstructions(keeping)}
          title={`Keep ${keeping.name}`}
          note={`${keeping.name} was made by the Orchestrator for one job. Saved, it becomes your own @agent: call it from any project. It edits the timeline like the Editor and can ask Builders for motion graphics.`}
          models={settings.available}
          defaultModel={keeping.model}
          run={run}
          onClose={(name) => {
            setKeeping(null);
            window.dispatchEvent(new Event('vs-settings'));
            if (name) toast(`Saved @${name}. Type @${name} to call it.`, 'info');
          }}
        />
      )}
    </>
  );

  if (full) return (
    <div className="agent-panel full">
      <div className="full-left">
        {header}
        <div className="feed">{agents.length ? <>{cards}{feedPage.sentinel}</> : empty}</div>
        {composer}
      </div>
      <div className="full-main">
        {plan ? <div className="full-plan">{planCard}</div>
          : shown ? <AgentView inline a={shown} agents={agents} run={run} onClose={() => setViewing(null)} onOpen={setViewing} onRetry={retry(shown.id)} onDetails={() => setDetails(shown.id)} />
            : <div className="full-empty"><Icon name="sparkles" size={28} /><b>No agents yet</b><span className="muted">Write a goal on the left. Every agent shows up here as it works.</span></div>}
      </div>
      {detailed && <AgentView a={detailed} agents={agents} run={run} onClose={() => setDetails(null)} onOpen={(id) => (setViewing(id), setDetails(id))} onRetry={retry(detailed.id)} />}
      {form}
    </div>
  );

  return (
    <div className="agent-panel">
      {header}
      <div className="feed">
        {!agents.length && !plan && empty}
        {planCard}
        {cards}
        {feedPage.sentinel}
      </div>
      {composer}
      {viewed && <AgentView a={viewed} agents={agents} run={run} onClose={() => setViewing(null)} onOpen={setViewing} onRetry={retry(viewed.id)} />}
      {form}
    </div>
  );
});

// A user-made agent: an Editor with its own name, speciality and model, reachable as @name.
const CAP_ICON: Record<string, React.ComponentProps<typeof Icon>['name']> = {timeline: 'scissors', vision: 'eye', audio: 'volume', motion: 'shapes', product: 'image', research: 'search'};
const CAP_LABEL: Record<string, string> = {timeline: 'Edit timeline', vision: 'See & hear', audio: 'Audio', motion: 'Motion graphics', product: 'Cutouts', research: 'Web research'};
// one-click starting points; the user edits them
const STARTERS: {name: string; label: string; text: string; caps?: string[]}[] = [
  {name: 'colorist', label: 'Colorist', text: 'You are a colorist. Give the footage one consistent, flattering look: pick a grade that fits the mood, keep skin tones natural, add subtle grain and vignette. Never change the cut or the timing.'},
  {name: 'captioner', label: 'Captions', text: 'You are a captions specialist. Add short, punchy word-timed captions for every spoken line, bottom safe area, highlight the key words in the accent colour. Never change the footage.'},
  {name: 'hook-doctor', label: 'Hook doctor', text: 'You fix the first 3 seconds. Find the strongest line in the footage (pick_highlights, find_moments), open on it, add a bold text hook and a punch-in. Keep the rest of the cut as it is.'},
  {name: 'reviewer', label: 'Reviewer', text: 'You review the cut like a picky viewer. Watch the timeline, list every problem (dead air, weak hook, unreadable text, jump cuts, audio levels) with timecodes and a fix for each. Change nothing.', caps: ['vision']},
];

export function AgentForm({initial, instructionsInit = '', capsInit, title = 'New agent', note, models, defaultModel, run, onClose}: {initial: string; instructionsInit?: string; capsInit?: string[]; title?: string; note?: string; models: string[]; defaultModel: string; run: <T>(p: Promise<T>) => Promise<T | undefined>; onClose: (name?: string) => void}) {
  const [name, setName] = useState(initial);
  const [instructions, setInstructions] = useState(instructionsInit);
  const [model, setModel] = useState(defaultModel);
  // undefined = can use every tool; a list limits it to those abilities
  const [caps, setCaps] = useState<string[] | undefined>(capsInit);
  const [saving, setSaving] = useState(false);
  const isNew = title === 'New agent';
  const valid = /^[A-Za-z][\w-]{1,23}$/.test(name) && instructions.trim().length > 0;
  const color = agentColor(name || 'agent');
  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    const r = await run(call('agents:save', {name, instructions, model, ...(caps && {capabilities: caps})}));
    setSaving(false);
    if (r) onClose(name);
  };
  const toggle = (c: string) => caps && setCaps(caps.includes(c) ? caps.filter((x) => x !== c) : [...caps, c]);
  return (
    <div className="modal" onClick={() => onClose()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="modal-body agent-form" onClick={(e) => e.stopPropagation()}>
        <div className="af-head">
          <span className="af-avatar" style={{['--c' as any]: color}}>{(name || '?').slice(0, 1).toUpperCase()}</span>
          <div className="grow">
            <h2>{title}</h2>
            <p className="muted small">{note ?? 'Saved for every project. Call it with @name, or drop it into a Canvas pipeline.'}</p>
          </div>
          <button className="icon" title="Close" onClick={() => onClose()}><Icon name="x" size={14} /></button>
        </div>

        <div className="af-body">
          {isNew && !instructions.trim() && (
            <div className="af-starters">
              <span className="af-label">Start from</span>
              <div>{STARTERS.map((s) => <button key={s.name} className="af-chip" onClick={() => (setInstructions(s.text), !name && setName(s.name), setCaps(s.caps))}>{s.label}</button>)}</div>
            </div>
          )}

          <label className="af-field">
            <span className="af-label">Handle</span>
            <span className={`af-handle ${name && !/^[A-Za-z][\w-]{1,23}$/.test(name) ? 'bad' : ''}`}>
              <b>@</b>
              <input autoFocus spellCheck={false} maxLength={24} placeholder="colorist" value={name} onChange={(e) => setName(e.target.value.replace(/[^\w-]/g, ''))} onKeyDown={(e) => e.key === 'Enter' && save()} />
            </span>
            {name && !/^[A-Za-z][\w-]{1,23}$/.test(name) && <em className="af-hint bad">Start with a letter, 2–24 characters</em>}
          </label>

          <label className="af-field">
            <span className="af-label">Instructions<em>{instructions.length}/4000</em></span>
            <textarea rows={6} maxLength={4000} placeholder="Who it is, what it does, and what it must never touch. Everything wired into it in a pipeline is added as context." value={instructions} onChange={(e) => setInstructions(e.target.value)} onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && save()} />
          </label>

          <div className="af-field">
            <span className="af-label">Model</span>
            <div className="seg af-seg">{models.map((m) => <button key={m} className={model === m ? 'on' : ''} onClick={() => setModel(m)}>{modelLabel(m)}</button>)}</div>
          </div>

          <div className="af-field">
            <span className="af-label">Access</span>
            <div className="seg af-seg">
              <button className={!caps ? 'on' : ''} onClick={() => setCaps(undefined)}>Full editor</button>
              <button className={caps ? 'on' : ''} onClick={() => setCaps(caps ?? ['vision', 'timeline'])}>Only what I pick</button>
            </div>
            {caps ? (
              <div className="af-caps">
                {Object.keys(AGENT_CAPS).map((c) => (
                  <button key={c} className={`af-cap ${caps.includes(c) ? 'on' : ''}`} onClick={() => toggle(c)} aria-pressed={caps.includes(c)}>
                    <Icon name={CAP_ICON[c] ?? 'sliders'} size={14} />
                    <span><b>{CAP_LABEL[c] ?? c}</b><em>{AGENT_CAPS[c]}</em></span>
                    <i className="af-check">{caps.includes(c) && <Icon name="check" size={11} />}</i>
                  </button>
                ))}
              </div>
            ) : <em className="af-hint">Every editing, audio and graphics tool, like the Editor. Pick a few instead for a reviewer that only looks and reports.</em>}
          </div>
        </div>

        <div className="af-foot">
          <span className="muted small">{caps ? `${caps.length} abilit${caps.length === 1 ? 'y' : 'ies'}` : 'Full access'} · {modelLabel(model)}</span>
          <span className="spacer" />
          <button className="ghost" onClick={() => onClose()}>Cancel</button>
          <button className="primary" disabled={!valid || saving} onClick={save}>{saving ? 'Saving…' : `${isNew ? 'Create' : 'Save'} @${name || 'agent'}`}</button>
        </div>
      </div>
    </div>
  );
}

const ago = (secs: number) => (secs < 60 ? `${secs}s` : secs < 3600 ? `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, '0')}s` : `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`);

// One agent in the feed. Sub-agents sit under the agent that started them, joined by a line (depth).
function AgentCard({a, run, selected, depth = 0, onOpen, onRetry, onMenu}: {a: Agent; run: <T>(p: Promise<T>) => Promise<T | undefined>; selected?: boolean; depth?: number; onOpen: () => void; onRetry: (mode?: 'again' | 'continue') => void; onMenu: (e: React.MouseEvent) => void}) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (a.status !== 'running') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [a.status]);
  const log = currentRun(a.log);
  const last = [...log].reverse().find((e) => e.type !== 'done');
  const done = log.find((e) => e.type === 'done');
  const steps = log.filter((e) => e.type === 'tool').length;
  const secs = Math.max(0, Math.round(((done ? done.at : a.status === 'running' ? Date.now() : log.at(-1)?.at ?? a.startedAt) - a.startedAt) / 1000));
  const err = a.status === 'error' && !a.queued ? [...log].reverse().find((e) => e.type === 'error')?.text : undefined;
  const runs = a.log.filter((e) => e.type === 'restart').length + 1;
  return (
    <div className={`agent-card ${a.queued ? 'queued' : a.status} ${a.question ? 'asking' : ''} ${selected ? 'sel' : ''} ${depth ? `sub d${Math.min(depth, 3)}` : ''}`} style={{['--c' as any]: a.color}} onClick={onOpen} onContextMenu={onMenu} title="Open this agent · right-click for more">
      <div className="row">
        <Avatar agent={a} size={depth ? 26 : 32} />
        <div className="agent-meta">
          <div className="agent-name"><b className="ellipsis" title={a.name}>{a.name}</b><span className={`model ${modelFamily(a.model)}`}>{modelLabel(a.model)}</span></div>
          <div className="ac-sub ellipsis" title={a.purpose}>{a.role === 'specialist' ? `${a.capabilities?.length ? a.capabilities.join(' · ') : 'Specialist'}` : ROLE_LABEL[a.role]}</div>
        </div>
        <span className="spacer" />
        <span className="ac-meta">{runs > 1 && <em title={`Run ${runs} times; earlier runs are in its history`}>run {runs}</em>}{steps > 0 && <em title={`${steps} tool calls`}>{steps} step{steps === 1 ? '' : 's'}</em>}{!a.queued && <span>{ago(secs)}</span>}</span>
        <span className={`status ${a.queued ? 'queued' : a.status}`}>{a.question ? <Icon name="message" size={14} /> : a.status === 'running' ? <i className="spin" /> : a.queued ? <Icon name="retry" size={13} /> : a.status === 'done' ? <Icon name="check" size={14} /> : <Icon name="x" size={14} />}</span>
      </div>
      {a.queued ? <div className="last queued">{a.queued} is queued: it starts when the agent before it finishes</div>
        : a.question ? <QuestionBox a={a} run={run} compact />
        : err ? <div className="ac-error"><span className="ellipsis" title={err}>{err}</span>{a.retryable && <button className="ghost small" onClick={(e) => (e.stopPropagation(), onRetry(a.continuable ? 'continue' : 'again'))}><Icon name="retry" size={11} /> {a.continuable ? 'Continue' : 'Retry'}</button>}</div>
        : last && <div className={`last ${last.type} ${a.status === 'running' ? 'live' : ''}`}>{fmt(last)}</div>}
    </div>
  );
}

// The Orchestrator's task board, read from its latest "Tasks:" update.
type Task = {state: 'todo' | 'doing' | 'done' | 'blocked'; owner: string; title: string};
function tasksOf(agents: Agent[]): {tasks: Task[]; live: boolean} | null {
  const o = agents.find((a) => a.role === 'orchestrator');
  const text = o && [...o.log].reverse().find((e) => e.type === 'text' && e.text?.startsWith('Tasks:'))?.text;
  if (!o || !text) return null;
  const mark: Record<string, Task['state']> = {x: 'done', '~': 'doing', ' ': 'todo', '!': 'blocked'};
  const tasks = text.split('\n').slice(1).map((l) => l.match(/^\[(.)\]\s*([^:]+):\s*(.+)$/)).filter((m): m is RegExpMatchArray => !!m).map((m) => ({state: mark[m[1]] ?? 'todo', owner: m[2].trim(), title: m[3].trim()}));
  return tasks.length ? {tasks, live: o.status === 'running'} : null;
}
function TaskBoard({board, onClose}: {board: {tasks: Task[]; live: boolean}; onClose: () => void}) {
  const [open, setOpen] = useState(true);
  const done = board.tasks.filter((t) => t.state === 'done').length;
  const color = (o: string) => agentColor(o === 'builders' ? 'builder' : o);
  return (
    <div className={`taskboard ${open ? 'open' : ''}`}>
      <button className="tb-head" onClick={() => setOpen(!open)}>
        <Icon name="list" size={13} /><b>Tasks</b><span className="tb-count">{done}/{board.tasks.length}</span>
        <span className="tb-bar"><i style={{width: `${(done / board.tasks.length) * 100}%`}} /></span>
        <span className={`tb-caret ${open ? 'open' : ''}`}><Icon name="chevronRight" size={12} /></span>
        <span className="tb-close" role="button" title="Hide the task list" onClick={(e) => (e.stopPropagation(), onClose())}><Icon name="x" size={12} /></span>
      </button>
      {open && (
        <ul>
          {board.tasks.map((t, i) => (
            <li key={i} className={`t-${t.state}`}>
              <span className="tb-mark">{t.state === 'done' ? <Icon name="check" size={10} /> : t.state === 'doing' && board.live ? <i className="spin" /> : t.state === 'blocked' ? '!' : null}</span>
              <span className="tb-owner" style={{['--c' as any]: color(t.owner)}}>{t.owner}</span>
              <span className="ellipsis" title={t.title}>{t.title}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// "Hook Finder" -> "hook-finder": a valid @handle (letters first, 2-24 chars)
const handleOf = (name: string) => (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 24) || 'helper').padEnd(2, 'x');
// what a kept specialist is told to be: its expertise and the job it did, as the starting instructions
const specialistInstructions = (a: Agent) => {
  const args = a.job?.args ?? {};
  const expertise = String(args.brief ?? '').replace(/^A specialist for: /, '');
  const parts = [expertise && `You are ${a.name}. ${expertise}`, (args.task ?? a.purpose) && `The kind of job you were made for:\n${args.task ?? a.purpose}`, a.capabilities?.length ? `Strengths: ${a.capabilities.join(', ')}.` : ''];
  return parts.filter(Boolean).join('\n\n').slice(0, 4000) || `You are ${a.name}.`;
};

const fmt = (e: Agent['log'][number]) =>
  e.type === 'user' || e.type === 'answer' ? `You: ${e.text}` : e.type === 'ask' ? `Asks: ${e.text}` : e.type === 'tool' ? `${e.tool?.replace(/^mcp__\w+?__/, '').replace(/_/g, ' ')} ${e.file?.split('/').slice(-2).join('/') ?? ''}` : e.type === 'done' ? `Done${e.cost ? ` · $${e.cost.toFixed(3)} equiv.` : ''}` : e.text ?? '';
