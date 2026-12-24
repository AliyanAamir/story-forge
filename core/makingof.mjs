// Visual Mode: the making of a video as data. Everything the team did is already on disk: each agent's run log
// (.cache/agents.json: what it said, thought and called, with timings and inputs), the story plan (story.json),
// the shots and their briefs (project.json), the reference frames builders were shown, the frames the reviewer
// looked at (.cache/frames), the Taste Base cards it borrowed from and the version history. This gathers it into one
// graph the UI animates: agents as lanes, steps as nodes, delegation as edges, and the visuals each step touched.
import fs from 'node:fs';
import path from 'node:path';
import * as P from './project.mjs';
import {addReference} from './library.mjs';

const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return d;
  }
};
const IMG = /\.(png|jpe?g|webp|gif)$/i;
// a folder whose project.json is gone (or broken) still has a making worth showing
const projectOf = (dir) => {
  const p = readJson(path.join(dir, 'project.json'), null) ?? {};
  return {...p, title: p.title || path.basename(dir), fps: p.fps || 30, clips: Array.isArray(p.clips) ? p.clips : []};
};
const short = (s, n = 280) => (s && s.length > n ? `${s.slice(0, n).trimEnd()}…` : s ?? '');

// friendly names for the tools agents call
const VERB = {
  taste_lookup: 'Looked up the Taste Base', transcribe_media: 'Listened to the footage', inspect_media: 'Watched the footage', match_script: 'Matched the script', watch_timeline: 'Watched the cut',
  find_moments: 'Found moments', pick_highlights: 'Picked highlights', extract_frames: 'Pulled frames', plan_story: 'Planned the story', study_reference: 'Studied a reference', set_tasks: 'Wrote the task board',
  create_motion_graphic: 'Asked for a motion graphic', revise_motion_graphic: 'Asked for changes', edit_timeline: 'Edited the timeline', update_clip: 'Changed a clip', add_clip: 'Added a clip', delete_clips: 'Removed clips',
  set_look: 'Set the look', set_theme: 'Set the theme', add_captions: 'Added captions', fit_music: 'Fitted music', sound_pass: 'Placed sounds', preview_scene: 'Looked at its scene', check_scene: 'Checked its scene',
  impact_frames: 'Added impact frames', main_character_aura: 'Added an aura', title_3d: 'Added a 3D title', slide_between: 'Added slides', text_behind_subject: 'Put text behind the subject', cut_out_subject: 'Cut out the subject',
  build_plan: 'Asked for scenes', critique_render: 'Asked the Critic', hand_to_director: 'Handed over to the Director', visual_direction: 'Asked the Visual Director', animate_clip: 'Animated a clip', split_clip: 'Split a clip', trim_clip: 'Trimmed a clip', add_sfx: 'Added a sound effect', edit_captions: 'Edited the captions', get_timeline: 'Checked the timeline', StructuredOutput: 'Handed in its answer',
  Write: 'Wrote', Edit: 'Edited', Read: 'Read', Skill: 'Loaded skill', Glob: 'Searched files', Grep: 'Searched', Bash: 'Ran',
};
const toolName = (t) => String(t ?? '').replace(/^mcp__\w+?__/, '');

// A picture a step looked at, as something the UI can load: inside the project as a relative path, anywhere else
// (a Taste Base still) as an absolute one. Patterns ("Hook-*.png") and files that were cleaned up since give null.
function pictureOf(dir, file, seen) {
  if (!file || !IMG.test(file)) return null;
  if (!seen.has(file)) {
    const abs = path.resolve(dir, file);
    let ok = false;
    try {
      ok = fs.statSync(abs).isFile();
    } catch {}
    const rel = path.relative(dir, abs);
    seen.set(file, !ok ? null : rel.startsWith('..') || path.isAbsolute(rel) ? abs : rel);
  }
  return seen.get(file);
}

// one agent's run as steps: what it said/thought (talk), what it did (act), files and images it touched
function stepsOf(dir, a, seen) {
  const out = [];
  let last = a.startedAt ?? 0;
  for (const e of a.log ?? []) {
    const at = (last = e.at || last);
    if (e.type === 'text' && e.text?.trim()) out.push({kind: 'say', at, text: e.text});
    else if (e.type === 'think' && e.text?.trim()) out.push({kind: 'think', at, text: e.text});
    else if (e.type === 'restart') out.push({kind: 'restart', at, text: e.text ?? 'Run again'});
    else if (e.type === 'tool') {
      const name = toolName(e.tool);
      const file = e.file && !/^storyforge:/.test(e.file) ? e.file : '';
      const rel = file && path.isAbsolute(file) && file.startsWith(dir + path.sep) ? path.relative(dir, file) : file;
      const looked = name === 'Read' && IMG.test(rel);
      const image = pictureOf(dir, file, seen);
      const brief = e.input && (e.input.brief ?? e.input.instruction ?? e.input.query ?? e.input.task ?? e.input.goal ?? e.input.prompt);
      out.push({kind: name === 'Write' || name === 'Edit' ? 'make' : looked ? 'look' : 'act', at, tool: name, label: looked ? 'Looked at a picture' : VERB[name] ?? name.replace(/_/g, ' '), file: rel || (e.tool === 'Skill' ? e.file : ''), image, detail: brief ? short(String(brief), 900) : null, input: e.input ?? null});
    } else if (e.type === 'ask' || e.type === 'answer' || e.type === 'user') out.push({kind: e.type === 'ask' ? 'ask' : 'you', at, text: e.text});
    else if (e.type === 'done' || e.type === 'error') out.push({kind: e.type, at, text: e.text ?? '', cost: e.cost, ms: e.ms});
  }
  return out;
}

// when an agent was at work: one stretch per run (Run again / Continue picks the same card back up)
function runsOf(steps, a, now) {
  const first = steps[0]?.at ?? a.startedAt ?? 0;
  const runs = [{from: Math.min(a.startedAt || first, first), to: first}];
  for (const s of steps) {
    if (s.kind === 'restart') runs.push({from: s.at, to: s.at});
    else runs.at(-1).to = Math.max(runs.at(-1).to, s.at);
  }
  if (a.status === 'running') runs.at(-1).to = Math.max(runs.at(-1).to, now);
  return runs;
}

// Who started whom. The card says so for most agents. For the rest (and when the parent's card was removed): the
// agent that had just asked for this work, else the lead at work at that moment, the Directors before the Orchestrator
// and the most recently started first.
const ASKS = new Set(['build_plan', 'create_motion_graphic', 'revise_motion_graphic', 'critique_render']);
const LEAD = {orchestrator: 2, director: 1, visual: 1};
const isLead = (a) => a.role in LEAD && a.name !== 'Story Architect';
const working = (a, at) => a.runs.some((r) => r.from <= at && r.to >= at);
function parentOf(a, all) {
  if (a.parent && a.parent !== a.id && all.some((b) => b.id === a.parent)) return a.parent;
  if (a.role === 'orchestrator') return null;
  const at = a.startedAt;
  const near = all.filter((b) => b !== a && b.startedAt < at && working(b, at));
  const asker = ['builder', 'reviewer'].includes(a.role) && near
    .map((b) => ({b, asked: b.steps.findLast((s) => s.at <= at && s.at > at - 5000 && ASKS.has(s.tool))?.at}))
    .filter((x) => x.asked).sort((x, y) => y.asked - x.asked)[0]?.b;
  const lead = asker || near.filter((b) => isLead(b) && !(isLead(a) && LEAD[b.role] >= LEAD[a.role] && b.role === a.role))
    .sort((x, y) => LEAD[x.role] - LEAD[y.role] || y.startedAt - x.startedAt)[0];
  return lead?.id ?? null;
}

// lanes as a family tree: everyone an agent started sits right under it, in the order they started
function inOrder(agents) {
  const out = [];
  const put = (a, depth) => {
    if (out.includes(a)) return;
    out.push(Object.assign(a, {depth}));
    for (const kid of agents) if (kid.parent === a.id) put(kid, depth + 1);
  };
  for (const a of agents) if (!a.parent) put(a, 0);
  for (const a of agents) if (!out.includes(a)) (a.parent = null), put(a, 0); // a loop of parents: cut it here
  return out;
}

// The one clock every lane shares, in pixels at zoom 1. Time runs left to right at a steady pace, except that
// stretches where nothing happened are drawn short (a gap says how much was skipped) and the steps of one lane never
// sit closer than a node's width, so each can be clicked. Writes xs (one per step) and spans on every agent.
export const CLOCK = {perSecond: 0.5, longest: 44, node: 28, picture: 40, gapFrom: 180000};
export function clockOf(agents) {
  const events = [];
  agents.forEach((a, lane) => {
    a.xs = [];
    a.spans = a.runs.map(() => ({x0: 0, x1: 0}));
    a.runs.forEach((r, run) => events.push({at: r.from, lane, run, edge: 'x0', order: -1}, {at: r.to, lane, run, edge: 'x1', order: Infinity}));
    a.steps.forEach((s, step) => events.push({at: s.at, lane, step, order: step}));
  });
  events.sort((p, q) => p.at - q.at || p.lane - q.lane || (p.order === q.order ? 0 : p.order - q.order));
  const right = agents.map(() => -Infinity); // where each lane's last node ends
  const gaps = [];
  const points = [];
  let x = 0;
  let at = events[0]?.at ?? 0;
  for (const e of events) {
    const quiet = e.at - at;
    const from = x;
    x += Math.min(CLOCK.longest, (quiet / 1000) * CLOCK.perSecond);
    if (quiet >= CLOCK.gapFrom) gaps.push({x0: from, x1: x, ms: quiet});
    at = e.at;
    const a = agents[e.lane];
    if (e.step === undefined) a.spans[e.run][e.edge] = x;
    else {
      const half = (a.steps[e.step].image ? CLOCK.picture : CLOCK.node) / 2;
      x = Math.max(x, right[e.lane] + half);
      right[e.lane] = x + half;
      a.xs[e.step] = x;
    }
    if (points.at(-1)?.[0] === x) points.at(-1)[1] = at;
    else points.push([x, at]);
  }
  return {width: x, gaps, points};
}

export function makingOf(dir, {now = Date.now()} = {}) {
  dir = path.resolve(dir);
  const project = projectOf(dir);
  const raw = readJson(path.join(dir, '.cache', 'agents.json'), []);
  const list = (Array.isArray(raw) ? raw : raw?.agents ?? []).filter((a) => a?.id);
  const seen = new Map();
  const born = list.map((a) => {
    const steps = stepsOf(dir, a, seen);
    const runs = runsOf(steps, a, now);
    return {id: a.id, name: a.name || a.role || 'Agent', role: a.role ?? '', model: a.model ?? '', color: a.color || '#b49cff', status: a.status ?? 'done', purpose: short(a.purpose, 600), parent: a.parent ?? a.parentId ?? null, askedBy: a.parentName ?? null, startedAt: runs[0].from, endedAt: runs.at(-1).to, steps, runs};
  }).sort((x, y) => x.startedAt - y.startedAt);
  const parents = born.map((a) => parentOf(a, born));
  born.forEach((a, i) => (a.parent = parents[i]));
  const agents = inOrder(born);
  const clock = clockOf(agents);
  for (const a of agents) delete a.runs;
  const story = readJson(path.join(dir, 'story.json'), null);
  const hooks = story ? (Array.isArray(story.hooks) ? story.hooks : [story.hook]).filter((h) => h?.line || h?.visual) : [];
  const frameDir = path.join(dir, '.cache', 'frames');
  const frames = fs.existsSync(frameDir) ? fs.readdirSync(frameDir).filter((f) => IMG.test(f) && !f.startsWith('.')).sort() : [];
  const scenes = project.clips.filter((c) => c.type === 'scene' && c.scene).map((c) => {
    const own = frames.filter((f) => f.startsWith(`${c.scene}-`));
    // the frames are written over when a scene is rebuilt: rev makes the UI load the new ones
    const rev = Math.round(Math.max(0, ...own.map((f) => fs.statSync(path.join(frameDir, f), {throwIfNoEntry: false})?.mtimeMs ?? 0)));
    return {clip: c.id, name: c.scene, brief: short(c.brief, 1200), start: c.start, duration: c.duration, frames: own.map((f) => `.cache/frames/${f}`), rev, built: fs.existsSync(P.sceneFile(dir, c.scene))};
  });
  const t0 = agents.length ? Math.min(...agents.map((a) => a.startedAt)) : now;
  const t1 = Math.max(...agents.map((a) => a.endedAt), t0 + 1000);
  return {
    title: project.title,
    fps: project.fps,
    span: {from: t0, to: t1},
    clock,
    agents,
    story: story && {premise: story.premise, archetype: story.archetype, hook: hooks[0] ?? null, hooks, beats: Array.isArray(story.beats) ? story.beats : [], payoff: story.payoff, exemplars: Array.isArray(story.exemplars) ? story.exemplars : []},
    style: short(project.style, 2000),
    scenes,
    playbook: readJson(path.join(dir, '.cache', 'playbook.json'), null),
  };
}

// The user's edited take-aways from a making-of, kept with the project and saved to the Library as a reusable
// direction (it then shows under Mine and can be @-mentioned for any future video).
export function savePlaybook(dir, {title, items = [], notes = ''}) {
  const clean = items.map((i) => ({kind: i.kind ?? 'note', text: String(i.text ?? '').trim()})).filter((i) => i.text);
  const body = [
    notes && notes.trim(),
    ...['story', 'look', 'motion', 'edit', 'sound', 'note'].map((k) => {
      const xs = clean.filter((i) => i.kind === k);
      return xs.length ? `${k[0].toUpperCase()}${k.slice(1)}:\n${xs.map((x) => `- ${x.text}`).join('\n')}` : '';
    }),
  ].filter(Boolean).join('\n\n');
  if (!body) throw new Error('The playbook is empty');
  fs.mkdirSync(path.join(dir, '.cache'), {recursive: true});
  fs.writeFileSync(path.join(dir, '.cache', 'playbook.json'), JSON.stringify({title, items: clean, notes, savedAt: Date.now()}, null, 1));
  const name = projectOf(dir).title;
  const ref = addReference({title: title || `Playbook · ${name}`, prompt: `How to make a video like "${name}" (a playbook from its making-of):\n\n${body}`, summary: short(body.replace(/\s+/g, ' '), 200)});
  return {saved: true, id: ref?.id, title};
}
