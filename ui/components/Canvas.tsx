import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Icon, IconName} from './Icon';
import {ContextMenu, MenuItem, MenuState} from './ContextMenu';
import {AgentForm} from './AgentPanel';
import {call, CustomAgent, LibraryItem, on, Project, Settings} from '../api';

// ---- graph model (mirrors core/canvas.mjs) ----
type NodeType = 'brief' | 'media' | 'reference' | 'style' | 'orchestrator' | 'director' | 'build' | 'editor' | 'agent' | 'specialist' | 'scout' | 'soundtrack' | 'tool' | 'approve' | 'note' | 'export';
type CNode = {id: string; type: NodeType; x: number; y: number; data: Record<string, any>};
type CEdge = {id: string; from: string; to: string};
type Graph = {id: string; title: string; description?: string; nodes: CNode[]; edges: CEdge[]};
type NodeState = {status: 'queued' | 'running' | 'done' | 'error' | 'skipped' | 'cached' | 'stopped'; error?: string; summary?: string; note?: string; startedAt?: number; endedAt?: number};
type Meta = {tools: Record<string, {label: string; target?: string}>; grades: string[]; moods: string[]; captionStyles: string[]; cutStyles: string[]; agents: string[]};
type Run = <T>(p: Promise<T>) => Promise<T | undefined>;
// the agent form: new, edit an existing @agent, or keep a specialist step as one. node: the step to point at it after saving.
type AgentDraft = {title: string; name: string; instructions: string; model?: string; capabilities?: string[]; note?: string; was?: string; node?: string; at?: {x: number; y: number}; after?: string};

const W = 240; // node width
const KIND: Record<NodeType, {kind: 'input' | 'agent' | 'tool' | 'control' | 'output' | 'note'; label: string; icon: IconName; color: string; blurb: string}> = {
  brief: {kind: 'input', label: 'Brief', icon: 'type', color: '#8d8d95', blurb: 'Your words: a goal, a script, notes'},
  media: {kind: 'input', label: 'Media', icon: 'film', color: '#8d8d95', blurb: 'Footage, images or audio from the bin'},
  reference: {kind: 'input', label: 'Reference link', icon: 'external', color: '#8d8d95', blurb: 'A reel or video to learn from'},
  style: {kind: 'input', label: 'Style', icon: 'image', color: '#8d8d95', blurb: 'A saved style or preset from your Library'},
  orchestrator: {kind: 'agent', label: 'Orchestrator', icon: 'layers', color: '#e64980', blurb: 'Runs the whole team for a goal'},
  director: {kind: 'agent', label: 'Director', icon: 'sparkles', color: '#7950f2', blurb: 'Plans a shot list'},
  build: {kind: 'agent', label: 'Build scenes', icon: 'shapes', color: '#fab005', blurb: 'Builders make every planned scene'},
  editor: {kind: 'agent', label: 'Editor', icon: 'scissors', color: '#228be6', blurb: 'Cuts and changes the timeline'},
  agent: {kind: 'agent', label: 'My agent', icon: 'smile', color: '#12b886', blurb: 'One of your saved @agents'},
  specialist: {kind: 'agent', label: 'Specialist', icon: 'particles', color: '#be4bdb', blurb: 'A one-off expert you describe'},
  scout: {kind: 'agent', label: 'Scout', icon: 'eye', color: '#15aabf', blurb: 'Breaks a reference down: track, drops, cuts, effects'},
  soundtrack: {kind: 'agent', label: 'Soundtrack', icon: 'music', color: '#20c997', blurb: 'Music team: researches, finds a free track, lays it in'},
  tool: {kind: 'tool', label: 'Tool', icon: 'sliders', color: '#fd7e14', blurb: 'Silences, captions, music… no agent needed'},
  approve: {kind: 'control', label: 'Ask me', icon: 'message', color: '#fcc419', blurb: 'Pauses until you approve or give notes'},
  note: {kind: 'note', label: 'Note', icon: 'list', color: '#5e5e66', blurb: 'A sticky note; does not run'},
  export: {kind: 'output', label: 'Export', icon: 'download', color: '#3ecf8e', blurb: 'Renders the video'},
};
const GROUPS: {title: string; types: NodeType[]}[] = [
  {title: 'Inputs', types: ['brief', 'media', 'reference', 'style']},
  {title: 'Agents', types: ['orchestrator', 'director', 'build', 'editor', 'soundtrack', 'agent', 'specialist', 'scout']},
  {title: 'Tools', types: ['tool']},
  {title: 'Flow', types: ['approve', 'export', 'note']},
];
const TOOL_ICON: Record<string, IconName> = {remove_silences: 'volumeOff', split_audio: 'music', split_into_chunks: 'clip', smooth_cuts: 'scissors', add_captions: 'type', compose_music: 'music', set_look: 'image', remove_fillers: 'scissors', level_voices: 'volume', beat_sync: 'music', reframe: 'maximize'};
const hasIn = (t: NodeType) => !['brief', 'media', 'reference', 'style', 'note'].includes(t);
const hasOut = (t: NodeType) => !['export', 'note'].includes(t);
const uid = (p: string) => `${p}${Math.random().toString(36).slice(2, 8)}`;
const blank = (): Graph => ({id: uid('cv'), title: 'Untitled pipeline', nodes: [], edges: []});
const nodeH = (n: CNode) => (n.type === 'note' ? 120 : 96);

// what a node shows as its one-line body
const bodyOf = (n: CNode, meta: Meta | null, media: Project['media']) => {
  const d = n.data;
  if (n.type === 'brief' || n.type === 'note') return d.text || 'Empty';
  if (n.type === 'media') return d.srcs?.length ? `${d.srcs.length} file${d.srcs.length > 1 ? 's' : ''}: ${d.srcs.map((s: string) => s.split('/').pop()).join(', ')}` : media.length ? 'Pick files from the bin' : 'Upload or drop files';
  if (n.type === 'reference') return d.url || 'Paste a link';
  if (n.type === 'style') return d.title || 'Pick a style';
  if (n.type === 'tool') return meta?.tools[d.tool]?.label ?? 'Pick a tool';
  if (n.type === 'agent') return d.name ? `@${d.name}${d.prompt ? `: ${d.prompt}` : ''}` : 'Pick one of your agents';
  if (n.type === 'specialist') return `${d.name || 'Unnamed'}${d.prompt ? `: ${d.prompt}` : ''}`;
  if (n.type === 'export') return (d.format ?? 'mp4').toUpperCase();
  if (n.type === 'build') return 'Uses the plan wired into it';
  return d.prompt || 'Uses what flows in';
};
const isEmptySlot = (n: CNode) => n.data.slot && ((n.type === 'brief' && !String(n.data.text ?? '').trim()) || (n.type === 'media' && !n.data.srcs?.length) || (n.type === 'reference' && !n.data.url) || (n.type === 'style' && !n.data.title) || /\[[A-Z]+\]/.test(String(n.data.text ?? '')));

// The Canvas: draw a pipeline of agents and tools, run it, watch every step light up.
export function Canvas({project, previewUrl, run, toast, onClose}: {project: Project; previewUrl: string; run: Run; toast: (t: string, k?: 'error' | 'info') => void; onClose: () => void}) {
  const [g, setG] = useState<Graph>(blank);
  const [boards, setBoards] = useState<{id: string; title: string; steps: number}[]>([]);
  const [templates, setTemplates] = useState<(Graph & {builtin?: boolean})[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [styles, setStyles] = useState<LibraryItem[]>([]);
  const [sel, setSel] = useState<{kind: 'node' | 'edge'; id: string} | null>(null);
  const [view, setView] = useState({x: 40, y: 40, k: 1});
  const [wire, setWire] = useState<{from: string; x: number; y: number} | null>(null);
  const [states, setStates] = useState<Record<string, NodeState>>({});
  const [running, setRunning] = useState(false);
  const [menu, setMenu] = useState<MenuState>(null);
  const [goal, setGoal] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [saved, setSaved] = useState(true);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [agentDraft, setAgentDraft] = useState<AgentDraft | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const loaded = useRef(false);
  const hist = useRef<Graph[]>([]);

  // ---- load ----
  const loadBoards = () => call<typeof boards>('canvas:list').then(setBoards, () => {});
  const open = useCallback(async (id: string) => {
    const r = await run(call<Graph & {run: {states: Record<string, NodeState>; running: boolean}}>('canvas:get', id));
    if (!r) return;
    const {run: st, ...graph} = r;
    loaded.current = false;
    setG(graph);
    setStates(st?.states ?? {});
    setRunning(!!st?.running);
    setSel(null);
    hist.current = [];
    localStorage.setItem(`vs-canvas-last-${project.title}`, id);
    requestAnimationFrame(() => fit(graph));
  }, [run, project.title]);
  // saved @agents live in settings; any picker that changes them announces it
  useEffect(() => {
    const load = () => call<Settings>('settings:get').then(setSettings, () => {});
    load();
    window.addEventListener('vs-settings', load);
    return () => window.removeEventListener('vs-settings', load);
  }, []);
  const myAgents: CustomAgent[] = settings?.customAgents ?? [];
  useEffect(() => {
    call<Meta>('canvas:meta').then(setMeta, () => {});
    call<(Graph & {builtin?: boolean})[]>('canvas:templates').then(setTemplates, () => {});
    call<LibraryItem[]>('library:get').then((l) => setStyles(l.filter((i) => i.prompt && i.kind === 'prompt')), () => {});
    call<typeof boards>('canvas:list').then((l) => {
      setBoards(l);
      const last = localStorage.getItem(`vs-canvas-last-${project.title}`);
      const pick = l.find((b) => b.id === last) ?? l[0];
      if (pick) open(pick.id);
    }, () => {});
  }, []);
  // live run states
  useEffect(() => on('canvas', (e: {canvas: string; node?: string; state?: NodeState; done?: boolean}) => {
    if (e.canvas !== g.id) return;
    if (e.done) return setRunning(false);
    if (e.node && e.state) setStates((s) => ({...s, [e.node!]: e.state!}));
  }), [g.id]);

  // ---- autosave ----
  useEffect(() => {
    if (!loaded.current) return void (loaded.current = true);
    setSaved(false);
    const t = setTimeout(() => call('canvas:save', g).then(() => (setSaved(true), loadBoards()), (e) => toast(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))), 600);
    return () => clearTimeout(t);
  }, [g]);

  // ---- edits (with undo) ----
  const change = (fn: (g: Graph) => Graph) => setG((cur) => {
    hist.current = [...hist.current.slice(-60), cur];
    return fn(cur);
  });
  const patchNode = (id: string, data: Record<string, any>) => change((c) => ({...c, nodes: c.nodes.map((n) => (n.id === id ? {...n, data: {...n.data, ...data}} : n))}));
  const addNode = (type: NodeType, at?: {x: number; y: number}, data: Record<string, any> = {}) => {
    const r = board.current?.getBoundingClientRect();
    const p = at ?? {x: ((r ? r.width / 2 : 400) - view.x) / view.k - W / 2, y: ((r ? r.height / 2 : 300) - view.y) / view.k - 40};
    const n: CNode = {id: uid('n'), type, x: Math.round(p.x / 20) * 20, y: Math.round(p.y / 20) * 20, data: {label: KIND[type].label, ...(type === 'tool' && {tool: 'add_captions', options: {}}), ...(type === 'export' && {format: 'mp4'}), ...data}};
    change((c) => ({...c, nodes: [...c.nodes, n]}));
    setSel({kind: 'node', id: n.id});
    return n;
  };
  const connect = (from: string, to: string) => {
    if (from === to) return;
    const a = g.nodes.find((n) => n.id === from);
    const b = g.nodes.find((n) => n.id === to);
    if (!a || !b || !hasOut(a.type) || !hasIn(b.type)) return toast(`${b ? KIND[b.type].label : 'That step'} takes no input`, 'info');
    if (g.edges.some((e) => e.from === from && e.to === to)) return;
    // no loops: `to` must not already reach `from`
    const reach = new Set([to]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of g.edges) if (reach.has(e.from) && !reach.has(e.to)) (reach.add(e.to), (grew = true));
    }
    if (reach.has(from)) return toast('That wire would make a loop; pipelines flow one way', 'info');
    change((c) => ({...c, edges: [...c.edges, {id: uid('e'), from, to}]}));
  };
  const remove = (s = sel) => {
    if (!s) return;
    if (s.kind === 'edge') change((c) => ({...c, edges: c.edges.filter((e) => e.id !== s.id)}));
    else change((c) => ({...c, nodes: c.nodes.filter((n) => n.id !== s.id), edges: c.edges.filter((e) => e.from !== s.id && e.to !== s.id)}));
    setSel(null);
  };
  const duplicate = (id: string) => {
    const n = g.nodes.find((x) => x.id === id);
    if (n) addNode(n.type, {x: n.x + 40, y: n.y + 40}, {...n.data});
  };
  const undo = () => {
    const prev = hist.current.pop();
    if (prev) setG(prev);
  };

  // ---- view ----
  const toWorld = (cx: number, cy: number) => {
    const r = board.current!.getBoundingClientRect();
    return {x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k};
  };
  const fit = (graph = g) => {
    const r = board.current?.getBoundingClientRect();
    if (!r || !graph.nodes.length) return setView({x: 40, y: 40, k: 1});
    const xs = graph.nodes.map((n) => n.x), ys = graph.nodes.map((n) => n.y);
    const minX = Math.min(...xs) - 40, minY = Math.min(...ys) - 40, maxX = Math.max(...xs) + W + 40, maxY = Math.max(...ys) + 160;
    const k = Math.min(1.2, Math.max(0.3, Math.min(r.width / (maxX - minX), r.height / (maxY - minY))));
    setView({k, x: (r.width - (maxX - minX) * k) / 2 - minX * k, y: (r.height - (maxY - minY) * k) / 2 - minY * k});
  };
  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      const r = board.current!.getBoundingClientRect();
      const k = Math.min(2, Math.max(0.25, view.k * (e.deltaY > 0 ? 0.92 : 1.08)));
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      setView({k, x: mx - ((mx - view.x) / view.k) * k, y: my - ((my - view.y) / view.k) * k});
    } else setView((v) => ({...v, x: v.x - e.deltaX, y: v.y - e.deltaY}));
  };
  const panStart = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest('.cv-node, .cv-edge-hit')) return;
    setSel(null);
    const x0 = e.clientX, y0 = e.clientY, v0 = view;
    const move = (ev: PointerEvent) => setView({...v0, x: v0.x + ev.clientX - x0, y: v0.y + ev.clientY - y0});
    const up = () => (window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up));
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const dragNode = (e: React.PointerEvent, n: CNode) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.cv-port, button, input, textarea')) return;
    e.stopPropagation();
    setSel({kind: 'node', id: n.id});
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const start = g;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / view.k, dy = (ev.clientY - y0) / view.k;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      setG((c) => ({...c, nodes: c.nodes.map((m) => (m.id === n.id ? {...m, x: Math.round((n.x + dx) / 20) * 20, y: Math.round((n.y + dy) / 20) * 20} : m))}));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved) hist.current = [...hist.current.slice(-60), start];
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const wireStart = (e: React.PointerEvent, n: CNode) => {
    e.stopPropagation();
    const p = toWorld(e.clientX, e.clientY);
    setWire({from: n.id, ...p});
    const move = (ev: PointerEvent) => setWire({from: n.id, ...toWorld(ev.clientX, ev.clientY)});
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setWire(null);
      const target = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest('.cv-node') as HTMLElement | null;
      if (target?.dataset.id) connect(n.id, target.dataset.id);
      else {
        // dropped on empty board: pick what comes next, already wired
        const w = toWorld(ev.clientX, ev.clientY);
        setMenu({x: ev.clientX, y: ev.clientY, items: addItems({x: w.x, y: w.y - 40}, n.id)});
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const addItems = (at: {x: number; y: number}, after?: string): MenuItem[] => GROUPS.map((grp) => ({...grp, types: grp.types.filter((t) => !after || hasIn(t))})).filter((grp) => grp.types.length).flatMap((grp, i) => [
    ...(i ? ['-' as MenuItem] : []),
    ...grp.types.flatMap((t): MenuItem[] => (t === 'tool' && meta
      ? [{label: 'Tool', sub: Object.entries(meta.tools).map(([k, v]) => ({label: v.label, onClick: () => wireNew('tool', at, after, {tool: k, label: v.label, options: {}})}))}]
      : t === 'agent'
        ? [{label: 'My agent', sub: [...myAgents.map((a): MenuItem => ({label: `@${a.name}`, onClick: () => wireNew('agent', at, after, {name: a.name, label: `@${a.name}`})})), ...(myAgents.length ? ['-' as MenuItem] : []), {label: 'New agent…', onClick: () => newAgent({at, after})}]}]
        : [{label: KIND[t].label, onClick: () => wireNew(t, at, after)}])),
  ]);
  // a new step dropped at the end of a wire: added and connected in one undo step
  const wireNew = (t: NodeType, at: {x: number; y: number}, after?: string, data?: Record<string, any>) => {
    const n = addNode(t, at, data);
    if (after) setG((c) => ({...c, edges: [...c.edges, {id: uid('e'), from: after, to: n.id}]}));
  };

  // ---- keys ----
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape') return sel ? setSel(null) : onClose();
      if ((e.key === 'Backspace' || e.key === 'Delete') && sel) return (e.preventDefault(), e.stopPropagation(), remove());
      if (mod && e.key.toLowerCase() === 'z') return (e.preventDefault(), e.stopPropagation(), undo());
      if (mod && e.key.toLowerCase() === 'd' && sel?.kind === 'node') return (e.preventDefault(), e.stopPropagation(), duplicate(sel.id));
      if (mod && e.key === 'Enter') return (e.preventDefault(), runIt());
      if (e.key.toLowerCase() === 'f' && !mod) fit();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  });

  // ---- media: import into the bin from inside the canvas ----
  const upload = async (paths?: string[]): Promise<string[]> => {
    const r = await run(paths?.length ? call<{media: string[]}>('media:import', paths, {place: false}) : call<{media: string[]}>('media:pick', {place: false}));
    if (r?.media?.length) toast(`Added ${r.media.length} file${r.media.length > 1 ? 's' : ''} to the project`, 'info');
    return r?.media ?? [];
  };

  // ---- run ----
  const runIt = async (from?: string) => {
    if (!g.nodes.some((n) => n.type !== 'note')) return toast('Add some steps first', 'info');
    const empty = g.nodes.filter(isEmptySlot);
    if (empty.length && !from) {
      setSel({kind: 'node', id: empty[0].id});
      return toast(`Fill in "${empty[0].data.label ?? KIND[empty[0].type].label}" first`, 'info');
    }
    setRunning(true);
    if (!from) setStates({});
    const r = await run(call('canvas:run', {graph: g, from}));
    setRunning(false);
    if (r !== undefined) toast(`"${g.title}" finished. Every step is in History.`, 'info');
  };
  const stop = () => call('agent:stop');

  // ---- boards & templates ----
  const newBoard = (from?: Graph) => {
    const fresh = from ? {...structuredClone(from), id: uid('cv'), title: from.title} : blank();
    delete (fresh as any).builtin;
    loaded.current = true;
    setG(fresh);
    setStates({});
    setSel(null);
    hist.current = [];
    requestAnimationFrame(() => fit(fresh));
    const slot = fresh.nodes.find(isEmptySlot);
    if (slot) setTimeout(() => setSel({kind: 'node', id: slot.id}), 50);
  };
  const deleteBoard = async () => {
    if (!confirm(`Delete "${g.title}"? This cannot be undone.`)) return;
    await run(call('canvas:delete', g.id));
    const l = await call<typeof boards>('canvas:list');
    setBoards(l);
    if (l[0]) open(l[0].id);
    else newBoard();
  };
  const saveTemplate = async () => {
    const t = await run(call<Graph>('canvas:save-template', {...g, id: `tpl-${g.id}`}));
    if (t) (toast(`Saved "${g.title}" as a template`, 'info'), call<typeof templates>('canvas:templates').then(setTemplates));
  };
  const draft = async () => {
    if (!goal.trim()) return;
    setDrafting(true);
    const d = await run(call<Graph>('canvas:draft', {goal}));
    setDrafting(false);
    if (d) (newBoard(d), setGoal(''), toast('Draft ready. Check each step, fill the inputs, then Run.', 'info'));
  };

  // ---- custom agents, made and edited without leaving the canvas ----
  const newAgent = (place?: {node?: string; at?: {x: number; y: number}; after?: string}) => setAgentDraft({title: 'New agent', name: '', instructions: '', note: 'An agent of your own, saved for every project and reachable as @name. In a pipeline it gets everything wired into it, then edits the timeline like the Editor (and can ask Builders for motion graphics), following your instructions.', ...place});
  const editAgent = (name: string, node?: string) => {
    const a = myAgents.find((x) => x.name === name);
    if (a) setAgentDraft({title: `Edit @${a.name}`, name: a.name, instructions: a.instructions, model: a.model, capabilities: a.capabilities, was: a.name, node, note: 'Changes apply everywhere this agent is used: every pipeline and the @ box.'});
  };
  const keepSpecialist = (n: CNode) => {
    const name = String(n.data.name || n.data.label || 'helper').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 24).padEnd(2, 'x');
    setAgentDraft({title: `Keep ${n.data.name || 'this specialist'}`, name, capabilities: n.data.capabilities ?? ['vision', 'timeline'], instructions: [n.data.expertise, n.data.prompt && `Usual job: ${n.data.prompt}`].filter(Boolean).join('\n\n'), node: n.id, note: 'Saved, this specialist becomes your own @agent: reuse it in any pipeline or call it from the @ box. This step switches to it.'});
  };
  const deleteAgent = async (name: string) => {
    const used = g.nodes.filter((n) => n.type === 'agent' && n.data.name === name).length;
    if (!confirm(`Delete @${name}?${used ? ` ${used} step${used > 1 ? 's' : ''} in this pipeline use${used > 1 ? '' : 's'} it.` : ''} This cannot be undone.`)) return;
    await run(call('agents:delete', name));
    window.dispatchEvent(new Event('vs-settings'));
  };
  const agentSaved = async (name?: string) => {
    const d = agentDraft;
    setAgentDraft(null);
    if (!d || !name) return;
    // renamed: drop the old one and point this pipeline's steps at the new name
    if (d.was && d.was !== name) await call('agents:delete', d.was).catch(() => {});
    window.dispatchEvent(new Event('vs-settings'));
    const renamed = d.was && d.was !== name;
    if (d.node) change((c) => ({...c, nodes: c.nodes.map((n) => (n.id === d.node ? {id: n.id, type: 'agent', x: n.x, y: n.y, data: {label: `@${name}`, name, prompt: n.data.prompt ?? ''}} : renamed && n.type === 'agent' && n.data.name === d.was ? {...n, data: {...n.data, name, label: n.data.label === `@${d.was}` ? `@${name}` : n.data.label}} : n))}));
    else if (renamed) change((c) => ({...c, nodes: c.nodes.map((n) => (n.type === 'agent' && n.data.name === d.was ? {...n, data: {...n.data, name, label: n.data.label === `@${d.was}` ? `@${name}` : n.data.label}} : n))}));
    else if (!d.was) wireNew('agent', d.at ?? centre(), d.after, {name, label: `@${name}`});
    toast(d.was ? `Saved @${name}` : `Created @${name}`, 'info');
  };
  const centre = () => {
    const r = board.current?.getBoundingClientRect();
    return {x: ((r ? r.width / 2 : 400) - view.x) / view.k - W / 2, y: ((r ? r.height / 2 : 300) - view.y) / view.k - 40};
  };
  const exportAgents = async (names?: string[]) => {
    const r = await run(call<{file: string; count: number} | null>('agents:export', names));
    if (r) toast(`Exported ${r.count} agent${r.count > 1 ? 's' : ''} to ${r.file.split('/').pop()}`, 'info');
  };
  const importAgents = async () => {
    const r = await run(call<{added: string[]; skipped: string[]} | null>('agents:import'));
    if (!r) return;
    window.dispatchEvent(new Event('vs-settings'));
    toast(`${r.added.length ? `Imported ${r.added.map((n) => `@${n}`).join(', ')}` : 'Nothing imported'}${r.skipped.length ? `. Skipped ${r.skipped.join('; ')}` : ''}`, r.added.length ? 'info' : 'error');
  };
  const agentMenu = (e: React.MouseEvent, name: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({x: e.clientX, y: e.clientY, items: [
      {label: 'Add to pipeline', onClick: () => addNode('agent', undefined, {name, label: `@${name}`})},
      {label: `Edit @${name}…`, onClick: () => editAgent(name)},
      {label: 'Export…', onClick: () => exportAgents([name])},
      '-',
      {label: 'Delete agent', danger: true, onClick: () => deleteAgent(name)},
    ]});
  };

  // ---- menus ----
  const nodeMenu = (e: React.MouseEvent, n: CNode) => {
    e.preventDefault();
    e.stopPropagation();
    setSel({kind: 'node', id: n.id});
    setMenu({x: e.clientX, y: e.clientY, items: [
      {label: 'Run from here', disabled: running || n.type === 'note', onClick: () => runIt(n.id)},
      '-',
      {label: 'Duplicate', hint: '⌘D', onClick: () => duplicate(n.id)},
      ...(n.type === 'agent' && myAgents.some((a) => a.name === n.data.name) ? [{label: `Edit @${n.data.name}…`, onClick: () => editAgent(n.data.name, n.id)} as MenuItem] : []),
      ...(n.type === 'specialist' ? [{label: 'Save as my agent…', onClick: () => keepSpecialist(n)} as MenuItem] : []),
      ...(['brief', 'media', 'reference', 'style'].includes(n.type) ? [{label: n.data.slot ? 'Stop asking each time' : 'Ask for this each time (template input)', onClick: () => patchNode(n.id, {slot: !n.data.slot})} as MenuItem] : []),
      {label: 'Disconnect all wires', disabled: !g.edges.some((x) => x.from === n.id || x.to === n.id), onClick: () => change((c) => ({...c, edges: c.edges.filter((x) => x.from !== n.id && x.to !== n.id)}))},
      '-',
      {label: 'Delete', hint: '⌫', danger: true, onClick: () => remove({kind: 'node', id: n.id})},
    ]});
  };
  const boardMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const w = toWorld(e.clientX, e.clientY);
    setMenu({x: e.clientX, y: e.clientY, items: [...addItems(w), '-', {label: 'Fit to screen', hint: 'F', onClick: () => fit()}]});
  };

  // ---- render helpers ----
  const pos = useMemo(() => Object.fromEntries(g.nodes.map((n) => [n.id, n])), [g.nodes]);
  const outPt = (n: CNode) => ({x: n.x + W, y: n.y + 34});
  const inPt = (n: CNode) => ({x: n.x, y: n.y + 34});
  const curve = (a: {x: number; y: number}, b: {x: number; y: number}) => {
    const dx = Math.max(60, Math.abs(b.x - a.x) * 0.5);
    return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
  };
  const selected = sel?.kind === 'node' ? g.nodes.find((n) => n.id === sel.id) : undefined;
  const counts = Object.values(states).reduce((m, s) => ((m[s.status] = (m[s.status] ?? 0) + 1), m), {} as Record<string, number>);
  const total = g.nodes.filter((n) => n.type !== 'note').length;
  const doneN = (counts.done ?? 0) + (counts.cached ?? 0);

  return (
    <div className="cv">
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
      {agentDraft && settings && (
        <AgentForm
          key={agentDraft.title + agentDraft.name}
          initial={agentDraft.name}
          instructionsInit={agentDraft.instructions}
          capsInit={agentDraft.capabilities}
          title={agentDraft.title}
          note={agentDraft.note}
          models={settings.available}
          defaultModel={agentDraft.model ?? settings.models.editor}
          run={run}
          onClose={agentSaved}
        />
      )}
      <header className="cv-bar">
        <button className="icon" title="Back to the editor (Esc)" onClick={onClose}><Icon name="chevronLeft" size={16} /></button>
        <select className="cv-boards" value={g.id} onChange={(e) => (e.target.value === '__new' ? newBoard() : open(e.target.value))} title="Your pipelines in this project">
          {!boards.some((b) => b.id === g.id) && <option value={g.id}>{g.title} (new)</option>}
          {boards.map((b) => <option key={b.id} value={b.id}>{b.title} · {b.steps} steps</option>)}
          <option value="__new">+ New blank pipeline</option>
        </select>
        <input className="cv-title" value={g.title} spellCheck={false} onChange={(e) => change((c) => ({...c, title: e.target.value}))} />
        <span className="cv-saved muted small">{saved ? 'Saved' : 'Saving…'}</span>
        <span className="spacer" />
        <label className="cv-draft" title="Describe a video; an agent lays out the pipeline for you to check">
          <Icon name="sparkles" size={14} />
          <input placeholder={drafting ? 'Drafting…' : 'Describe a video and get a pipeline'} value={goal} disabled={drafting} onChange={(e) => setGoal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && draft()} />
          {drafting ? <i className="spin" /> : goal.trim() && <button className="ghost small" onClick={draft}>Draft</button>}
        </label>
        <button className="icon" title="Save as a template (reuse in any project)" onClick={saveTemplate}><Icon name="copy" size={15} /></button>
        <button className="icon" title="Delete this pipeline" onClick={deleteBoard}><Icon name="trash" size={15} /></button>
        {running
          ? <button className="ghost danger" onClick={stop}><Icon name="stop" size={13} /> Stop</button>
          : <button className="primary" onClick={() => runIt()} title="Run the whole pipeline (⌘↵)"><Icon name="play" size={13} /> Run</button>}
      </header>

      <div className="cv-body">
        <aside className="cv-palette">
          {GROUPS.map((grp) => (
            <section key={grp.title}>
              <h4>{grp.title}</h4>
              {grp.types.flatMap((t) => (t === 'tool' && meta
                ? Object.entries(meta.tools).map(([k, v]) => (
                  <button key={k} className="cv-pal" draggable onDragStart={(e) => e.dataTransfer.setData('vs-node', JSON.stringify({type: 'tool', data: {tool: k, label: v.label, options: {}}}))} onClick={() => addNode('tool', undefined, {tool: k, label: v.label, options: {}})}>
                    <span className="cv-pal-ico" style={{['--c' as any]: KIND.tool.color}}><Icon name={TOOL_ICON[k] ?? 'sliders'} size={13} /></span><span>{v.label}</span>
                  </button>
                ))
                : t === 'agent' ? [] : [(
                  <button key={t} className="cv-pal" title={KIND[t].blurb} draggable onDragStart={(e) => e.dataTransfer.setData('vs-node', JSON.stringify({type: t}))} onClick={() => addNode(t)}>
                    <span className="cv-pal-ico" style={{['--c' as any]: KIND[t].color}}><Icon name={KIND[t].icon} size={13} /></span><span>{KIND[t].label}</span>
                  </button>
                )]))}
            </section>
          ))}
          <section>
            <h4 className="cv-pal-h">My agents<span className="cv-pal-acts">
              <button className="icon" title="Import agents from a file" onClick={importAgents}><Icon name="upload" size={12} /></button>
              {myAgents.length > 0 && <button className="icon" title="Export all your agents to a file" onClick={() => exportAgents()}><Icon name="download" size={12} /></button>}
              <button className="icon" title="Create an agent of your own" onClick={() => newAgent()}><Icon name="plus" size={13} /></button>
            </span></h4>
            {myAgents.map((a) => (
              <button key={a.name} className="cv-pal" title={`${a.instructions}\n\nClick to add · right-click to edit`} draggable onDragStart={(e) => e.dataTransfer.setData('vs-node', JSON.stringify({type: 'agent', data: {name: a.name, label: `@${a.name}`}}))} onClick={() => addNode('agent', undefined, {name: a.name, label: `@${a.name}`})} onContextMenu={(e) => agentMenu(e, a.name)}>
                <span className="cv-pal-ico" style={{['--c' as any]: KIND.agent.color}}><Icon name={KIND.agent.icon} size={13} /></span><span className="ellipsis">@{a.name}</span>
              </button>
            ))}
            <button className="cv-pal cv-pal-new" onClick={() => newAgent()}>
              <span className="cv-pal-ico" style={{['--c' as any]: KIND.agent.color}}><Icon name="plus" size={13} /></span><span>New agent</span>
            </button>
          </section>
          <section>
            <h4>Templates</h4>
            {templates.map((t) => (
              <button key={t.id} className="cv-tpl" title={t.description} onClick={() => newBoard(t)}>
                <b>{t.title}</b>
                <span>{t.nodes.filter((n) => n.type !== 'note').length} steps{t.builtin ? '' : ' · yours'}</span>
              </button>
            ))}
          </section>
        </aside>

        <div
          className={`cv-board ${wire ? 'wiring' : ''}`}
          ref={board}
          onPointerDown={panStart}
          onWheel={onWheel}
          onContextMenu={boardMenu}
          onDragOver={(e) => (e.dataTransfer.types.includes('vs-node') || e.dataTransfer.types.includes('Files')) && (e.preventDefault(), e.stopPropagation())}
          onDrop={async (e) => {
            // files from Finder: imported and placed as a Media step where they were dropped
            if (e.dataTransfer.files.length) {
              e.preventDefault();
              e.stopPropagation();
              const w = toWorld(e.clientX, e.clientY);
              const srcs = await upload([...e.dataTransfer.files].map((f) => window.studio.pathForFile(f)).filter(Boolean));
              if (srcs.length) addNode('media', {x: w.x - W / 2, y: w.y - 30}, {srcs});
              return;
            }
            const raw = e.dataTransfer.getData('vs-node');
            if (!raw) return;
            const {type, data} = JSON.parse(raw);
            const w = toWorld(e.clientX, e.clientY);
            addNode(type, {x: w.x - W / 2, y: w.y - 30}, data);
          }}
          style={{backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${20 * view.k}px ${20 * view.k}px`}}
        >
          <div className="cv-world" style={{transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`}}>
            <svg className="cv-wires" width="1" height="1">
              {g.edges.map((e) => {
                const a = pos[e.from], b = pos[e.to];
                if (!a || !b) return null;
                const d = curve(outPt(a), inPt(b));
                const st = states[e.from]?.status;
                const live = states[e.to]?.status === 'running' && (st === 'done' || st === 'cached');
                return (
                  <g key={e.id}>
                    <path className="cv-edge-hit" d={d} onPointerDown={(ev) => (ev.stopPropagation(), setSel({kind: 'edge', id: e.id}))} onContextMenu={(ev) => (ev.preventDefault(), ev.stopPropagation(), setMenu({x: ev.clientX, y: ev.clientY, items: [{label: 'Delete wire', danger: true, onClick: () => remove({kind: 'edge', id: e.id})}]}))} />
                    <path className={`cv-edge ${sel?.id === e.id ? 'sel' : ''} ${live ? 'live' : ''} ${st === 'done' || st === 'cached' ? 'done' : ''}`} d={d} />
                  </g>
                );
              })}
              {wire && pos[wire.from] && <path className="cv-edge drawing" d={curve(outPt(pos[wire.from]), wire)} />}
            </svg>
            {g.nodes.map((n) => {
              const k = KIND[n.type];
              const st = states[n.id];
              const icon = n.type === 'tool' ? TOOL_ICON[n.data.tool] ?? k.icon : k.icon;
              return (
                <div
                  key={n.id}
                  data-id={n.id}
                  className={`cv-node k-${k.kind} ${sel?.id === n.id ? 'sel' : ''} ${st ? `s-${st.status}` : ''} ${isEmptySlot(n) ? 'needs' : ''}`}
                  style={{left: n.x, top: n.y, width: W, minHeight: nodeH(n), ['--c' as any]: k.color}}
                  onPointerDown={(e) => dragNode(e, n)}
                  onContextMenu={(e) => nodeMenu(e, n)}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {hasIn(n.type) && <span className="cv-port in" />}
                  {hasOut(n.type) && <span className="cv-port out" title="Drag to connect" onPointerDown={(e) => wireStart(e, n)} />}
                  <div className="cv-node-head">
                    <span className="cv-node-ico"><Icon name={icon} size={13} /></span>
                    <b className="ellipsis">{n.data.label || k.label}</b>
                    {n.data.slot && <span className="cv-slot" title="Filled in each time you run it">input</span>}
                    <span className="cv-state">{st?.status === 'running' ? <i className="spin" /> : st?.status === 'done' || st?.status === 'cached' ? <Icon name="check" size={12} /> : st?.status === 'error' ? <Icon name="x" size={12} /> : null}</span>
                  </div>
                  <div className="cv-node-body">{bodyOf(n, meta, project.media)}</div>
                  {st && st.status !== 'queued' && (
                    <div className="cv-node-foot">{st.status === 'error' ? st.error : st.status === 'skipped' ? st.note ?? 'Skipped' : st.status === 'running' ? 'Working…' : st.status === 'cached' ? 'From the last run' : st.status === 'stopped' ? 'Stopped' : st.summary}</div>
                  )}
                </div>
              );
            })}
          </div>
          {!g.nodes.length && (
            <div className="cv-empty">
              <Icon name="layers" size={26} />
              <b>Draw a pipeline</b>
              <span>Drag steps from the left, start from a template, or describe a video in the box above and an agent lays it out. Drag from a step's right edge to wire it to the next. Drop footage here to add it.</span>
              <div className="cv-empty-tpls">{templates.slice(0, 4).map((t) => <button key={t.id} className="ghost small" onClick={() => newBoard(t)}>{t.title}</button>)}</div>
            </div>
          )}
          <div className="cv-hud">
            {(running || doneN > 0 || counts.error) && <span className="cv-progress">{running ? <i className="spin" /> : null}{doneN}/{total} done{counts.error ? ` · ${counts.error} failed` : ''}</span>}
            <button className="icon" title="Zoom out" onClick={() => setView((v) => ({...v, k: Math.max(0.25, v.k / 1.2)}))}>−</button>
            <span className="cv-zoom">{Math.round(view.k * 100)}%</span>
            <button className="icon" title="Zoom in" onClick={() => setView((v) => ({...v, k: Math.min(2, v.k * 1.2)}))}>+</button>
            <button className="icon" title="Fit (F)" onClick={() => fit()}><Icon name="maximize" size={13} /></button>
          </div>
        </div>

        <aside className="cv-inspect">
          {selected ? <Inspector agents={myAgents} onNewAgent={() => newAgent({node: selected.id})} onEditAgent={(name) => editAgent(name, selected.id)} onKeep={() => keepSpecialist(selected)} upload={upload} n={selected} meta={meta} media={project.media} styles={styles} previewUrl={previewUrl} state={states[selected.id]} onChange={(d) => patchNode(selected.id, d)} onRunFrom={() => runIt(selected.id)} running={running} onDelete={() => remove({kind: 'node', id: selected.id})} />
            : (
              <div className="cv-help">
                <h4>{g.title}</h4>
                <textarea rows={3} placeholder="What this pipeline is for (shown on its template)" value={g.description ?? ''} onChange={(e) => change((c) => ({...c, description: e.target.value}))} />
                <h4>How it works</h4>
                <ul>
                  <li>Each step gets everything the steps wired into it produced: their notes, styles, media and plans.</li>
                  <li>Steps run left to right, one at a time, in the Queue. Agents show up in the Agents panel as usual.</li>
                  <li><b>Ask me</b> pauses the run until you approve or type changes.</li>
                  <li>Right-click a step to <b>run from there</b> after changing it; earlier steps are reused.</li>
                  <li>Mark inputs <b>input</b> (right-click) so a template asks for them each time.</li>
                </ul>
                <h4>Keys</h4>
                <ul className="cv-keys"><li><kbd>⌘↵</kbd> run</li><li><kbd>⌫</kbd> delete</li><li><kbd>⌘D</kbd> duplicate</li><li><kbd>⌘Z</kbd> undo</li><li><kbd>F</kbd> fit</li><li><kbd>⌘</kbd>+scroll zoom</li></ul>
              </div>
            )}
        </aside>
      </div>
    </div>
  );
}

// Settings for the selected step.
function Inspector({agents, onNewAgent, onEditAgent, onKeep, n, meta, media, styles, previewUrl, state, onChange, onRunFrom, running, onDelete, upload}: {n: CNode; meta: Meta | null; media: Project['media']; styles: LibraryItem[]; previewUrl: string; state?: NodeState; onChange: (d: Record<string, any>) => void; onRunFrom: () => void; running: boolean; onDelete: () => void; upload: (paths?: string[]) => Promise<string[]>; agents: CustomAgent[]; onNewAgent: () => void; onEditAgent: (name: string) => void; onKeep: () => void}) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  // new files go into the project's bin and are picked for this step straight away
  const add = async (paths?: string[]) => {
    setBusy(true);
    const srcs = await upload(paths);
    setBusy(false);
    if (srcs.length) onChange({srcs: [...new Set([...(n.data.srcs ?? []), ...srcs])]});
  };
  const k = KIND[n.type];
  const d = n.data;
  const opt = (o: Record<string, any>) => onChange({options: {...d.options, ...o}});
  const ta = (field: string, placeholder: string, rows = 6) => <textarea rows={rows} placeholder={placeholder} value={d[field] ?? ''} onChange={(e) => onChange({[field]: e.target.value})} />;
  return (
    <div className="cv-insp" key={n.id}>
      <div className="cv-insp-head" style={{['--c' as any]: k.color}}>
        <span className="cv-node-ico"><Icon name={k.icon} size={14} /></span>
        <div className="grow">
          <input className="cv-insp-name" value={d.label ?? ''} placeholder={k.label} onChange={(e) => onChange({label: e.target.value})} />
          <span className="muted small">{k.label} · {k.blurb}</span>
        </div>
      </div>
      {state && state.status !== 'queued' && <div className={`cv-insp-state s-${state.status}`}>{state.status === 'error' ? state.error : state.status === 'done' ? `Done${state.summary ? `: ${state.summary}` : ''}` : state.status === 'running' ? 'Working…' : state.status}</div>}

      {n.type === 'brief' && <label className="cv-f"><span>Text</span>{ta('text', 'The goal, a script, notes… Use [NAME]-style blanks in templates.', 9)}</label>}
      {n.type === 'note' && <label className="cv-f"><span>Note</span>{ta('text', 'Anything worth remembering about this pipeline', 6)}</label>}
      {n.type === 'reference' && <label className="cv-f"><span>Link</span><input value={d.url ?? ''} placeholder="https://www.instagram.com/reel/…" onChange={(e) => onChange({url: e.target.value.trim()})} /></label>}
      {n.type === 'media' && (
        <div
          className={`cv-f cv-drop ${over ? 'over' : ''}`}
          onDragOver={(e) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), e.stopPropagation(), setOver(true))}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            e.stopPropagation();
            setOver(false);
            add([...e.dataTransfer.files].map((f) => window.studio.pathForFile(f)).filter(Boolean));
          }}
        >
          <span className="cv-f-row">Files ({d.srcs?.length ?? 0} picked)<span className="spacer" /><button className="ghost small" disabled={busy} onClick={() => add()}>{busy ? <><i className="spin" /> Importing…</> : <><Icon name="upload" size={12} /> Upload</>}</button></span>
          <div className="cv-media">
            {media.map((m) => {
              const on = (d.srcs ?? []).includes(m.src);
              return (
                <button key={m.src} className={on ? 'on' : ''} onClick={() => onChange({srcs: on ? d.srcs.filter((x: string) => x !== m.src) : [...(d.srcs ?? []), m.src]})} title={m.src}>
                  {m.type === 'audio' ? <span className="cv-media-a"><Icon name="music" size={12} /></span> : <img loading="lazy" src={`${previewUrl}.cache/thumbs/${m.src.split('/').pop()}.jpg`} alt="" />}
                  <span className="ellipsis">{m.src.split('/').pop()}</span>
                  {on && <Icon name="check" size={12} />}
                </button>
              );
            })}
            {!media.length && <button className="cv-media-empty" disabled={busy} onClick={() => add()}><Icon name="upload" size={16} /><b>Upload footage, images or audio</b><span>or drop files here</span></button>}
          </div>
        </div>
      )}
      {n.type === 'style' && (
        <label className="cv-f"><span>Style</span>
          <select value={d.title ?? ''} onChange={(e) => onChange({title: e.target.value})}>
            <option value="">Pick a style…</option>
            {styles.filter((s) => s.source === 'reference').length > 0 && <optgroup label="My styles">{styles.filter((s) => s.source === 'reference').map((s) => <option key={s.id}>{s.title}</option>)}</optgroup>}
            <optgroup label="Presets">{styles.filter((s) => s.source !== 'reference').slice(0, 200).map((s) => <option key={s.id}>{s.title}</option>)}</optgroup>
          </select>
        </label>
      )}
      {n.type === 'agent' && (() => {
        const mine = agents.find((a) => a.name === d.name);
        return (
          <div className="cv-f"><span>Agent</span>
            <div className="cv-f-row">
              <select className="grow" value={d.name ?? ''} onChange={(e) => onChange({name: e.target.value, ...((!d.label || d.label === KIND.agent.label || d.label === `@${d.name}`) && e.target.value && {label: `@${e.target.value}`})})}>
                <option value="">Pick one of your agents…</option>
                {agents.map((a) => <option key={a.name} value={a.name}>@{a.name}</option>)}
                {d.name && !mine && <option value={d.name}>@{d.name} (missing)</option>}
              </select>
              {mine && <button className="ghost small" title={`Edit @${mine.name}`} onClick={() => onEditAgent(mine.name)}><Icon name="sliders" size={12} /> Edit</button>}
              <button className="ghost small" title="Create a new agent for this step" onClick={onNewAgent}><Icon name="plus" size={12} /> New</button>
            </div>
            {mine ? <p className="cv-agent-brief muted small">{mine.instructions}</p> : !agents.length && <em className="muted small">No agents of your own yet. Click New to make one here; it is saved for every project.</em>}
            {d.name && !mine && <em className="small" style={{color: 'var(--danger, #ff6b6b)'}}>@{d.name} no longer exists. Pick another or create it again.</em>}
          </div>
        );
      })()}
      {n.type === 'specialist' && (
        <>
          <label className="cv-f"><span>Name</span><input value={d.name ?? ''} placeholder="Hook Finder" onChange={(e) => onChange({name: e.target.value})} /></label>
          <label className="cv-f"><span>Expertise</span>{ta('expertise', 'Who it is and how it judges: background, standards, what great looks like', 4)}</label>
          <button className="ghost small" onClick={onKeep} title="Save this specialist as one of your @agents so any pipeline can reuse it"><Icon name="smile" size={12} /> Save as my agent</button>
          <div className="cv-f"><span>Can</span>
            <div className="cv-caps">{['research', 'vision', 'audio', 'timeline', 'motion', 'product', 'generate'].map((c) => {
              const on = (d.capabilities ?? ['vision', 'timeline']).includes(c);
              return <label key={c}><input type="checkbox" checked={on} onChange={() => onChange({capabilities: on ? (d.capabilities ?? ['vision', 'timeline']).filter((x: string) => x !== c) : [...(d.capabilities ?? ['vision', 'timeline']), c]})} /> {c}</label>;
            })}</div>
          </div>
        </>
      )}
      {['orchestrator', 'director', 'editor', 'agent', 'specialist', 'scout', 'soundtrack', 'approve'].includes(n.type) && (
        <label className="cv-f"><span>{n.type === 'approve' ? 'Question' : 'Instruction'}</span>{ta('prompt', n.type === 'approve' ? 'Check the cut. Continue, or type what to change.' : n.type === 'scout' ? 'What to focus on (optional)' : n.type === 'soundtrack' ? 'The feel you want and the seconds where the music must hit (optional)' : 'What this step should do. Everything wired into it is added as context.', n.type === 'approve' ? 3 : 7)}</label>
      )}
      {n.type === 'build' && <label className="cv-f"><span>Place scenes</span><select value={d.at ?? 'end'} onChange={(e) => onChange({at: e.target.value})}><option value="end">At the end of the timeline</option><option value="start">At the start</option></select></label>}
      {n.type === 'tool' && meta && (
        <>
          <label className="cv-f"><span>Tool</span><select value={d.tool} onChange={(e) => onChange({tool: e.target.value, label: meta.tools[e.target.value].label, options: {}})}>{Object.entries(meta.tools).map(([key, v]) => <option key={key} value={key}>{v.label}</option>)}</select></label>
          {d.tool === 'remove_silences' && <label className="cv-f"><span>How tight</span><select value={d.options?.threshold ?? 0.04} onChange={(e) => opt({threshold: Number(e.target.value)})}><option value={0.025}>Gentle</option><option value={0.04}>Normal</option><option value={0.08}>Tight</option></select></label>}
          {d.tool === 'split_into_chunks' && <label className="cv-f"><span>Chunk length (s)</span><input type="number" min={0.5} step={0.5} value={d.options?.seconds ?? 3} onChange={(e) => opt({seconds: Number(e.target.value)})} /></label>}
          {d.tool === 'smooth_cuts' && <label className="cv-f"><span>Style</span><select value={d.options?.style ?? 'energetic'} onChange={(e) => opt({style: e.target.value})}>{meta.cutStyles.map((s) => <option key={s}>{s}</option>)}</select></label>}
          {d.tool === 'add_captions' && <label className="cv-f"><span>Style</span><select value={d.options?.style ?? 'pop'} onChange={(e) => opt({style: e.target.value})}>{meta.captionStyles.map((s) => <option key={s}>{s}</option>)}</select></label>}
          {d.tool === 'compose_music' && <label className="cv-f"><span>Mood</span><select value={d.options?.mood ?? 'driving'} onChange={(e) => opt({mood: e.target.value})}>{meta.moods.map((s) => <option key={s}>{s}</option>)}</select></label>}
          {d.tool === 'set_look' && (
            <>
              <label className="cv-f"><span>Grade</span><select value={d.options?.grade ?? 'clean'} onChange={(e) => opt({grade: e.target.value})}>{meta.grades.map((s) => <option key={s}>{s}</option>)}</select></label>
              <label className="cv-f"><span>Grain {d.options?.grain ?? 0.3}</span><input type="range" min={0} max={1} step={0.05} value={d.options?.grain ?? 0.3} onChange={(e) => opt({grain: Number(e.target.value)})} /></label>
              <label className="cv-f"><span>Vignette {d.options?.vignette ?? 0.3}</span><input type="range" min={0} max={1} step={0.05} value={d.options?.vignette ?? 0.3} onChange={(e) => opt({vignette: Number(e.target.value)})} /></label>
            </>
          )}
          {d.tool === 'remove_fillers' && <label className="cv-f"><span>Also cut these words</span><input value={(d.options?.extra ?? []).join(', ')} placeholder="like, basically" onChange={(e) => opt({extra: e.target.value.split(',').map((w) => w.trim()).filter(Boolean)})} /></label>}
          {d.tool === 'level_voices' && <label className="cv-f"><span>Loudness</span><select value={d.options?.target ?? 0.6} onChange={(e) => opt({target: Number(e.target.value)})}><option value={0.45}>Soft</option><option value={0.6}>Normal</option><option value={0.75}>Loud</option></select></label>}
          {d.tool === 'beat_sync' && <label className="cv-f"><span>Snap cuts within</span><select value={d.options?.tolerance_frames ?? 6} onChange={(e) => opt({tolerance_frames: Number(e.target.value)})}><option value={3}>0.1s</option><option value={6}>0.2s</option><option value={12}>0.4s</option></select></label>}
          {d.tool === 'reframe' && <label className="cv-f"><span>Aspect</span><select value={d.options?.aspect ?? '9:16'} onChange={(e) => opt({aspect: e.target.value})}>{['9:16', '16:9', '1:1', '4:5'].map((a) => <option key={a}>{a}</option>)}</select></label>}
          <p className="muted small">{meta.tools[d.tool]?.target ? `Runs on every ${meta.tools[d.tool].target === 'video' ? 'video' : 'video and audio'} clip on unlocked tracks.` : 'Runs on the whole timeline.'}</p>
        </>
      )}
      {n.type === 'export' && <label className="cv-f"><span>Format</span><select value={d.format ?? 'mp4'} onChange={(e) => onChange({format: e.target.value})}>{['mp4', 'hevc', 'prores', 'webm', 'gif', 'mp3', 'wav'].map((f) => <option key={f} value={f}>{f.toUpperCase()}</option>)}</select></label>}
      {['brief', 'media', 'reference', 'style'].includes(n.type) && (
        <label className="cv-check"><input type="checkbox" checked={!!d.slot} onChange={(e) => onChange({slot: e.target.checked})} /> Template input: ask for this each time</label>
      )}
      <div className="cv-insp-foot">
        {n.type !== 'note' && <button className="ghost small" disabled={running} onClick={onRunFrom}><Icon name="play" size={12} /> Run from here</button>}
        <span className="spacer" />
        <button className="ghost small danger" onClick={onDelete}><Icon name="trash" size={12} /> Delete</button>
      </div>
    </div>
  );
}
