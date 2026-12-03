// The app-owned kit inside every project (kit/): the timeline runtime, the scene kit (kit.js, kit.css), GSAP and
// its plugins, and the fonts. Recopied on project open so projects pick up fixes; agents never edit it.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {fontsCss, themeCss, GSAP_PLUGINS} from './compose.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateKit = path.join(appRoot, 'template', 'kit');
const fontsDir = path.join(appRoot, 'assets', 'fonts');
const gsapDist = path.join(appRoot, 'node_modules', 'gsap', 'dist');
// the GSAP builds a scene may load (the free plugins; timing-only, no scroll/drag ones)
export const GSAP_FILES = ['gsap.min.js', ...GSAP_PLUGINS.map((p) => `${p}.min.js`)];

const same = (a, b) => {
  try {
    const sa = fs.statSync(a), sb = fs.statSync(b);
    return sa.size === sb.size && sa.mtimeMs <= sb.mtimeMs;
  } catch {
    return false;
  }
};
const copy = (from, to) => {
  if (same(from, to)) return;
  fs.mkdirSync(path.dirname(to), {recursive: true});
  fs.copyFileSync(from, to);
};
const copyDir = (from, to) => {
  if (!fs.existsSync(from)) return;
  for (const e of fs.readdirSync(from, {withFileTypes: true})) {
    if (e.isDirectory()) copyDir(path.join(from, e.name), path.join(to, e.name));
    else copy(path.join(from, e.name), path.join(to, e.name));
  }
};

export const fontManifest = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(fontsDir, 'manifest.json'), 'utf8'));
  } catch {
    return {};
  }
};

// userFonts: [{name, file: 'fonts/<file>'}] in public/
export function syncKit(dir, userFonts = [], theme = {}) {
  const kit = path.join(dir, 'kit');
  copyDir(templateKit, kit);
  for (const f of GSAP_FILES) copy(path.join(gsapDist, f), path.join(kit, 'gsap', f));
  copyDir(fontsDir, path.join(kit, 'fonts'));
  // WebGL shader transitions (window.HyperShader), loaded only by compositions that use one
  copy(path.join(appRoot, 'node_modules', '@hyperframes', 'shader-transitions', 'dist', 'index.global.js'), path.join(kit, 'hyper-shader.js'));
  const write = (name, body) => {
    const file = path.join(kit, name);
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== body) fs.writeFileSync(file, body);
  };
  write('fonts.css', fontsCss(fontManifest(), userFonts));
  write('theme.css', themeCss(theme));
  return kit;
}
