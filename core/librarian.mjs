// The whole library as one searchable index, for the Librarian agent and the agents that ask it.
// Kinds:
//   style   - a style the Scout studied from a reference video (palette, traits, scene-by-scene breakdown)
//   brief   - a reusable brief or format an agent or the user saved
//   preset  - the presets that ship with the app
//   prompt  - a synced prompt-motion prompt (with a preview frame)
//   motion-skill - a synced prompt-motion skill (install command or GitHub repo)
//   skill   - a skill installed in the studio (built-in or added)
//   scene   - a motion graphic built in another project (its brief, code and stills): reusable
//   pipeline - a canvas pipeline template
// Everything is read from files that already exist, so there is nothing to keep in sync.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectsRoot, renameScene} from './project.mjs';
import {libraryFile, referencesFile} from './library.mjs';
import {listSkills, builtinDir, pluginDir} from './skills.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const thumbsDir = path.join(projectsRoot, 'library', 'thumbs');
export const KINDS = ['style', 'brief', 'preset', 'prompt', 'motion-skill', 'skill', 'scene', 'pipeline'];

const readJson = (f, d) => {
  try {
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d;
  } catch {
    return d;
  }
};
// traits and palettes were saved as arrays, strings or objects over time
const list = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : v ? String(v).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : []);
const firstLine = (s, n = 220) => String(s ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, n) ?? '';
const thumbOf = (id) => {
  const f = path.join(thumbsDir, `${String(id).replace(/[^\w-]/g, '_')}.jpg`);
  return fs.existsSync(f) ? f : null;
};
const skillBody = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^---[\s\S]*?---\s*/, '');
  } catch {
    return '';
  }
};

// Scenes built in other projects: brief from project.json, code from scenes/, stills from .cache/frames.
function pastScenes(root, skipDir) {
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, {withFileTypes: true}).filter((d) => d.isDirectory() && d.name !== 'library' && !d.name.startsWith('.'));
  } catch {
    return out;
  }
  for (const d of dirs) {
    const dir = path.join(root, d.name);
    if (skipDir && path.resolve(dir) === path.resolve(skipDir)) continue;
    const p = readJson(path.join(dir, 'project.json'), null);
    if (!p?.clips) continue;
    const seen = new Set();
    for (const c of p.clips) {
      if (c.type !== 'scene' || seen.has(c.scene)) continue;
      seen.add(c.scene);
      const file = path.join(dir, 'scenes', `${c.scene}.html`);
      if (!fs.existsSync(file)) continue;
      const frames = [1, 2, 3].map((i) => path.join(dir, '.cache', 'frames', `${c.scene}-${i}.png`)).filter((f) => fs.existsSync(f));
      out.push({
        id: `scene:${d.name}/${c.scene}`, kind: 'scene', title: `${c.scene} (${p.title ?? d.name})`,
        summary: firstLine(c.brief) || c.scene, tags: [d.name, ...(p.style ? [String(p.style).slice(0, 60)] : [])], by: p.title ?? d.name,
        text: () => `Brief: ${c.brief ?? ''}\nLength: ${c.duration} frames at ${p.fps ?? 30}fps, ${p.width}x${p.height}\n\nCode (scenes/${c.scene}.html):\n${fs.readFileSync(file, 'utf8')}`,
        images: frames, project: dir, scene: c.scene, file, duration: c.duration, brief: c.brief ?? '',
      });
    }
  }
  return out;
}

// every item: {id, kind, title, summary, tags, by, text(), images[], ...kind extras}
export function libraryIndex({root = projectsRoot, currentDir} = {}) {
  const refs = readJson(referencesFile, []);
  const shipped = readJson(path.join(appRoot, 'presets', 'presets.json'), []);
  const synced = readJson(libraryFile, []);
  const pipelines = readJson(path.join(appRoot, 'presets', 'pipelines.json'), []);
  const items = [];
  for (const r of refs) {
    const style = !r.template;
    items.push({
      id: r.id, kind: style ? 'style' : 'brief', title: r.title, summary: r.summary ?? firstLine(r.prompt), tags: [...list(r.traits), ...list(r.palette).slice(0, 6), r.format].filter(Boolean).map((t) => (typeof t === 'string' ? t : JSON.stringify(t)).slice(0, 80)), by: r.creator ?? 'you',
      text: () => [r.prompt, r.breakdown && `Breakdown:\n${typeof r.breakdown === 'string' ? r.breakdown : JSON.stringify(r.breakdown, null, 1)}`, r.url && `Source: ${r.url}`].filter(Boolean).join('\n\n'),
      images: [r.poster && !/^https?:/.test(r.poster) && fs.existsSync(r.poster) ? r.poster : null, thumbOf(r.id)].filter(Boolean), prompt: r.prompt, saved: true,
    });
  }
  for (const p of shipped) items.push({id: p.id ?? `preset:${p.title}`, kind: 'preset', title: p.title, summary: p.summary ?? firstLine(p.prompt), tags: p.categories ?? [], by: 'Storyforge', text: () => p.prompt ?? '', images: [], prompt: p.prompt});
  for (const s of synced) {
    if (s.kind === 'skill') {
      items.push({id: s.id, kind: 'motion-skill', title: s.title, summary: `Skill by ${s.creator}${s.skill?.install ? `: ${s.skill.install}` : ''}`, tags: s.categories ?? [], by: s.creator, text: () => `${s.title} by ${s.creator}\nInstall: ${s.skill?.install ?? 'n/a'}\nRepo: ${s.skill?.repo ?? 'n/a'}\nPage: ${s.url}`, images: [thumbOf(s.id)].filter(Boolean), repo: s.skill?.repo});
    } else if (s.prompt) {
      items.push({id: s.id, kind: 'prompt', title: s.title, summary: firstLine(s.prompt), tags: s.categories ?? [], by: s.creator, text: () => s.prompt, images: [thumbOf(s.id)].filter(Boolean), prompt: s.prompt});
    }
  }
  for (const k of listSkills()) items.push({id: `skill:${k.name}`, kind: 'skill', title: k.name, summary: firstLine(k.description, 300), tags: [k.builtin ? 'built-in' : 'added'], by: k.builtin ? 'Storyforge' : k.source ?? 'you', text: () => skillBody(path.join(k.builtin ? builtinDir : pluginDir, 'skills', k.name, 'SKILL.md')), images: [], skill: k.name});
  for (const p of pipelines) items.push({id: p.id, kind: 'pipeline', title: p.title, summary: p.description ?? '', tags: (p.nodes ?? []).map((n) => n.data?.label).filter(Boolean), by: 'Storyforge', text: () => `${p.title}\n${p.description ?? ''}\nSteps: ${(p.nodes ?? []).map((n) => `${n.type}: ${n.data?.label ?? ''}${n.data?.text ? ` (${n.data.text})` : ''}`).join(' → ')}`, images: []});
  items.push(...pastScenes(root, currentDir));
  return items;
}

const STOP = new Set('the and for with that this from into your you are not but all any can its use using make made video videos reel reels style look like want need some very about'.split(' '));
const words = (s) => new Set((String(s ?? '').toLowerCase().match(/[a-z0-9][a-z0-9-]{1,}/g) ?? []).filter((w) => !STOP.has(w)).map((w) => w.replace(/(ies|es|s|ing|ed)$/, '')));

// Ranked search over the whole library (free, no model). kinds limits the search; the user's own work wins ties.
export function searchLibrary(index, query, {kinds, limit = 10} = {}) {
  const q = words(query);
  const lower = String(query ?? '').toLowerCase();
  if (!q.size) return [];
  const hits = (text) => [...words(text)].filter((w) => q.has(w)).length;
  const seen = new Set();
  return index
    .filter((i) => (!kinds?.length || kinds.includes(i.kind)) && !seen.has(`${i.kind}:${i.title.toLowerCase()}`) && seen.add(`${i.kind}:${i.title.toLowerCase()}`))
    .map((i) => {
      const body = i.kind === 'scene' ? i.brief : i.kind === 'skill' || i.kind === 'pipeline' ? '' : String(i.prompt ?? '').slice(0, 1500);
      const own = i.saved || i.kind === 'scene' ? 1 : 0;
      const score = (lower.includes(i.title.toLowerCase()) ? 50 : 0) + hits(i.title) * 4 + hits(i.tags.join(' ')) * 3 + hits(i.summary) * 2 + Math.min(6, hits(body)) + own;
      return {i, score};
    })
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({i, score}) => ({id: i.id, kind: i.kind, title: i.title, summary: i.summary, tags: i.tags.slice(0, 8), by: i.by, images: i.images.length, score}));
}

export const libraryCounts = (index) => Object.fromEntries(KINDS.map((k) => [k, index.filter((i) => i.kind === k).length]));

// Copy a scene from another project into this one: the code under a new name, plus any media it points at.
export function copyScene(item, dir, name) {
  if (item.kind !== 'scene') throw new Error(`${item.id} is not a scene`);
  const to = path.join(dir, 'scenes', `${name}.html`);
  if (fs.existsSync(to)) throw new Error(`Scene ${name} exists in this project`);
  // the copy's composition id and timeline key follow its new name
  const code = renameScene(fs.readFileSync(item.file, 'utf8'), item.scene, name);
  fs.mkdirSync(path.dirname(to), {recursive: true});
  fs.writeFileSync(to, code);
  const copied = [];
  for (const m of new Set(code.match(/media\/[\w./-]+\.\w+/g) ?? [])) {
    const from = path.join(item.project, 'public', m);
    const dest = path.join(dir, 'public', m);
    if (m.includes('..') || !fs.existsSync(from) || fs.existsSync(dest)) continue;
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.copyFileSync(from, dest);
    copied.push(m);
  }
  return {file: to, media: copied};
}
