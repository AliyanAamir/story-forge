// Builds assets/sfx: for every kind, the best few CC0 recordings from Openverse (mostly Freesound),
// trimmed, peak-normalised and with their hit time measured. Run: node scripts/build-sfx-pack.mjs [takes=5]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {KINDS, PACK_DIR, prepareEffect, searchEffects, download} from '../core/sfxlib.mjs';

const TAKES = Number(process.argv[2]) || 5;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfx-pack-'));
fs.mkdirSync(PACK_DIR, {recursive: true});
const manifest = {};
for (const [kind, spec] of Object.entries(KINDS)) {
  const dir = path.join(PACK_DIR, kind);
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  const seen = new Set(), creators = new Map();
  const takes = [];
  for (const q of spec.q) {
    if (takes.length >= TAKES) break;
    let found = [];
    try { found = await searchEffects(q, {max: 20, maxSeconds: spec.dur[1] * 2.5}); } catch (e) { console.log(kind, q, e.message); }
    for (const r of found) {
      if (takes.length >= TAKES) break;
      if (seen.has(r.id) || (creators.get(r.creator) ?? 0) >= 2) continue; // variety: at most 2 per creator
      seen.add(r.id);
      const raw = path.join(tmp, `${r.id}${path.extname(new URL(r.url).pathname) || '.mp3'}`);
      try {
        await download(r.url, raw);
        const file = `${kind}/${takes.length + 1}.mp3`;
        const info = await prepareEffect(raw, path.join(PACK_DIR, file), kind);
        if (!info) continue;
        creators.set(r.creator, (creators.get(r.creator) ?? 0) + 1);
        takes.push({file, ...info, title: r.title, creator: r.creator, source: r.page, license: 'CC0 1.0'});
      } catch (e) {
        console.log('skip', r.title, String(e.message).slice(0, 80));
      }
    }
  }
  manifest[kind] = takes;
  console.log(`${kind}: ${takes.length} takes  ${takes.map((t) => `${t.title} (${t.dur}s)`).join(' | ').slice(0, 220)}`);
}
fs.writeFileSync(path.join(PACK_DIR, 'manifest.json'), JSON.stringify(manifest, null, 1));
fs.writeFileSync(path.join(PACK_DIR, 'CREDITS.md'), `# Sound effects\n\nAll recordings are CC0 1.0 (public domain), found through Openverse. Credit is not required; listed with thanks.\n\n${Object.entries(manifest).map(([k, l]) => `## ${k}\n${l.map((t) => `- ${t.file}: "${t.title}" by ${t.creator} (${t.source})`).join('\n')}`).join('\n\n')}\n`);
fs.rmSync(tmp, {recursive: true, force: true});
