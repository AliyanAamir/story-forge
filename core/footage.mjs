// Footage layers inside scenes. A scene overlay normally only sits on top of the footage; with a footage layer the
// scene holds the picture itself and can mask, warp, stack or hand it over like any other element:
//   <div id="hook-room" data-sf-footage="under"></div>     the footage playing under the scene
//   <div id="hook-me" data-sf-footage="subject"></div>     the same footage with its background cut away
//   <div id="wipe-a" data-sf-footage="out"></div>          the shot before the cut the scene sits on, running on
//   <div id="wipe-b" data-sf-footage="in"></div>           the shot after that cut, already running
// The scene file keeps the empty placeholder. Whenever the composition is written (core/compose.mjs) each one is
// filled with HyperFrames media clips timed to what the timeline plays under the scene at that moment, so a layer
// stays in sync when the scene or the footage moves. Subject layers use cut-outs made by core/matte.mjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {sourceFrames, playback} from './motionkeys.mjs';

export const FOOTAGE_KINDS = ['under', 'subject', 'out', 'in'];
const PLACEHOLDER = /<(div|span|section|figure)\b([^>]*?\bdata-sf-footage=(["'])([\w-]*)\3[^>]*)>([\s\S]*?)<\/\1>/gi;

const attr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const sec = (frames, fps) => +(frames / fps).toFixed(6);

// The kinds a scene file asks for (empty when it has no footage layers).
export function footageKinds(src) {
  const out = new Set();
  for (const m of String(src ?? '').matchAll(PLACEHOLDER)) out.add(m[4]);
  return [...out];
}

// What is wrong with a scene's footage placeholders, each with its fix (for checkScene).
export function checkFootage(src) {
  const out = [];
  for (const m of String(src ?? '').matchAll(PLACEHOLDER)) {
    if (!FOOTAGE_KINDS.includes(m[4])) out.push(`data-sf-footage="${m[4]}" is not a footage layer. Fix: use one of ${FOOTAGE_KINDS.join(', ')}.`);
    else if (m[5].trim()) out.push(`The data-sf-footage="${m[4]}" element must be empty: the app fills it with the footage. Fix: move its children to a sibling element.`);
    if (!/\bid=["'][\w-]+["']/.test(m[2])) out.push(`The data-sf-footage="${m[4]}" element needs an id (animate and style it by that id).`);
  }
  if (/<video[^>]*data-sf-footage|<img[^>]*data-sf-footage/i.test(src)) out.push('data-sf-footage goes on an empty <div>, not on <video> or <img>: the app puts the media inside it.');
  return out;
}

// The cut-out's file for one source range: the same clip, trim, length and speed always give the same name, so a
// cut-out made once is found again wherever that range plays (scenes' subject layers are looked up by it).
export function matteName(clip, fps, subject = 'person') {
  const key = crypto.createHash('sha1').update(JSON.stringify([clip.src, clip.trimBefore ?? 0, clip.duration, clip.speed ?? 1, fps, subject])).digest('hex').slice(0, 12);
  return {key, name: `${path.basename(clip.src).replace(/\.\w+$/, '')}-subject-${key}.webm`};
}

const isBase = (c) => (c.type === 'video' || c.type === 'image') && !c.alpha && c.matteOf == null && c.src;

// The footage showing under a scene clip, as timeline spans [{clip, from, to}] in order: on every frame the top-most
// picture clip on a track below the scene.
export function footageSpans(project, scene) {
  const order = project.tracks.map((t) => t.id);
  const at = order.indexOf(scene.track);
  const s0 = scene.start, s1 = scene.start + scene.duration;
  const hidden = new Set(project.tracks.filter((t) => t.hidden).map((t) => t.id));
  const below = project.clips
    .filter((c) => isBase(c) && !hidden.has(c.track) && order.indexOf(c.track) > at && c.start < s1 && s0 < c.start + c.duration)
    .sort((a, b) => order.indexOf(a.track) - order.indexOf(b.track) || a.start - b.start);
  let free = [[s0, s1]];
  const spans = [];
  for (const c of below) {
    const next = [];
    for (const [a, b] of free) {
      const from = Math.max(a, c.start), to = Math.min(b, c.start + c.duration);
      if (to <= from) {
        next.push([a, b]);
        continue;
      }
      spans.push({clip: c, from, to});
      if (a < from) next.push([a, from]);
      if (to < b) next.push([to, b]);
    }
    free = next;
  }
  return spans.sort((x, y) => x.from - y.from);
}

// The source range one span plays, as the clip core/matte.mjs cuts the subject out of.
export function subjectClip(span) {
  const c = span.clip, speed = c.speed ?? 1;
  return {type: 'video', src: c.src, trimBefore: Math.round((c.trimBefore ?? 0) + sourceFrames(c, span.from - c.start)), duration: span.to - span.from, speed};
}

// The cut the scene sits on: the first change of footage inside its window (null when it covers one shot only).
export function footageCut(project, scene) {
  const spans = footageSpans(project, scene);
  for (let i = 1; i < spans.length; i++) if (spans[i].clip.id !== spans[i - 1].clip.id) return {frame: spans[i].from, out: spans[i - 1].clip, in: spans[i].clip};
  return null;
}

// Cut-outs a scene's subject layers still need: [{span, clip}] with clip ready for matteClip.
export function missingSubjects(dir, project, scene, src) {
  if (!footageKinds(src).includes('subject')) return [];
  return footageSpans(project, scene)
    .filter((s) => s.clip.type === 'video' && !s.clip.ramp)
    .map((span) => ({span, clip: subjectClip(span)}))
    .filter(({clip}) => !fs.existsSync(path.join(dir, 'public', 'media', matteName(clip, project.fps).name)));
}

// One media element. A video that would start before its source does, or run past its end, shows a still there.
function element(dir, project, id, c, {from, frames, source, src, speed = c.speed ?? 1, still, lanes = []}, opts) {
  const fps = project.fps;
  const move = `transform:translate(${c.x ?? 0}px,${c.y ?? 0}px) scale(${c.scale ?? 1})`;
  const style = `style="object-fit:${c.fit ?? 'contain'};${(c.x || c.y || (c.scale ?? 1) !== 1) ? move : ''}"`;
  const timed = `data-start="${sec(from, fps)}" data-duration="${sec(frames, fps)}"`;
  if (c.type === 'image' || still) return `<img id="${id}" class="clip" src="${attr(still ?? `public/${c.src}`)}" ${timed} ${style}>`;
  return `<video id="${id}" class="clip" src="public/${attr(src ?? c.src)}" ${timed} data-media-start="${sec(source, fps)}"${speed !== 1 ? ` data-playback-rate="${speed}"` : ''}${lanes.length ? ` data-automation="${attr(JSON.stringify({version: 1, lanes}))}"` : ''} muted playsinline ${style}></video>`;
}

function freeze(dir, src, seconds, extract) {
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

// One shot held through the scene's whole window (the two sides of a transition): its source runs on past the cut
// where there is more of it, and a still of its nearest frame fills what the source cannot.
function through(dir, project, scene, c, id, opts) {
  if (c.type === 'image') return element(dir, project, id, c, {from: 0, frames: scene.duration}, opts);
  const fps = project.fps, speed = c.speed ?? 1;
  const t0 = c.trimBefore ?? 0;
  const source = (f) => t0 + sourceFrames(c, f - c.start); // source frame at timeline frame f
  const end = c.sourceDuration ?? source(c.start + c.duration);
  // the part of the window the source can play
  let a = scene.start, b = scene.start + scene.duration;
  while (a < b && source(a) < 0) a++;
  while (b > a && source(b) > end) b--;
  const out = [];
  if (a > scene.start) {
    const still = freeze(dir, c.src, Math.max(0, source(a)) / fps, opts.extract);
    if (still) out.push(element(dir, project, `${id}-a`, c, {from: 0, frames: a - scene.start, still}, opts));
  }
  if (b > a) {
    const pb = playback(c, a - c.start, b - a, fps);
    out.push(element(dir, project, id, c, {from: a - scene.start, frames: b - a, source: Math.max(0, pb.mediaStart), speed: pb.rate, lanes: pb.lanes}, opts));
  }
  if (b < scene.start + scene.duration) {
    const still = freeze(dir, c.src, Math.max(0, source(b) - speed) / fps, opts.extract);
    if (still) out.push(element(dir, project, `${id}-b`, c, {from: Math.max(0, b - scene.start), frames: scene.start + scene.duration - Math.max(a, b), still}, opts));
  }
  return out.join('');
}

// The scene file with its footage placeholders filled for where the scene clip sits now.
// Returns {html, missing: ['subject: no cut-out for 12-40', ...]}.
export function fillFootage(dir, project, scene, src, opts = {}) {
  const fps = project.fps;
  const spans = footageSpans(project, scene);
  const cut = footageCut(project, scene);
  const missing = [];
  let n = 0;
  const html = src.replace(PLACEHOLDER, (all, tag, attrs, q, kind) => {
    const base = `${String(scene.scene).toLowerCase()}-ft${n++}`;
    let inner = '';
    if (kind === 'under') inner = spans.map((s, i) => {
      const pb = playback(s.clip, s.from - s.clip.start, s.to - s.from, fps);
      return element(dir, project, `${base}-${i}`, s.clip, {from: s.from - scene.start, frames: s.to - s.from, source: pb.mediaStart, speed: pb.rate, lanes: pb.lanes}, opts);
    }).join('');
    else if (kind === 'subject') {
      inner = spans.map((s, i) => {
        if (s.clip.type !== 'video') return '';
        if (s.clip.ramp) {
          missing.push(`subject: the footage at frames ${s.from}-${s.to} is speed-ramped and cannot be cut out`);
          return '';
        }
        const name = matteName(subjectClip(s), fps).name;
        if (!fs.existsSync(path.join(dir, 'public', 'media', name))) {
          missing.push(`subject: no cut-out yet for frames ${s.from}-${s.to}`);
          return '';
        }
        // the cut-out holds one frame per timeline frame of its span, so it plays at speed 1 from its start
        return element(dir, project, `${base}-${i}`, s.clip, {from: s.from - scene.start, frames: s.to - s.from, source: 0, src: `media/${name}`, speed: 1}, opts);
      }).join('');
    } else if (kind === 'out' || kind === 'in') {
      const c = cut ? cut[kind] : spans[kind === 'out' ? 0 : spans.length - 1]?.clip;
      if (!cut) missing.push(`${kind}: the scene does not sit on a cut between two shots`);
      if (c) inner = through(dir, project, scene, c, base, opts);
    }
    if (!inner && kind === 'under') missing.push('under: no footage under the scene');
    return `<${tag}${attrs}>${inner}</${tag}>`;
  });
  return {html, missing};
}

// Writes the filled copy the composition mounts and returns its path relative to the project, or null when the
// scene has no footage layers (then the scene file itself is mounted). The name carries a hash of the content, so
// the composition changes (and the preview reloads) exactly when a layer's timing does.
export function writeFilledScene(dir, project, scene, opts = {}) {
  const file = path.join(dir, 'scenes', `${scene.scene}.html`);
  const src = fs.readFileSync(file, 'utf8');
  if (!footageKinds(src).length) return null;
  const {html, missing} = fillFootage(dir, project, scene, src, opts);
  const hash = crypto.createHash('sha1').update(html).digest('hex').slice(0, 10);
  // in kit/ (app-owned and git-ignored): HyperFrames does not mount compositions from hidden folders like .cache
  const outDir = path.join(dir, 'kit', 'filled');
  const name = `${scene.scene}-${hash}.html`;
  fs.mkdirSync(outDir, {recursive: true});
  for (const f of fs.readdirSync(outDir)) if (f.startsWith(`${scene.scene}-`) && f !== name && /^-[0-9a-f]{10}\.html$/.test(f.slice(scene.scene.length))) fs.rmSync(path.join(outDir, f), {force: true});
  if (!fs.existsSync(path.join(outDir, name))) fs.writeFileSync(path.join(outDir, name), html);
  return {src: `kit/filled/${name}`, missing};
}
