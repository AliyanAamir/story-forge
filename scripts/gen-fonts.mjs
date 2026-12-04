// Downloads the curated fonts (core/fonts.mjs) as latin woff2 files into assets/fonts, once, and writes
// assets/fonts/manifest.json. Projects use these files through @font-face (template/kit/fonts.css is generated
// per project by core/compose.mjs), so a render never fetches a font from the network.
// The URLs come from Google Fonts' CSS API (one request per family, all weights).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {FONTS, ITALICS} from '../core/fonts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'assets', 'fonts');
const manifestFile = path.join(outDir, 'manifest.json');
// a modern browser user agent makes the CSS API answer with woff2
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
export const fontId = (f) => f.replace(/\s+/g, '');

// the italic cuts of a family (the accent words in captions): one request, whatever weights exist
async function italics(family) {
  const name = encodeURIComponent(family).replace(/%20/g, '+');
  let res = await fetch(`https://fonts.googleapis.com/css2?family=${name}:ital,wght@1,400;1,500;1,600;1,700&display=block`, {headers: {'User-Agent': UA}});
  if (!res.ok) res = await fetch(`https://fonts.googleapis.com/css2?family=${name}:ital@1&display=block`, {headers: {'User-Agent': UA}});
  if (!res.ok) return [];
  const out = [];
  for (const block of (await res.text()).split('/* ').slice(1)) {
    if (!block.startsWith('latin */') || !/font-style:\s*italic/.test(block)) continue;
    const url = block.match(/url\((https:[^)]+\.woff2)\)/)?.[1];
    if (url) out.push({weight: Number(block.match(/font-weight:\s*(\d+)/)?.[1] ?? 400), url, style: 'italic'});
  }
  return out;
}

async function faces(family) {
  const q = `family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@100;200;300;400;500;600;700;800;900`;
  let res = await fetch(`https://fonts.googleapis.com/css2?${q}&display=block`, {headers: {'User-Agent': UA}});
  // single-weight families reject a weight range
  if (!res.ok) res = await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}&display=block`, {headers: {'User-Agent': UA}});
  if (!res.ok) throw new Error(`${family}: ${res.status}`);
  const css = await res.text();
  // keep only the latin block of each weight
  const out = [];
  for (const block of css.split('/* ').slice(1)) {
    if (!block.startsWith('latin */')) continue;
    const weight = Number(block.match(/font-weight:\s*(\d+)/)?.[1] ?? 400);
    const style = block.match(/font-style:\s*(\w+)/)?.[1] ?? 'normal';
    const url = block.match(/url\((https:[^)]+\.woff2)\)/)?.[1];
    if (url && style === 'normal') out.push({weight, url});
  }
  return out;
}

async function main() {
  fs.mkdirSync(outDir, {recursive: true});
  const manifest = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : {};
  for (const family of FONTS) {
    const wantItalic = ITALICS.includes(family) && !manifest[family]?.some((e) => e.style === 'italic');
    if (manifest[family]?.length && !wantItalic) continue;
    const list = manifest[family]?.length ? await italics(family) : [...(await faces(family)), ...(ITALICS.includes(family) ? await italics(family) : [])];
    const dir = path.join(outDir, fontId(family));
    fs.mkdirSync(dir, {recursive: true});
    const files = new Map();
    const entries = [];
    for (const {weight, url, style} of list) {
      if (!files.has(url)) {
        const name = `${crypto.createHash('sha1').update(url).digest('hex').slice(0, 10)}.woff2`;
        const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
        fs.writeFileSync(path.join(dir, name), buf);
        files.set(url, `${fontId(family)}/${name}`);
      }
      entries.push({weight, file: files.get(url), ...(style && {style})});
    }
    manifest[family] = [...(manifest[family] ?? []), ...entries];
    console.log(`${family}: ${entries.length} weights, ${files.size} files`);
  }
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 1) + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
