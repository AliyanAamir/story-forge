// Keyframes and speed ramps on clips: the maths, shared by the timeline (validation, trims, splits), the composer
// (what HyperFrames is told to play) and footage layers. template/kit/timeline-runtime.js carries the same keyframe
// sampling for the browser: keep the two in step.
//
// Keyframes: clip.keys = [{at, x?, y?, scale?, rotate?, opacity?, blur?, ease?}], `at` in frames from the clip start.
// Each property runs on its own through the keys that name it: held before its first key and after its last, eased
// between two keys by the ease of the key it arrives at. Values sit on top of the clip's own placement: x and y are
// px offsets, scale and opacity multiply, rotate is degrees, blur is px.
//
// Speed ramp: clip.ramp = [[frame, rate], ...] from the clip start, straight lines between points, held before the
// first and after the last. The clip keeps its length on the timeline; the ramp changes how much source it plays.
// clip.speed always holds the ramp's average, so everything that only needs the total keeps working.

export const KEY_PROPS = {x: 0, y: 0, scale: 1, rotate: 0, opacity: 1, blur: 0};
export const KEY_EASES = ['linear', 'in', 'out', 'inOut', 'expo', 'back', 'hold'];
export const KEY_LIMITS = {x: [-8000, 8000], y: [-8000, 8000], scale: [0.05, 20], rotate: [-1440, 1440], opacity: [0, 1], blur: [0, 200]};
export const RAMP_RANGE = [0.1, 8];
export const RAMP_PRESETS = {
  'slow-in': [[0, 0.4], [0.5, 0.4], [1, 1.6]],
  'slow-out': [[0, 1.6], [0.5, 0.4], [1, 0.4]],
  hero: [[0, 1], [0.25, 1.6], [0.5, 0.25], [0.75, 1.6], [1, 1]],
  bullet: [[0, 3], [0.4, 3], [0.5, 0.15], [0.6, 3], [1, 3]],
  montage: [[0, 0.9], [0.15, 0.3], [0.5, 2.5], [0.85, 0.3], [1, 0.9]],
  'flash-in': [[0, 0.3], [0.6, 0.6], [1, 5]],
  'flash-out': [[0, 5], [0.4, 0.6], [1, 0.3]],
  'slowmo-middle': [[0, 1], [0.3, 0.35], [0.7, 0.35], [1, 1]],
};

export const EASE = {
  linear: (t) => t,
  in: (t) => t * t * t,
  out: (t) => 1 - Math.pow(1 - t, 3),
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  expo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  back: (t) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2),
  hold: (t) => (t >= 1 ? 1 : 0),
};

// One property at a clip-local frame (null when no key names it).
export function keyedProp(keys, prop, local) {
  let a = null, b = null;
  for (const k of keys ?? []) {
    if (k[prop] == null) continue;
    if (k.at <= local) a = k;
    else {
      b = k;
      break;
    }
  }
  if (!a && !b) return null;
  if (!a) return b[prop];
  if (!b) return a[prop];
  const t = (local - a.at) / (b.at - a.at);
  return a[prop] + (b[prop] - a[prop]) * (EASE[b.ease] ?? EASE.inOut)(t);
}

// Every property at a clip-local frame, defaults where nothing is keyed.
export function keyedAt(keys, local) {
  const out = {};
  for (const p of Object.keys(KEY_PROPS)) out[p] = keyedProp(keys, p, local) ?? KEY_PROPS[p];
  return out;
}

// Keys after the clip start moved by `delta` frames and the clip became `duration` long: what is cut off is replaced
// by one key at the new edge holding the values the motion had there, so the picture does not jump.
export function shiftKeys(keys, delta, duration) {
  if (!keys?.length) return keys;
  const props = Object.keys(KEY_PROPS).filter((p) => keys.some((k) => k[p] != null));
  const edge = (local) => Object.fromEntries(props.map((p) => [p, +keyedProp(keys, p, local).toFixed(4)]));
  const inside = keys.filter((k) => k.at > delta && k.at < delta + duration).map((k) => ({...k, at: k.at - delta}));
  const out = [];
  if (keys.some((k) => k.at <= delta)) out.push({at: 0, ...edge(delta)});
  out.push(...inside);
  if (keys.some((k) => k.at >= delta + duration)) {
    const next = keys.find((k) => k.at >= delta + duration);
    out.push({at: duration, ...edge(delta + duration), ...(next.ease && {ease: next.ease})});
  }
  // a single key left holding the defaults animates nothing
  const moving = out.some((k) => props.some((p) => k[p] != null && Math.abs(k[p] - KEY_PROPS[p]) > 1e-6));
  return moving ? out : undefined;
}

// ---- speed ramps ----
const pointsOf = (c) => (Array.isArray(c.ramp) && c.ramp.length ? c.ramp : null);

// Speed multiplier at a clip-local frame.
export function rateAt(c, local) {
  const pts = pointsOf(c);
  if (!pts) return c.speed ?? 1;
  if (local <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [f0, r0] = pts[i - 1], [f1, r1] = pts[i];
    if (local <= f1) return f1 === f0 ? r1 : r0 + ((r1 - r0) * (local - f0)) / (f1 - f0);
  }
  return pts[pts.length - 1][1];
}

// Source frames played by clip-local frame `local` (the area under the ramp). Negative before the clip start.
export function sourceFrames(c, local) {
  const pts = pointsOf(c);
  if (!pts) return local * (c.speed ?? 1);
  if (local <= pts[0][0]) return local * pts[0][1];
  let sum = pts[0][0] * pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [f0, r0] = pts[i - 1], [f1] = pts[i];
    if (local <= f1) return sum + ((r0 + rateAt(c, local)) / 2) * (local - f0);
    sum += ((r0 + pts[i][1]) / 2) * (f1 - f0);
  }
  const last = pts[pts.length - 1];
  return sum + (local - last[0]) * last[1];
}

export const rampAverage = (ramp, duration) => +(sourceFrames({ramp}, duration) / Math.max(1, duration)).toFixed(4);

// The ramp as seen from `from` frames into the clip, for `frames` frames (either may reach past the clip's ends).
export function rampFrom(c, from, frames) {
  const pts = pointsOf(c);
  if (!pts) return null;
  const out = [[0, +rateAt(c, from).toFixed(4)]];
  for (const [f, r] of pts) if (f > from && f < from + frames) out.push([f - from, r]);
  out.push([frames, +rateAt(c, from + frames).toFixed(4)]);
  return out;
}

// A ramp scaled so the clip plays `average` times its length in source frames: the cut around it does not move.
export function normaliseRamp(ramp, duration, average) {
  const now = sourceFrames({ramp}, duration) / Math.max(1, duration);
  const k = average / now;
  return ramp.map(([f, r]) => [f, +Math.min(RAMP_RANGE[1], Math.max(RAMP_RANGE[0], r * k)).toFixed(4)]);
}

export function presetRamp(name, duration) {
  const p = RAMP_PRESETS[name];
  if (!p) throw new Error(`No speed ramp called ${name}. Use one of ${Object.keys(RAMP_PRESETS).join(', ')}`);
  return p.map(([u, r]) => [Math.round(u * duration), r]).filter((pt, i, all) => i === 0 || pt[0] > all[i - 1][0]);
}

// How one <video> plays `frames` frames of a clip starting `from` frames into it: where in the source it starts
// (frames) and the HyperFrames attributes that set its speed (a constant rate, or the ramp as a rate lane).
export function playback(c, from, frames, fps, lanes = []) {
  const mediaStart = (c.trimBefore ?? 0) + sourceFrames(c, from);
  const ramp = rampFrom(c, from, frames);
  const sec = (f) => +(f / fps).toFixed(6);
  if (!ramp) return {mediaStart, rate: c.speed ?? 1, lanes};
  return {mediaStart, rate: 1, lanes: [...lanes, {target: 'rate', points: ramp.map(([f, v]) => ({t: sec(f), v}))}]};
}

// A camera that follows the speaker's look: when they glance or turn, the frame drifts the way they look, so the
// viewer's eye is taken there too. look = [x, y] from -1 to 1 (right and down are positive, [0, 0] = at the lens,
// which becomes a slow push in). The move starts at `at` (the frame the eyes go) and takes `frames`; with `back` the
// camera returns over that many frames at the end of the clip. Returns keyframes, so the move stays editable.
export const LOOKS = {left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1], 'up-left': [-0.8, -0.6], 'up-right': [0.8, -0.6], 'down-left': [-0.8, 0.6], 'down-right': [0.8, 0.6], camera: [0, 0]};
export function gazeKeys({look = [1, 0], duration, width = 1080, height = 1920, at = 0, frames, amount = 0.07, back = 0}) {
  const [gx, gy] = look;
  const start = Math.max(0, Math.min(duration - 2, Math.round(at)));
  const end = Math.min(duration - (back ? back + 1 : 0), start + Math.max(2, Math.round(frames ?? Math.min(duration - start, 36))));
  const lens = !gx && !gy;
  // the picture slides opposite to the camera; the zoom always leaves more margin than the slide uses
  const x = Math.round(-gx * amount * width), y = Math.round(-gy * amount * height * 0.6);
  const scale = +(1 + (lens ? amount * 1.6 : amount * 2.4)).toFixed(3), rest = lens ? 1 : +(1 + amount * 0.5).toFixed(3);
  const rotate = +(gx * amount * 14).toFixed(2);
  const keys = [{at: 0, x: 0, y: 0, scale: rest, rotate: 0}];
  if (start > 0) keys.push({at: start, x: 0, y: 0, scale: rest, rotate: 0});
  keys.push({at: end, x, y, scale, rotate, ease: lens ? 'inOut' : 'out'});
  if (back && duration - 1 > end + 1) {
    if (duration - 1 - back > end) keys.push({at: duration - 1 - back, x, y, scale, rotate});
    keys.push({at: duration - 1, x: 0, y: 0, scale: rest, rotate: 0, ease: 'inOut'});
  }
  return keys.filter((k, i, all) => i === 0 || k.at > all[i - 1].at);
}

// A slow, steady slide across a shot: the picture is held slightly large and travels at one speed for the whole
// clip (linear, so it reads as a camera on a slider, not an eased move). direction is the way the CAMERA travels.
export const PANS = {left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1]};
export function panKeys({direction = 'right', duration, width = 1080, height = 1920, amount = 0.08, push = 0}) {
  const [gx, gy] = PANS[direction] ?? PANS.right;
  const x = Math.round(gx * amount * width), y = Math.round(gy * amount * height);
  const scale = +(1 + amount * 2.2).toFixed(3);
  return [
    {at: 0, x, y, scale, rotate: 0},
    {at: Math.max(1, duration - 1), x: -x, y: -y, scale: +(scale + push).toFixed(3), rotate: 0, ease: 'linear'},
  ];
}

// The camera follows a subject: points are the (smoothed) head centre through the clip as 0-1 of the frame. The
// picture is held at `zoom` (a slow push from a little wider) and slid so the head stays at `target`; the slide is
// limited to the margin the zoom gives, so the frame is always covered. amount < 1 follows only part of the way
// (the subject still moves a little in frame, which reads as a human operator).
export function followKeys({points, duration, width = 1080, height = 1920, zoom = 1.2, target = [0.5, 0.4], amount = 0.85, step = 5}) {
  const at = (f) => {
    let a = points[0], b = points[points.length - 1];
    for (const p of points) { if (p.at <= f) a = p; if (p.at >= f) { b = p; break; } }
    const t = b.at > a.at ? (f - a.at) / (b.at - a.at) : 0;
    return {x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t};
  };
  const every = Math.max(step, Math.ceil(duration / 38));
  const frames = [];
  for (let f = 0; f < duration - 1; f += every) frames.push(f);
  frames.push(duration - 1);
  const from = Math.max(1.02, zoom - 0.07);
  return frames.map((f, i) => {
    const s = +(from + (zoom - from) * (f / Math.max(1, duration - 1))).toFixed(3);
    const h = at(f), lim = (v, size) => Math.max(-((s - 1) * size) / 2, Math.min(((s - 1) * size) / 2, v));
    const x = lim(((target[0] - 0.5) - (h.x - 0.5) * s) * width * amount, width), y = lim(((target[1] - 0.5) - (h.y - 0.5) * s) * height * amount, height);
    return {at: f, x: Math.round(x), y: Math.round(y), scale: s, rotate: 0, ...(i && {ease: 'linear'})};
  });
}

// Slow motion that is eased into and out of: for a clip whose file is already slowed to `rate`, a speed ramp that
// starts and ends at real speed (1 / rate on the slowed file) and settles to the slow speed in between.
export function easedSlowRamp(duration, rate, ease = 14) {
  const e = Math.max(2, Math.min(ease, Math.floor(duration / 3))), fast = Math.min(RAMP_RANGE[1], 1 / rate);
  const curve = (t) => 1 + (fast - 1) * (1 - t * t * (3 - 2 * t));
  const pts = [];
  for (let i = 0; i <= 4; i++) pts.push([Math.round((e * i) / 4), +curve(i / 4).toFixed(3)]);
  for (let i = 0; i <= 4; i++) pts.push([duration - e + Math.round((e * i) / 4), +curve(1 - i / 4).toFixed(3)]);
  return pts.filter((p, i, all) => i === 0 || p[0] > all[i - 1][0]);
}
