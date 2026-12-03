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
const short = (s, n = 280) => (s && s.length > n ? `${s.slice(0, n).trimEnd()}…` : s ?? '');

// friendly names for the tools agents call
const VERB = {
  taste_lookup: 'Looked up the Taste Base', transcribe_media: 'Listened to the footage', inspect_media: 'Watched the footage', match_script: 'Matched the script', watch_timeline: 'Watched the cut',
  find_moments: 'Found moments', pick_highlights: 'Picked highlights', extract_frames: 'Pulled frames', plan_story: 'Planned the story', study_reference: 'Studied a reference', set_tasks: 'Wrote the task board',
  create_motion_graphic: 'Asked for a motion graphic', revise_motion_graphic: 'Asked for changes', edit_timeline: 'Edited the timeline', update_clip: 'Changed a clip', add_clip: 'Added a clip', delete_clips: 'Removed clips',
  set_look: 'Set the look', set_theme: 'Set the theme', add_captions: 'Added captions', fit_music: 'Fitted music', sound_pass: 'Placed sounds', preview_scene: 'Looked at its scene', check_scene: 'Checked its scene',
  impact_frames: 'Added impact frames', main_character_aura: 'Added an aura', title_3d: 'Added a 3D title', slide_between: 'Added slides', text_behind_subject: 'Put text behind the subject', cut_out_subject: 'Cut out the subject',
  Write: 'Wrote', Edit: 'Edited', Read: 'Read', Skill: 'Loaded skill', Glob: 'Searched files', Grep: 'Searched', Bash: 'Ran',
};
const toolName = (t) => String(t ?? '').replace(/^mcp__\w+?__/, '');

// one agent's run as steps: what it said/thought (talk), what it did (act), files and images it touched
function stepsOf(dir, a) {
  const out = [];
  for (const e of a.log ?? []) {
    if (e.type === 'text' && e.text?.trim()) out.push({kind: 'say', at: e.at, text: e.text});
    else if (e.type === 'think') out.push({kind: 'think', at: e.at, text: e.text});
    else if (e.type === 'tool') {
      const name = toolName(e.tool);
      const file = e.file && !/^storyforge:/.test(e.file) ? e.file : '';
      const rel = file && path.isAbsolute(file) && file.startsWith(dir) ? path.relative(dir, file) : file;
      const image = rel && IMG.test(rel) ? rel : null;
      const brief = e.input && (e.input.brief ?? e.input.instruction ?? e.input.query ?? e.input.task ?? e.input.goal ?? e.input.prompt);
      out.push({kind: name === 'Write' || name === 'Edit' ? 'make' : name === 'Read' && image ? 'look' : 'act', at: e.at, tool: name, label: VERB[name] ?? name.replace(/_/g, ' '), file: rel || (e.tool === 'Skill' ? e.file : ''), image, detail: brief ? short(String(brief), 900) : null, input: e.input ?? null});
    } else if (e.type === 'ask' || e.type === 'answer' || e.type === 'user') out.push({kind: e.type === 'ask' ? 'ask' : 'you', at: e.at, text: e.text});
    else if (e.type === 'done' || e.type === 'error') out.push({kind: e.type, at: e.at, text: e.text ?? '', cost: e.cost, ms: e.ms});
  }
  return out;
}

export function makingOf(dir) {
  const project = P.readProject(dir);
  const raw = readJson(path.join(dir, '.cache', 'agents.json'), []);
  const list = Array.isArray(raw) ? raw : raw.agents ?? [];
  const agents = list.map((a) => {
    const steps = stepsOf(dir, a);
    const times = steps.map((s) => s.at).filter(Boolean);
    return {id: a.id, name: a.name, role: a.role, model: a.model, color: a.color, status: a.status, purpose: short(a.purpose, 600), parent: a.parent ?? a.parentId ?? null, startedAt: a.startedAt ?? times[0] ?? 0, endedAt: times.length ? Math.max(...times) : a.startedAt ?? 0, steps};
  }).sort((x, y) => x.startedAt - y.startedAt);
  // who started whom: an explicit parent, else the agent whose run spans the child's start (orchestrator / director)
  for (const a of agents) {
    if (a.parent) continue;
    const boss = agents.find((b) => b !== a && ['orchestrator', 'director'].includes(b.role) && b.startedAt <= a.startedAt && b.endedAt >= a.startedAt);
    if (boss) a.parent = boss.id;
  }
  const story = readJson(path.join(dir, 'story.json'), null);
  const frames = fs.existsSync(path.join(dir, '.cache', 'frames')) ? fs.readdirSync(path.join(dir, '.cache', 'frames')).filter((f) => IMG.test(f) && !f.startsWith('.')).map((f) => `.cache/frames/${f}`) : [];
  const scenes = project.clips.filter((c) => c.type === 'scene').map((c) => ({clip: c.id, name: c.scene, brief: short(c.brief, 1200), start: c.start, duration: c.duration, frames: frames.filter((f) => path.basename(f).startsWith(`${c.scene}-`)), built: fs.existsSync(P.sceneFile(dir, c.scene))}));
  const t0 = Math.min(...agents.map((a) => a.startedAt).filter(Boolean), Date.now());
  const t1 = Math.max(...agents.map((a) => a.endedAt).filter(Boolean), t0 + 1000);
  return {
    title: project.title,
    fps: project.fps,
    span: {from: t0, to: t1},
    agents,
    story: story && {premise: story.premise, archetype: story.archetype, hook: story.hook, beats: story.beats, payoff: story.payoff, exemplars: story.exemplars},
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
  const ref = addReference({title: title || `Playbook · ${P.readProject(dir).title}`, prompt: `How to make a video like "${P.readProject(dir).title}" (a playbook from its making-of):\n\n${body}`, summary: short(body.replace(/\s+/g, ' '), 200)});
  return {saved: true, id: ref?.id, title};
}
