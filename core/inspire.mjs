// Scout's job, shared by the editor (live agent card) and the Space (no project open).
// 1. download the link (or read the file), 2. measure it (cuts, flashes, beats, drops, loudness, post metadata),
// 3. Scout reads frames around every cut and drop and writes a scene-by-scene breakdown with a recipe,
// 4. save it to the Library as a style direction the Orchestrator and Director follow, 5. delete the download.
import fs from 'node:fs';
import path from 'node:path';
import * as P from './project.mjs';
import {scout} from './agent.mjs';
import {addReference} from './library.mjs';
import {analyzeReference} from './breakdown.mjs';

// The breakdown as text: this is what travels with the style into every agent's brief.
export function breakdownText(o, m) {
  const s = o.soundtrack;
  const lines = [
    o.summary,
    `Format: ${o.format}`,
    `Palette: ${o.palette.join(', ')}`,
    '',
    o.direction,
    '',
    '## Scout breakdown',
    `Soundtrack: ${s.track !== 'unknown' ? `"${s.track}" by ${s.artist} (${s.confidence}, ${s.how})` : 'track not identified'}. ${s.genre}, ${s.mood}, ${s.bpm || m?.audio?.bpm || '?'} BPM.`,
    s.structure.length ? `Track structure: ${s.structure.map((p) => `${p.part} ${p.start}-${p.end}s`).join(', ')}` : '',
    s.queries.length ? `Free-catalog search queries for a matching track: ${s.queries.join('; ')}` : '',
    o.drops.length ? `Beat drops:\n${o.drops.map((d) => `- ${d.at}s: before: ${d.before}; on the drop: ${d.on}`).join('\n')}` : '',
    `Pacing: ${o.pacing}`,
    m?.cuts ? `Measured: ${m.cuts.length} cuts, average shot ${m.avgShot}s, ${m.onBeat.count}/${m.onBeat.of} cuts on a beat${m.flashes.length ? `, flashes at ${m.flashes.join(', ')}s` : ''}.` : '',
    `Scenes:\n${o.scenes.map((c, i) => `${i + 1}. ${c.start}-${c.end}s | in: ${c.transitionIn} | music: ${c.music} | ${c.shot}${c.effects.length ? ` | effects: ${c.effects.join(', ')}` : ''}${c.text ? ` | text: ${c.text}` : ''}${c.grade ? ` | grade: ${c.grade}` : ''}`).join('\n')}`,
    `Recipe (owner: tool: what):\n${o.recipe.map((r, i) => `${i + 1}. ${r.owner}: ${r.tool}: ${r.do}`).join('\n')}`,
  ];
  return lines.filter((l) => l !== '').join('\n').replace(/\n## /, '\n\n## ');
}

// drive(stream) consumes agent events and resolves with the final {output}; say(text) reports progress.
export async function studyReference({dir, url, file, note, common, say = () => {}, drive, mcp}) {
  say(url ? `Fetching the ${P.platformOf(url)} video…` : `Reading ${path.basename(file)}…`);
  const src = file ?? (await P.fetchReference(dir, url));
  try {
    const meta = await analyzeReference(dir, src, {say});
    say(`Studying ${meta.frames.length} frames around ${meta.cuts.length} cuts${meta.audio.drops.length ? ` and ${meta.audio.drops.length} drops` : ''}…`);
    const r = await drive(scout({...common, ...mcp, frames: meta.frames, meta: {...meta, source: url ?? path.basename(file)}, note}));
    const o = r.output;
    const mid = meta.frames[Math.floor(meta.frames.length / 2)].file;
    return addReference({
      title: o.title,
      prompt: breakdownText(o, meta),
      poster: `data:image/jpeg;base64,${fs.readFileSync(mid).toString('base64')}`,
      url: url ?? null,
      platform: url ? P.platformOf(url) : 'Video file',
      palette: o.palette,
      summary: o.summary,
      format: o.format,
      traits: o.traits,
      breakdown: {soundtrack: o.soundtrack, drops: o.drops, scenes: o.scenes, pacing: o.pacing, recipe: o.recipe, measured: {cuts: meta.cuts, flashes: meta.flashes, bpm: meta.audio.bpm, drops: meta.audio.drops, duration: meta.duration}},
    });
  } finally {
    // the downloaded video, its metadata and the analysis frames are only needed during the study
    if (!file) P.dropReference(dir, src);
    else fs.rmSync(path.join(dir, '.cache', 'refs', path.basename(src).replace(/\W+/g, '_')), {recursive: true, force: true});
  }
}

// Plain consumer for runs outside a project: returns the done event or throws the error text.
export async function drain(stream) {
  for await (const e of stream) {
    if (e.type === 'done') return e;
    if (e.type === 'error') throw new Error(e.text);
  }
  throw new Error('Scout ended without a result');
}
