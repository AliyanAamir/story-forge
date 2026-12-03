// Tools that let agents keep their work: a reusable brief/format as a one-click preset in the Library,
// and plain text files (specs, scripts, shot lists) written into the project's notes/ folder.
import fs from 'node:fs';
import path from 'node:path';
import {tool} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';
import {listSaved, readPreset, savePreset, findPresets} from './library.mjs';

const EXT = /\.(md|txt|json|csv|srt|vtt)$/i;
const MAX = 500_000;
const ok = (v) => ({content: [{type: 'text', text: JSON.stringify(v)}]});
const err = (e) => ({content: [{type: 'text', text: `Error: ${e.message ?? e}`}], isError: true});
const safe = (fn) => async (a) => {
  try {
    return ok(await fn(a));
  } catch (e) {
    return err(e);
  }
};

// File names stay inside notes/: no folders, no dot files, a known text extension (.md by default).
export function noteName(name) {
  const base = String(name).split(/[\\/]/).pop().replace(/[^\w .()-]+/g, '-').replace(/^[.\s-]+/, '').trim().slice(0, 80);
  if (!base) throw new Error('Give the file a name');
  return EXT.test(base) ? base : `${base.replace(/\.\w*$/, '')}.md`;
}

export function writeNote(root, name, content, {overwrite = false} = {}) {
  const text = String(content ?? '');
  if (!text.trim()) throw new Error('The file is empty');
  if (Buffer.byteLength(text) > MAX) throw new Error(`Too long: keep files under ${MAX / 1000} KB`);
  const dir = path.join(root, 'notes');
  fs.mkdirSync(dir, {recursive: true});
  let file = path.join(dir, noteName(name));
  if (fs.existsSync(file) && !overwrite) {
    const {name: stem, ext} = path.parse(file);
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${stem}-${i}${ext}`);
  }
  fs.writeFileSync(file, text);
  return file;
}

// root: the project folder (or the Space's library folder when no project is open). by: who saved it, shown in the Library.
export function saveTools({root, by, onSaved = () => {}}) {
  return [
    tool('save_preset', 'Save a reusable brief, format or template to the user\'s Library (My styles) as a one-click preset. The user can attach it with @ in any project, or click it in the Library. Use it whenever the user asks to save, keep or reuse a format, brief, template or recipe. Saving the same title again replaces the earlier version.', {
      title: z.string().min(2).max(80).describe('Short name, e.g. "Team intro reel"'),
      brief: z.string().min(20).max(60000).describe('The complete, paste-ready brief: everything an agent needs to recreate the format with new content. Mark the parts to swap like [NAME], [ROLE], [FRAMES].'),
      summary: z.string().max(300).optional().describe('One sentence: what this preset makes'),
      format: z.string().max(120).optional().describe('e.g. "9:16, 20-30s, one card per person"'),
    }, safe(async ({title, brief, summary, format}) => {
      const {item, replaced} = savePreset({title, brief, summary, format, by});
      onSaved({kind: 'preset', title});
      return {saved: item.title, id: item.id, replaced, where: 'Library → My styles. Attach it with @ in the agent box.'};
    })),
    tool('list_presets', 'The user\'s saved presets and styles (titles and summaries), to reuse one or avoid saving a duplicate.', {}, safe(async () => listSaved())),
    tool('find_presets', 'Search every preset and style: the user\'s saved ones, the ones that ship with the app and the synced prompt library (about 250). Describe the look, mood, format or subject in plain words; returns the best matches ranked, with summaries. Free: search as often as you like, with different words.', {
      query: z.string().min(2).describe('e.g. "bold kinetic type launch reel, energetic, 9:16"'),
      limit: z.number().int().min(1).max(20).optional(),
      source: z.enum(['saved', 'shipped', 'library']).optional().describe('Only the user\'s own (saved), the built-in ones (shipped) or the synced library'),
    }, safe(async ({query, limit = 8, source}) => findPresets(query, {limit, source}))),
    tool('read_preset', 'The full text of any preset or style (saved, shipped or library), by its exact title.', {title: z.string()}, safe(async ({title}) => {
      const r = readPreset(title);
      if (!r) throw new Error(`No preset called "${title}"; use find_presets`);
      return {title: r.title, source: r.source, brief: r.prompt, format: r.format || undefined, categories: r.categories};
    })),
    tool('save_file', 'Write a text file (spec, script, shot list, captions, notes) into the project\'s notes/ folder so the user can open it. Markdown by default; .txt .json .csv .srt .vtt also allowed. An existing name gets a number added unless overwrite is true.', {
      name: z.string().min(1).max(80).describe('File name, e.g. "intro-format.md"'),
      content: z.string().min(1),
      overwrite: z.boolean().optional(),
    }, safe(async ({name, content, overwrite}) => {
      const file = writeNote(root, name, content, {overwrite});
      onSaved({kind: 'file', file});
      return {saved: path.relative(root, file), path: file};
    })),
  ];
}

export const SAVE_TOOLS = ['save_preset', 'list_presets', 'read_preset', 'save_file'];
