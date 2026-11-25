// Prompt library: original presets shipped in the repo + an optional local sync of prompt-motion.com.
// Synced entries stay on the user's machine (prompts belong to their creators); they are never committed.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {projectsRoot} from './project.mjs';

const SITE = 'https://prompt-motion.com';
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const libraryFile = path.join(projectsRoot, 'library', 'prompt-motion.json');
// Style directions Scout wrote from reference videos; the user's own, shown first.
export const referencesFile = path.join(projectsRoot, 'library', 'references.json');
const readRefs = () => (fs.existsSync(referencesFile) ? JSON.parse(fs.readFileSync(referencesFile, 'utf8')) : []);

export function addReference({title, prompt, poster, url, platform, palette, summary, format, traits, breakdown}) {
  const item = {id: `ref-${Date.now().toString(36)}`, source: 'reference', kind: 'prompt', title, prompt, poster, url, creator: platform, palette, summary, format, traits, ...(breakdown && {breakdown}), categories: ['reference'], createdAt: Date.now()};
  fs.mkdirSync(path.dirname(referencesFile), {recursive: true});
  fs.writeFileSync(referencesFile, JSON.stringify([item, ...readRefs()], null, 2));
  return item;
}

// A reusable brief or format an agent wrote (Scout, the Orchestrator): saved under My styles, reusable with @ in any project.
// The same title replaces the earlier version instead of piling up copies.
export function savePreset({title, brief, summary, format, by = 'Agent'}) {
  const refs = readRefs();
  const old = refs.find((r) => r.title.toLowerCase() === title.toLowerCase() && r.template);
  const item = {...(old ?? {}), id: old?.id ?? `tpl-${Date.now().toString(36)}`, source: 'reference', kind: 'prompt', template: true, title, prompt: brief, summary: summary ?? brief.split('\n')[0].slice(0, 200), format, creator: by, categories: ['reference'], createdAt: old?.createdAt ?? Date.now(), updatedAt: Date.now()};
  fs.mkdirSync(path.dirname(referencesFile), {recursive: true});
  fs.writeFileSync(referencesFile, JSON.stringify([item, ...refs.filter((r) => r.id !== item.id)], null, 2));
  return {item, replaced: !!old};
}

export const listSaved = () => readRefs().map(({id, title, summary, template, creator, prompt}) => ({id, title, summary, kind: template ? 'brief' : 'style', by: creator, chars: prompt?.length ?? 0}));
export const readSaved = (title) => readRefs().find((r) => r.title.toLowerCase() === String(title).toLowerCase()) ?? null;

export function removeReference(id) {
  fs.writeFileSync(referencesFile, JSON.stringify(readRefs().filter((r) => r.id !== id), null, 2));
}

// prompt-motion posters are mostly a branded placeholder; the real look is in the preview video,
// so a frame is grabbed once per entry and cached as the thumbnail.
const thumbsDir = path.join(projectsRoot, 'library', 'thumbs');
const thumbFile = (id) => path.join(thumbsDir, `${String(id).replace(/[^\w-]/g, '_')}.jpg`);
const dataUrl = (f) => `data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}`;

export async function ensureThumbs(items, ffmpeg, onThumb, concurrency = 4) {
  fs.mkdirSync(thumbsDir, {recursive: true});
  const todo = items.filter((i) => i.preview && !fs.existsSync(thumbFile(i.id)));
  let next = 0;
  await Promise.all(Array.from({length: concurrency}, async () => {
    while (next < todo.length) {
      const i = todo[next++];
      await ffmpeg(['-v', 'error', '-y', '-ss', '2', '-i', i.preview, '-frames:v', '1', '-vf', 'scale=480:-2', thumbFile(i.id)]).catch(() => {});
      if (fs.existsSync(thumbFile(i.id))) onThumb({id: i.id, thumb: dataUrl(thumbFile(i.id))});
    }
  }));
}

export function loadLibrary() {
  const presets = JSON.parse(fs.readFileSync(path.join(appRoot, 'presets', 'presets.json'), 'utf8'));
  const synced = fs.existsSync(libraryFile) ? JSON.parse(fs.readFileSync(libraryFile, 'utf8')) : [];
  const withThumb = (i) => (fs.existsSync(thumbFile(i.id)) ? {...i, thumb: dataUrl(thumbFile(i.id))} : i);
  return [...readRefs(), ...presets.map((p) => ({...p, source: 'preset'})), ...synced.map(withThumb)];
}

const rsc = async (url) => {
  const res = await fetch(url, {headers: {RSC: '1', 'User-Agent': 'storyforge-library-sync/0.1'}});
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
};

// A prompt is either an inline JSON string or "$<hex id>" pointing at a text row "<id>:T<hex byte length>,<text>".
export function extractPrompt(buf) {
  const s = buf.toString('utf8');
  const m = s.match(/"prompt":("(?:[^"\\]|\\.)*")/);
  if (!m) return null;
  const value = JSON.parse(m[1]);
  const ref = value.match(/^\$([0-9a-f]+)$/);
  if (!ref) return value;
  const head = Buffer.from(`\n${ref[1]}:T`);
  const at = buf.indexOf(head);
  if (at < 0) return null;
  const comma = buf.indexOf(',', at + head.length);
  const len = parseInt(buf.subarray(at + head.length, comma).toString(), 16);
  return buf.subarray(comma + 1, comma + 1 + len).toString('utf8');
}

export function extractSkill(buf) {
  const s = buf.toString('utf8');
  const cmd = s.match(/"text":"(npx skills add [^"]*)"/)?.[1]?.replace(/\\+$/, '').trim();
  const repo = s.match(/"href":"(https:\/\/github\.com\/[^"]+)"/)?.[1];
  return cmd || repo ? {install: cmd, repo} : null;
}

const extractCredit = (buf) => buf.toString('utf8').match(/"href":"(https:\/\/(?:x|twitter)\.com\/[^"/]+\/status\/[^"]+)"/)?.[1];

export async function syncLibrary({onProgress = () => {}, concurrency = 4} = {}) {
  const home = (await rsc(SITE)).toString('utf8');
  const entries = [...home.matchAll(/\{"slug":"[^"]+","title":"(?:[^"\\]|\\.)*","date"[^{}]*\}/g)].map((m) => JSON.parse(m[0]));
  const seen = new Map(entries.map((e) => [e.slug, e]));
  const list = [...seen.values()];
  const out = [];
  let done = 0;
  const run = async () => {
    for (let e; (e = list.shift()); ) {
      try {
        const page = await rsc(`${SITE}/${e.slug}`);
        const kind = e.tags?.includes('skill') ? 'skill' : 'prompt';
        out.push({
          id: `pm-${e.slug}`,
          source: 'prompt-motion',
          kind,
          title: e.title,
          categories: e.contentTags ?? [],
          creator: e.handle,
          credit: extractCredit(page),
          url: `${SITE}/${e.slug}`,
          poster: e.poster,
          preview: e.preview,
          date: e.date,
          prompt: kind === 'prompt' ? extractPrompt(page) : null,
          skill: kind === 'skill' ? extractSkill(page) : null,
        });
      } catch (err) {
        onProgress({error: `${e.slug}: ${err.message}`});
      }
      onProgress({done: ++done, total: seen.size});
      await new Promise((r) => setTimeout(r, 150)); // be polite
    }
  };
  await Promise.all(Array.from({length: concurrency}, run));
  out.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  fs.mkdirSync(path.dirname(libraryFile), {recursive: true});
  fs.writeFileSync(libraryFile, JSON.stringify(out, null, 1));
  return out.length;
}
