// project.json -> index.html: the HyperFrames root composition Storyforge previews and renders.
// project.json stays the source of truth for the cut; index.html is generated (and gitignored) on every change and
// before every render. Each clip becomes a box (plus a box per transition pre/post roll) holding a HyperFrames clip:
// <video>, <img>, a scene host, or a text/captions layer. template/kit/timeline-runtime.js paints the frame-dependent
// part on top (transitions, camera moves, frame treatments, captions, 3D text), from window.__SF.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {writeFilledScene} from './footage.mjs';
import {rateAt, sourceFrames, playback} from './motionkeys.mjs';

// GSAP and its plugins, the icons and the scene kit: loaded once by the root page, shared by every scene
export const GSAP_PLUGINS = ['CustomEase', 'CustomWiggle', 'CustomBounce', 'DrawSVGPlugin', 'MorphSVGPlugin', 'MotionPathPlugin', 'SplitText', 'TextPlugin', 'ScrambleTextPlugin', 'Flip', 'Physics2DPlugin'];
export const KIT_SCRIPTS = ['kit/gsap/gsap.min.js', ...GSAP_PLUGINS.map((p) => `kit/gsap/${p}.min.js`), 'kit/icons.js', 'kit/kit.js'].map((s) => `<script src="${s}"></script>`).join('\n');
export const DEFAULT_THEME = {accent: '#FFD400', accent2: '#FF4D2E', bg: '#111111', surface: '#1C1C1C', text: '#F4F1EA', muted: '#A39F96', font: 'Anton', body: 'Bricolage Grotesque'};
// the project theme as CSS variables (kit/theme.css)
export function themeCss(theme = {}) {
  const t = {...DEFAULT_THEME, ...theme};
  const fam = (f) => `'${String(f).replace(/['"\\]/g, '')}', system-ui, sans-serif`;
  return `:root{--sf-accent:${t.accent};--sf-accent2:${t.accent2};--sf-bg:${t.bg};--sf-surface:${t.surface};--sf-text:${t.text};--sf-muted:${t.muted};--sf-display:${fam(t.font)};--sf-sans:${fam(t.body)};--sf-mono:'JetBrains Mono', ui-monospace, monospace;--sf-serif:'Instrument Serif', Georgia, serif}\n`;
}

// HyperFrames' WebGL shader transitions (@hyperframes/shader-transitions), used on the timeline as
// transitionIn.type 'shader:<name>'. Both clips stay on screen through the transition window and HyperShader blends
// them on the GPU (in the preview, and in the producer's own pipeline when rendering).
export const SHADERS = ['domain-warp', 'ridged-burn', 'whip-pan', 'sdf-iris', 'ripple-waves', 'gravitational-lens', 'cinematic-zoom', 'chromatic-split', 'glitch', 'swirl-vortex', 'thermal-distortion', 'flash-through-white', 'cross-warp-morph', 'light-leak'];
export const shaderOf = (t) => (t && typeof t.type === 'string' && t.type.startsWith('shader:') && SHADERS.includes(t.type.slice(7)) ? t.type.slice(7) : null);

export const projectFrames = (p) => Math.max(1, ...(p.clips ?? []).map((c) => c.start + c.duration));
const attr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const sec = (frames, fps) => +(frames / fps).toFixed(6);
const safeId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '_');
// a JSON literal that is safe inside <script>
const LS = new RegExp(String.fromCharCode(0x2028), 'g');
const PS = new RegExp(String.fromCharCode(0x2029), 'g');
const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(LS, '\\u2028').replace(PS, '\\u2029');

// Which clips cross-transition with their neighbour, and how far each one rolls past its cut (ported from TrackView).
export function planTrack(track, clips) {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  const prevOf = (c) => sorted.find((x) => x.id !== c.id && x.start + x.duration === c.start);
  const fxIn = (c) => (track.kind === 'video' && c.transitionIn && c.type !== 'captions' && prevOf(c) ? {type: c.transitionIn.type, frames: c.transitionIn.frames, cut: c.start} : undefined);
  return sorted.map((c) => {
    const tin = fxIn(c);
    const next = sorted.find((x) => x.start === c.start + c.duration && x.id !== c.id);
    const tout = next ? fxIn(next) : undefined;
    return {c, tin, tout, pre: tin ? Math.floor(tin.frames / 2) : 0, post: tout ? tout.frames - Math.floor(tout.frames / 2) : 0};
  });
}

// A still of one source frame (a transition roll past the end or before the start of the media), cached.
// extract(src, seconds, out) is supplied by the caller (ffmpeg); without it rolls that need a still are skipped.
function freezeFile(dir, src, seconds, extract) {
  if (!extract) return null;
  const key = crypto.createHash('sha1').update(`${src}@${seconds.toFixed(4)}`).digest('hex').slice(0, 12);
  const rel = `.cache/freeze/${key}.jpg`;
  const file = path.join(dir, rel);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    extract(path.join(dir, 'public', src), seconds, file);
  }
  return fs.existsSync(file) ? rel : null;
}

const sceneFile = (dir, name) => path.join(dir, 'scenes', `${name}.html`);
export const sceneExists = (dir, name) => !!name && fs.existsSync(sceneFile(dir, name));

// The media element of one box. Returns '' when the box has nothing to show.
function media(dir, p, t, c, role, roll, from, frames, opts, mounted, lead = 0) {
  const fps = p.fps;
  const fit = c.fit ?? 'contain';
  const box = `style="position:absolute;inset:0;width:100%;height:100%;object-fit:${fit}"`;
  const timed = `data-start="${sec(from, fps)}" data-duration="${sec(frames, fps)}"`;
  const mid = `m-${safeId(c.id)}-${role}`;
  if (c.type === 'video') {
    // a speed-ramped clip plays its ramp as a HyperFrames rate lane; its transition rolls run at the speed of the
    // edge they extend
    const speed = !c.ramp ? c.speed ?? 1 : role === 'pre' ? rateAt(c, 0) : role === 'post' ? rateAt(c, c.duration) : 1;
    const t0 = c.trimBefore ?? 0;
    const ramp = c.ramp && role === 'main' ? playback(c, -lead, frames, fps) : null;
    // a main box that opens early for a shader transition starts that much earlier in the source
    let mediaStart = ramp ? Math.max(0, ramp.mediaStart) : role === 'main' && lead ? Math.max(0, t0 - lead * speed) : t0;
    let still = null;
    if (role === 'pre') {
      mediaStart = t0 - roll * speed;
      if (mediaStart < 0) still = freezeFile(dir, c.src, t0 / fps, opts.extract);
    } else if (role === 'post') {
      mediaStart = t0 + sourceFrames(c, c.duration);
      if (c.sourceDuration && mediaStart + roll * speed > c.sourceDuration) still = freezeFile(dir, c.src, (t0 + Math.max(0, c.duration - 1) * speed) / fps, opts.extract);
    }
    if (still) return `<img id="${mid}" class="clip" src="${attr(still)}" ${timed} ${box}>`;
    if (role !== 'main' && mediaStart < 0) return '';
    const silent = opts.silent || role !== 'main' || c.alpha || c.muted || t.muted || (c.volume ?? 1) === 0 || p.media?.some((m) => m.src === c.src && m.hasAudio === false);
    const lanes = ramp?.lanes ?? [];
    const sound = silent ? `muted${lanes.length ? ` data-automation="${attr(JSON.stringify({version: 1, lanes}))}"` : ''}` : `data-has-audio="true" ${audioAttrs(c, fps, lanes)}`;
    return `<video id="${mid}" class="clip" src="public/${attr(c.src)}" ${timed} data-media-start="${sec(mediaStart, fps)}"${speed !== 1 ? ` data-playback-rate="${speed}"` : ''} ${sound} playsinline ${box}></video>`;
  }
  if (c.type === 'image') return `<img id="${mid}" class="clip" src="public/${attr(c.src)}" ${timed} ${box}>`;
  if (c.type === 'text' || c.type === 'captions') return `<div id="${mid}" class="clip sf-${c.type}" ${timed} style="position:absolute;inset:0"></div>`;
  if (c.type === 'scene') {
    // a scene file is mounted once (its host id, root id and timeline key are all the scene's name)
    if (!sceneExists(dir, c.scene) || mounted.has(c.scene) || c.needsRebuild) {
      const legacy = !!c.scene && fs.existsSync(path.join(dir, 'legacy', 'scenes', `${c.scene}.tsx`));
      const label = c.needsRebuild ? `${c.scene}: needs rebuild` : mounted.has(c.scene) ? `${c.scene} (used twice)` : legacy ? `${c.scene}: made with the old engine. Convert it to show it here.` : `Building ${c.scene ?? 'scene'}…`;
      return opts.placeholders ? `<div id="${mid}" class="clip sf-placeholder" ${timed}><span>${attr(label)}</span></div>` : '';
    }
    mounted.add(c.scene);
    // this clip's own values for the scene's variables (colours, copy, numbers the scene declares)
    const vars = c.vars && Object.keys(c.vars).length ? ` data-variable-values="${attr(JSON.stringify(c.vars))}"` : '';
    // a scene with footage layers is mounted from a copy whose layers are filled for where the clip sits now
    const filled = writeFilledScene(dir, p, c, opts);
    return `<div id="${attr(c.scene)}" data-composition-id="${attr(c.scene)}" data-composition-src="${attr(filled ? filled.src : `scenes/${c.scene}.html`)}"${vars} ${timed} data-width="${p.width}" data-height="${p.height}" data-track-kind="graphics" style="position:absolute;inset:0"></div>`;
  }
  return '';
}

function audioAttrs(c, fps, lanes = []) {
  const out = [];
  const keys = c.volumeKeys;
  const vol = c.volume ?? 1;
  if (keys?.length) {
    // the lane carries the whole gain (clip volume included), so data-volume stays 1
    const lane = {target: 'volume', points: keys.map(([f, g]) => ({t: sec(f, fps), v: +(vol * g).toFixed(4)}))};
    out.push(`data-volume="1"`, `data-automation="${attr(JSON.stringify({version: 1, lanes: [lane, ...lanes]}))}"`);
  } else {
    out.push(`data-volume="${vol}"`);
    if (lanes.length) out.push(`data-automation="${attr(JSON.stringify({version: 1, lanes}))}"`);
  }
  if (c.fadeIn) out.push(`data-fade-in="${sec(c.fadeIn, fps)}"`);
  if (c.fadeOut) out.push(`data-fade-out="${sec(c.fadeOut, fps)}"`);
  return out.join(' ');
}

// fonts.css for the project: every curated font (files under kit/fonts) and the user's own (public/fonts)
export function fontsCss(manifest, userFonts = []) {
  const faces = [];
  for (const [family, list] of Object.entries(manifest)) for (const {weight, file, style} of list) faces.push(`@font-face{font-family:"${family}";font-weight:${weight};font-style:${style ?? 'normal'};font-display:block;src:url("fonts/${file}") format("woff2")}`);
  for (const f of userFonts) faces.push(`@font-face{font-family:"${f.name}";font-display:block;src:url("../public/${f.file}")}`);
  return faces.join('\n') + '\n';
}

// opts: {extract(srcFile, seconds, outFile), placeholders (preview shows "Building…" for missing scenes)}
export function composeProject(dir, project, opts = {}) {
  const p = project;
  const fps = p.fps;
  const frames = projectFrames(p);
  const mounted = new Set();
  const boxes = [];
  const layers = [];
  const audio = [];
  const shaderPairs = [];
  const order = [...p.tracks].reverse();
  order.forEach((t, z) => {
    if (t.hidden) return;
    const clips = p.clips.filter((c) => c.track === t.id);
    if (t.kind === 'audio') {
      if (opts.silent) return; // the picture alone: the sound is mixed apart (core/render.mjs)
      for (const c of clips) {
        if (c.type !== 'audio' || t.muted || (c.volume ?? 1) === 0 && !c.volumeKeys?.length) continue;
        const speed = c.speed ?? 1;
        audio.push(`<audio id="a-${safeId(c.id)}" class="clip" src="public/${attr(c.src)}" data-start="${sec(c.start, fps)}" data-duration="${sec(c.duration, fps)}" data-media-start="${sec(c.trimBefore ?? 0, fps)}"${speed !== 1 ? ` data-playback-rate="${speed}"` : ''} ${audioAttrs(c, fps)}></audio>`);
      }
      return;
    }
    const html = [];
    const plan = planTrack(t, clips);
    for (const {c, tin} of plan) {
      const sh = shaderOf(tin);
      const prev = sh && plan.find((x) => x.c.start + x.c.duration === c.start && x.c.id !== c.id);
      if (prev) shaderPairs.push({scenes: [`b-${safeId(prev.c.id)}-main`, `b-${safeId(c.id)}-main`], transitions: [{time: sec(Math.max(0, tin.cut - Math.floor(tin.frames / 2)), fps), shader: sh, duration: sec(tin.frames, fps), ease: 'power2.inOut'}]});
    }
    for (const {c, tin, tout, pre, post} of plan) {
      if (c.type === 'audio') continue;
      const rolls = [];
      // a scene cannot be mounted twice, so its rolls widen its own window instead of adding boxes
      if (c.type === 'scene') rolls.push({role: 'main', from: c.start - pre, frames: c.duration + pre + post, roll: 0});
      else if (shaderOf(tin) || shaderOf(tout)) {
        // a shader transition needs both pictures live through its window: the clip's own box opens early / stays late
        const a = shaderOf(tin) ? pre : 0, b = shaderOf(tout) ? post : 0;
        if (!shaderOf(tout) && tout && post > 0) rolls.push({role: 'post', from: c.start + c.duration, frames: post, roll: post});
        if (!shaderOf(tin) && tin && pre > 0) rolls.push({role: 'pre', from: c.start - pre, frames: pre, roll: pre});
        rolls.push({role: 'main', from: c.start - a, frames: c.duration + a + b, roll: 0, lead: a});
      } else {
        if (tout && post > 0) rolls.push({role: 'post', from: c.start + c.duration, frames: post, roll: post});
        if (tin && pre > 0) rolls.push({role: 'pre', from: c.start - pre, frames: pre, roll: pre});
        rolls.push({role: 'main', from: c.start, frames: c.duration, roll: 0});
      }
      for (const r of rolls) {
        const from = Math.max(0, r.from);
        const n = r.frames - (from - r.from);
        if (n <= 0) continue;
        const inner = media(dir, p, t, c, r.role, r.roll, from, n, opts, mounted, r.lead ? r.lead - (from - r.from) : 0);
        if (!inner) continue;
        const id = `b-${safeId(c.id)}-${r.role}`;
        boxes.push({id, clip: c.id, role: r.role, from, frames: n, tin, tout});
        const mark = r.role === 'main' && c.type !== 'text' && c.type !== 'captions' ? ` data-clip-box="${attr(c.id)}"` : '';
        const sceneCls = shaderPairs.some((x) => x.scenes.includes(id)) ? ' scene' : '';
        html.push(`<div id="${id}" class="sf-box${sceneCls}"${mark} style="visibility:hidden"><div class="sf-under"></div><div class="sf-inner">${inner}</div><div class="sf-over"></div></div>`);
      }
    }
    layers.push(`<div class="sf-track" data-track="${attr(t.id)}" style="z-index:${z + 1}">\n${html.join('\n')}\n</div>`);
  });
  const look = p.look ?? {};
  const dur = sec(frames, fps);
  const data = {project: p, boxes, duration: dur};
  const html = `<!doctype html>
<!-- GENERATED by Storyforge from project.json (core/compose.mjs). Do not edit: changes are overwritten. -->
<html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="kit/fonts.css">
<link rel="stylesheet" href="kit/theme.css">
<link rel="stylesheet" href="kit/kit.css">
${KIT_SCRIPTS}
<style>
html,body{margin:0;background:transparent}
#root{position:relative;overflow:hidden;width:${p.width}px;height:${p.height}px}
.sf-track,.sf-box,.sf-under,.sf-inner,.sf-over{position:absolute;inset:0}
.sf-box{overflow:hidden}
.sf-over,.sf-under{pointer-events:none}
.sf-placeholder{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#15161c;color:#8b8fa3;font:36px system-ui;padding:80px;text-align:center}
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${dur}" data-width="${p.width}" data-height="${p.height}">
<div id="sf-bg" style="position:absolute;inset:0;background:#000;z-index:0"></div>
${layers.join('\n')}
${audio.join('\n')}
${look.vignette ? `<div id="sf-vignette" style="position:absolute;inset:0;z-index:${order.length + 2};pointer-events:none;background:radial-gradient(ellipse at center, transparent 45%, rgba(0,0,0,${look.vignette * 0.75}) 100%)"></div>` : ''}
${look.grain ? `<div id="sf-grain" style="position:absolute;inset:0;z-index:${order.length + 3};pointer-events:none;opacity:${look.grain * 0.14};mix-blend-mode:overlay"></div>` : ''}
</div>
<script>window.__SF = ${scriptJson(data)};</script>
<script src="kit/grade.js"></script>
<script src="kit/timeline-runtime.js"></script>
${shaderPairs.length ? `<script src="kit/hyper-shader.js"></script>
<script>
(function () {
  if (!window.HyperShader) return;
  var accent = ${scriptJson((p.theme && p.theme.accent) || DEFAULT_THEME.accent)};
  ${scriptJson(shaderPairs)}.forEach(function (pair) {
    try { window.HyperShader.init({bgColor: '#000000', accentColor: accent, scenes: pair.scenes, transitions: pair.transitions, timeline: window.__timelines.main, compositionId: 'main'}); } catch (e) { console.error('[storyforge] shader transition', e); }
  });
})();
</script>` : ''}
</body>
</html>
`;
  // what needs a reload in the preview (anything that changes the DOM); other edits go through __SF.setProject
  const structureHash = crypto.createHash('sha1').update(html.replace(/<script>window\.__SF = .*<\/script>/, '')).digest('hex').slice(0, 16);
  return {html, structureHash, frames, boxes};
}

export function writeComposition(dir, project, opts) {
  const r = composeProject(dir, project, opts);
  const file = path.join(dir, 'index.html');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== r.html) fs.writeFileSync(file, r.html);
  return r;
}
