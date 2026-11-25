// Canvas: a pipeline drawn as a graph. Nodes are steps (inputs, agents, tools, a pause for you, outputs);
// a wire carries one step's output into the next. The runner walks the graph in order, each step getting
// everything its upstream steps produced, and reports every node's state as it goes.
import fs from 'node:fs';
import path from 'node:path';

// type -> what it is. kind groups the palette; ins/outs say whether it takes and gives a wire.
export const NODE_TYPES = {
  brief: {kind: 'input', label: 'Brief', ins: false, fields: ['text']},
  media: {kind: 'input', label: 'Media', ins: false, fields: ['srcs']},
  reference: {kind: 'input', label: 'Reference link', ins: false, fields: ['url']},
  style: {kind: 'input', label: 'Style', ins: false, fields: ['title']},
  orchestrator: {kind: 'agent', label: 'Orchestrator', fields: ['prompt']},
  director: {kind: 'agent', label: 'Director', fields: ['prompt']},
  build: {kind: 'agent', label: 'Build scenes', fields: ['at']},
  editor: {kind: 'agent', label: 'Editor', fields: ['prompt']},
  agent: {kind: 'agent', label: 'My agent', fields: ['name', 'prompt']},
  specialist: {kind: 'agent', label: 'Specialist', fields: ['name', 'expertise', 'prompt', 'capabilities']},
  scout: {kind: 'agent', label: 'Scout', fields: ['prompt']},
  soundtrack: {kind: 'agent', label: 'Soundtrack', fields: ['prompt']},
  tool: {kind: 'tool', label: 'Tool', fields: ['tool', 'options']},
  approve: {kind: 'control', label: 'Ask me', fields: ['prompt']},
  note: {kind: 'note', label: 'Note', ins: false, outs: false, fields: ['text']},
  export: {kind: 'output', label: 'Export', outs: false, fields: ['format']},
};

// Tools a canvas can run directly (no agent in between). target: which clips they act on.
export const CANVAS_TOOLS = {
  remove_silences: {label: 'Remove silences', target: 'footage'},
  split_audio: {label: 'Split audio', target: 'video'},
  split_into_chunks: {label: 'Split into chunks', target: 'footage'},
  smooth_cuts: {label: 'Smooth cuts'},
  add_captions: {label: 'Captions'},
  compose_music: {label: 'Music bed'},
  set_look: {label: 'Colour look'},
  remove_fillers: {label: 'Remove fillers', target: 'footage'},
  level_voices: {label: 'Level voices'},
  beat_sync: {label: 'Cut on the beat'},
  reframe: {label: 'Reframe'},
};

export const takesInput = (t) => NODE_TYPES[t]?.ins !== false;
export const givesOutput = (t) => NODE_TYPES[t]?.outs !== false;

const uid = (p) => `${p}${Math.random().toString(36).slice(2, 8)}`;

// Check a graph and return it cleaned: unknown types and broken or duplicate wires are errors, cycles too.
export function validate(g) {
  if (!g || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) throw new Error('A canvas needs nodes and edges');
  if (g.nodes.length > 200) throw new Error('A canvas holds at most 200 steps');
  const ids = new Set();
  for (const n of g.nodes) {
    if (!n?.id || ids.has(n.id)) throw new Error(`Step ${n?.id ?? '?'} has no id or a duplicate id`);
    if (!NODE_TYPES[n.type]) throw new Error(`Unknown step type "${n.type}"`);
    if (n.type === 'tool' && !CANVAS_TOOLS[n.data?.tool]) throw new Error(`Unknown tool "${n.data?.tool}"`);
    ids.add(n.id);
  }
  const type = Object.fromEntries(g.nodes.map((n) => [n.id, n.type]));
  const seen = new Set();
  for (const e of g.edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) throw new Error('A wire points at a missing step');
    if (e.from === e.to) throw new Error('A step cannot feed itself');
    if (!givesOutput(type[e.from])) throw new Error(`${NODE_TYPES[type[e.from]].label} has no output`);
    if (!takesInput(type[e.to])) throw new Error(`${NODE_TYPES[type[e.to]].label} takes no input`);
    const k = `${e.from}>${e.to}`;
    if (seen.has(k)) throw new Error('Two wires join the same steps');
    seen.add(k);
  }
  order(g); // throws on a loop
  return {id: g.id ?? uid('cv'), title: String(g.title ?? 'Untitled pipeline').slice(0, 80), description: g.description ? String(g.description).slice(0, 400) : undefined, nodes: g.nodes, edges: g.edges.map((e) => ({id: e.id ?? uid('e'), from: e.from, to: e.to}))};
}

// Topological order (Kahn), stable by canvas position so left-to-right reads as run order.
export function order(g) {
  const nodes = g.nodes.filter((n) => n.type !== 'note');
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of g.edges) if (indeg.has(e.to)) indeg.set(e.to, indeg.get(e.to) + 1);
  const pos = (id) => g.nodes.find((n) => n.id === id);
  const byPlace = (a, b) => (pos(a).x ?? 0) - (pos(b).x ?? 0) || (pos(a).y ?? 0) - (pos(b).y ?? 0);
  let ready = [...indeg].filter(([, d]) => d === 0).map(([id]) => id).sort(byPlace);
  const out = [];
  while (ready.length) {
    const id = ready.shift();
    out.push(id);
    for (const e of g.edges.filter((x) => x.from === id)) {
      indeg.set(e.to, indeg.get(e.to) - 1);
      if (indeg.get(e.to) === 0) (ready = [...ready, e.to].sort(byPlace));
    }
  }
  if (out.length !== nodes.length) throw new Error('The wires make a loop; a pipeline has to flow one way');
  return out;
}

// Everything downstream of a step, the step included (for "run from here").
export function downstream(g, id) {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of g.edges) if (out.has(e.from) && !out.has(e.to)) (out.add(e.to), (grew = true));
  }
  return out;
}

// What flows along wires: text for the next agent, style directions, media srcs, a plan, notes.
export const emptyFlow = () => ({texts: [], directions: [], assets: [], plan: null});
export function merge(flows) {
  const m = emptyFlow();
  for (const f of flows) {
    if (!f) continue;
    m.texts.push(...(f.texts ?? []));
    for (const d of f.directions ?? []) if (!m.directions.some((x) => x.title === d.title)) m.directions.push(d);
    for (const a of f.assets ?? []) if (!m.assets.includes(a)) m.assets.push(a);
    m.plan = f.plan ?? m.plan;
  }
  return m;
}

// The brief an agent step gets: its own instruction, then what the steps before it said.
export function compose(prompt, flow) {
  const own = String(prompt ?? '').trim();
  const before = flow.texts.filter(Boolean).map((t) => `--- ${t.from}:\n${t.text}`).join('\n\n');
  return [own, before && `${own ? 'Context from earlier steps' : 'Do this'}:\n${before}`].filter(Boolean).join('\n\n');
}

// Template slots: input steps marked slot:true. fill() writes the user's values into them.
export const slots = (g) => g.nodes.filter((n) => n.data?.slot).map((n) => ({id: n.id, type: n.type, label: n.data.label ?? NODE_TYPES[n.type].label}));
export function fill(g, values = {}) {
  return {...g, nodes: g.nodes.map((n) => (values[n.id] === undefined ? n : {...n, data: {...n.data, ...(n.type === 'media' ? {srcs: values[n.id]} : n.type === 'reference' ? {url: values[n.id]} : n.type === 'style' ? {title: values[n.id]} : {text: values[n.id]})}}))};
}

// Run the graph. exec[type](node, flow, ctx) does one step and returns its flow; report(nodeId, state) streams progress.
// from: run only that step and what follows, reusing earlier outputs from `cache` (the last run).
export async function run(g, {exec, report = () => {}, signal, from, cache = {}}) {
  const ids = order(g);
  const only = from ? downstream(g, from) : null;
  const outputs = {...(only ? cache : {})};
  const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  for (const id of ids) {
    if (only && !only.has(id)) {
      report(id, {status: outputs[id] ? 'cached' : 'skipped'});
      continue;
    }
    report(id, {status: 'queued'});
  }
  for (const id of ids) {
    if (only && !only.has(id)) continue;
    if (signal?.aborted) {
      report(id, {status: 'skipped'});
      continue;
    }
    const node = byId[id];
    const ups = g.edges.filter((e) => e.to === id).map((e) => e.from);
    const missing = ups.filter((u) => !outputs[u]);
    if (missing.length) {
      report(id, {status: 'skipped', note: 'An earlier step did not finish'});
      continue;
    }
    const flow = merge(ups.map((u) => outputs[u]));
    report(id, {status: 'running', startedAt: Date.now()});
    try {
      const out = await exec[node.type](node, flow, {label: node.data?.label ?? NODE_TYPES[node.type].label});
      outputs[id] = out ?? flow;
      report(id, {status: 'done', endedAt: Date.now(), summary: summarize(outputs[id])});
    } catch (e) {
      if (signal?.aborted) {
        report(id, {status: 'stopped', endedAt: Date.now()});
        break;
      }
      report(id, {status: 'error', endedAt: Date.now(), error: String(e?.message ?? e).slice(0, 400)});
    }
  }
  return outputs;
}

const summarize = (f) => [f.plan && `plan: ${f.plan.shots?.length ?? 0} shots`, f.texts?.length && `${f.texts.length} note${f.texts.length > 1 ? 's' : ''}`, f.directions?.length && `${f.directions.length} style${f.directions.length > 1 ? 's' : ''}`, f.assets?.length && `${f.assets.length} asset${f.assets.length > 1 ? 's' : ''}`].filter(Boolean).join(' · ') || 'done';

// ---- storage: a project's canvases in <project>/canvas, reusable templates in the library ----
const safeId = (id) => String(id).replace(/[^\w-]/g, '').slice(0, 60) || uid('cv');
export function listCanvases(dir) {
  const d = path.join(dir, 'canvas');
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => {
    try {
      const g = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
      return {id: g.id, title: g.title, steps: g.nodes.filter((n) => n.type !== 'note').length, updatedAt: fs.statSync(path.join(d, f)).mtimeMs};
    } catch {
      return null;
    }
  }).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
}
export const readCanvas = (dir, id) => JSON.parse(fs.readFileSync(path.join(dir, 'canvas', `${safeId(id)}.json`), 'utf8'));
export function saveCanvas(dir, g) {
  const clean = validate(g);
  clean.id = safeId(clean.id);
  fs.mkdirSync(path.join(dir, 'canvas'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'canvas', `${clean.id}.json`), JSON.stringify(clean, null, 1));
  return clean;
}
export const deleteCanvas = (dir, id) => fs.rmSync(path.join(dir, 'canvas', `${safeId(id)}.json`), {force: true});

export function listTemplates(builtinFile, userDir) {
  const builtin = fs.existsSync(builtinFile) ? JSON.parse(fs.readFileSync(builtinFile, 'utf8')).map((t) => ({...t, builtin: true})) : [];
  const mine = fs.existsSync(userDir) ? fs.readdirSync(userDir).filter((f) => f.endsWith('.json')).map((f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(userDir, f), 'utf8'));
    } catch {
      return null;
    }
  }).filter(Boolean) : [];
  return [...mine, ...builtin];
}
export function saveTemplate(userDir, g) {
  const clean = {...validate(g), id: safeId(g.id ?? uid('tpl'))};
  fs.mkdirSync(userDir, {recursive: true});
  fs.writeFileSync(path.join(userDir, `${clean.id}.json`), JSON.stringify(clean, null, 1));
  return clean;
}
export const deleteTemplate = (userDir, id) => fs.rmSync(path.join(userDir, `${safeId(id)}.json`), {force: true});

// Schema the drafting agent fills when it lays out a pipeline from a goal.
export const DRAFT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'nodes', 'edges'],
  properties: {
    title: {type: 'string'},
    description: {type: 'string'},
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'type', 'label'],
        properties: {
          id: {type: 'string'},
          type: {type: 'string', enum: Object.keys(NODE_TYPES).filter((t) => t !== 'note')},
          label: {type: 'string'},
          prompt: {type: 'string', description: 'Instruction for agent steps and Ask me'},
          text: {type: 'string', description: 'Brief text, for brief steps'},
          name: {type: 'string', description: 'Specialist or saved agent name'},
          expertise: {type: 'string'},
          tool: {type: 'string', enum: Object.keys(CANVAS_TOOLS)},
          slot: {type: 'boolean', description: 'true for inputs the user fills in each time'},
        },
      },
    },
    edges: {type: 'array', items: {type: 'object', additionalProperties: false, required: ['from', 'to'], properties: {from: {type: 'string'}, to: {type: 'string'}}}},
  },
};

// Turn the drafting agent's flat nodes into canvas nodes laid out in columns by depth.
export function layout(draft) {
  const nodes = draft.nodes.map(({id, type, label, slot, ...rest}) => ({id, type, x: 0, y: 0, data: {label, ...(slot && {slot: true}), ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== ''))}}));
  const g = {title: draft.title, description: draft.description, nodes, edges: draft.edges.filter((e) => nodes.some((n) => n.id === e.from) && nodes.some((n) => n.id === e.to))};
  const depth = {};
  for (const id of order(g)) depth[id] = Math.max(0, ...g.edges.filter((e) => e.to === id).map((e) => (depth[e.from] ?? 0) + 1));
  const cols = {};
  for (const n of nodes) {
    const d = depth[n.id] ?? 0;
    const row = (cols[d] = (cols[d] ?? 0) + 1) - 1;
    n.x = 80 + d * 300;
    n.y = 80 + row * 170;
  }
  return validate(g);
}
