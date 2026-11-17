// Scout's job, shared by the editor (live agent card) and the Space (no project open).
import fs from 'node:fs';
import path from 'node:path';
import * as P from './project.mjs';
import {scout} from './agent.mjs';
import {addReference} from './library.mjs';

// drive(stream) consumes agent events and resolves with the final {output}; say(text) reports progress.
export async function studyReference({dir, url, file, note, common, say = () => {}, drive}) {
  say(url ? `Fetching the ${P.platformOf(url)} video…` : `Reading ${path.basename(file)}…`);
  const src = file ?? (await P.fetchReference(dir, url));
  const meta = await P.referenceFrames(dir, src);
  say(`Studying ${meta.frames.length} frames…`);
  const r = await drive(scout({...common, frames: meta.frames, meta: {...meta, source: url ?? path.basename(file)}, note}));
  const o = r.output;
  const mid = meta.frames[Math.floor(meta.frames.length / 2)].file;
  return addReference({
    title: o.title,
    prompt: `${o.summary}\n\nFormat: ${o.format}\nPalette: ${o.palette.join(', ')}\n\n${o.direction}`,
    poster: `data:image/jpeg;base64,${fs.readFileSync(mid).toString('base64')}`,
    url: url ?? null,
    platform: url ? P.platformOf(url) : 'Video file',
    palette: o.palette,
    summary: o.summary,
    format: o.format,
    traits: o.traits,
  });
}

// Plain consumer for runs outside a project: returns the done event or throws the error text.
export async function drain(stream) {
  for await (const e of stream) {
    if (e.type === 'done') return e;
    if (e.type === 'error') throw new Error(e.text);
  }
  throw new Error('Scout ended without a result');
}
