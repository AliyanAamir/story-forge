// Pure timeline operations. The UI and the agents' editing tools both go through these,
// so every edit (human or agent) obeys the same rules. All ops return a new project.

export const VISUAL = ['scene', 'video', 'image', 'text', 'captions'];
export const AUDIO = ['audio'];
const trackKindFor = (type) => (AUDIO.includes(type) ? 'audio' : 'video');
const EDITABLE = ['start', 'duration', 'track', 'trimBefore', 'volume', 'opacity', 'scale', 'x', 'y', 'fadeIn', 'fadeOut', 'text', 'fontSize', 'color', 'fontWeight', 'background', 'align', 'muted', 'name', 'brief', 'speed', 'transition', 'fit', 'transitionIn', 'motion', 'motionAmount', 'volumeKeys', 'duck', 'role', 'words', 'captionStyle', 'highlight', 'captionY', 'captionColor', 'captionAccent', 'captionBg', 'captionStroke', 'captionScale', 'src', 'font', 'captionFont', 'alpha', 'matteOf', 'fx', 'textFx'];

export const TRANSITIONS = ['crossfade', 'whip', 'whip-up', 'zoom', 'flash', 'blur', 'glitch', 'push', 'light-leak', 'dip', 'slide', 'slide-up', 'panel'];
// Frame treatments on a clip, timed in frames from the clip start (see template/src/Timeline.tsx).
// impact: anime impact frames; aura: glow around a subject cut-out; blank: the subject as a flat silhouette.
export const FX_TYPES = ['impact', 'aura', 'blank'];
export const IMPACT_STYLES = ['mono', 'invert', 'tint'];
export const TEXT_FX = ['3d-chrome', '3d-gold', '3d-candy', '3d-ice', '3d-accent'];
const HEX = /^#[0-9a-fA-F]{6}$/;
export const MOTIONS = ['none', 'push-in', 'pull-out', 'drift-left', 'drift-right', 'handheld', 'punch'];
export const GRADES = ['none', 'clean', 'warm', 'cool', 'teal-orange', 'moody', 'mono', 'vivid'];

let seq = 0;
export const uid = (p) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;
export const end = (c) => c.start + c.duration;
export const projectDuration = (p) => Math.max(0, ...p.clips.map(end));

export function emptyProject({fps = 30, width = 1920, height = 1080, title = 'Untitled'} = {}) {
  return {
    version: 1,
    title,
    fps,
    width,
    height,
    style: '',
    tracks: [
      {id: 'v2', kind: 'video', name: 'V2'},
      {id: 'v1', kind: 'video', name: 'V1'},
      {id: 'a1', kind: 'audio', name: 'A1'},
    ],
    clips: [],
  };
}

const fail = (msg) => {
  throw new Error(msg);
};
const clone = (p) => structuredClone(p);
const getClip = (p, id) => p.clips.find((c) => c.id === id) ?? fail(`No clip ${id}`);
const getTrack = (p, id) => p.tracks.find((t) => t.id === id) ?? fail(`No track ${id}`);

const overlaps = (p, clip) =>
  p.clips.some((c) => c.id !== clip.id && c.track === clip.track && clip.start < end(c) && c.start < end(clip));

function checkFx(clip) {
  const t = clip.transitionIn;
  if (t != null) {
    if (typeof t !== 'object' || !TRANSITIONS.includes(t.type)) fail(`transitionIn.type must be one of ${TRANSITIONS.join(', ')}`);
    if (!Number.isInteger(t.frames) || t.frames < 2 || t.frames > 60) fail('transitionIn.frames must be a whole number 2-60');
  }
  if (clip.motion != null && !MOTIONS.includes(clip.motion)) fail(`motion must be one of ${MOTIONS.join(', ')}`);
  if (clip.textFx != null && !TEXT_FX.includes(clip.textFx)) fail(`textFx must be one of ${TEXT_FX.join(', ')}`);
  if (clip.fx != null) {
    if (!Array.isArray(clip.fx) || clip.fx.length > 12) fail('fx must be a list of at most 12 treatments');
    for (const f of clip.fx) {
      if (!f || !FX_TYPES.includes(f.type)) fail(`fx type must be one of ${FX_TYPES.join(', ')}`);
      if (!Number.isInteger(f.at) || f.at < 0) fail('fx.at must be a whole frame >= 0 (from the clip start)');
      const max = f.type === 'impact' ? 8 : 90;
      if (!Number.isInteger(f.frames) || f.frames < 1 || f.frames > max) fail(`${f.type} fx.frames must be 1-${max}`);
      if (f.type !== 'impact' && !clip.alpha) fail(`${f.type} works on a subject cut-out clip (alpha); cut the subject out first`);
      if (f.style != null && !IMPACT_STYLES.includes(f.style)) fail(`impact style must be one of ${IMPACT_STYLES.join(', ')}`);
      for (const k of ['color', 'fill', 'bg']) if (f[k] != null && !HEX.test(f[k])) fail(`fx.${k} must be a #rrggbb colour`);
      for (const k of ['strength', 'dim', 'shake']) if (f[k] != null && !(Number.isFinite(f[k]) && f[k] >= 0 && f[k] <= 1)) fail(`fx.${k} must be 0-1`);
    }
  }
  if (clip.volumeKeys != null && !(Array.isArray(clip.volumeKeys) && clip.volumeKeys.every((k) => Array.isArray(k) && k.length === 2 && k.every(Number.isFinite)))) fail('volumeKeys must be [[frame, gain], ...]');
  if (clip.type === 'captions' && !(Array.isArray(clip.words) && clip.words.every((w) => typeof w.text === 'string' && Number.isFinite(w.start) && Number.isFinite(w.end)))) fail('captions need words: [{text, start, end}] in frames from the clip start');
}

function check(p, clip) {
  checkFx(clip);
  if (!Number.isInteger(clip.start) || clip.start < 0) fail(`Clip start must be a whole frame >= 0`);
  if (!Number.isInteger(clip.duration) || clip.duration < 1) fail(`Clip duration must be a whole frame >= 1`);
  const t = getTrack(p, clip.track);
  if (t.kind !== trackKindFor(clip.type)) fail(`A ${clip.type} clip cannot go on ${t.kind} track ${t.name}`);
  if (clip.sourceDuration && (clip.trimBefore ?? 0) + clip.duration * (clip.speed ?? 1) > clip.sourceDuration + 1)
    fail(`Clip ${clip.name ?? clip.id} is longer than its source media`);
  if (overlaps(p, clip)) fail(`Clip would overlap another clip on ${t.name}`);
}

// frame size: even pixels, 144-4096 each side
export function setCanvas(p, {width, height, fps} = {}) {
  const px = (v, was) => (v === undefined ? was : Math.round(Math.min(4096, Math.max(144, Number(v))) / 2) * 2);
  if ([width, height].some((v) => v !== undefined && !Number.isFinite(Number(v)))) throw new Error('width and height must be numbers');
  return {...p, width: px(width, p.width), height: px(height, p.height), ...(fps && {fps: Math.round(Math.min(120, Math.max(1, fps)))})};
}

// The finish applied over the whole picture: colour grade on footage, film grain, vignette.
export function setLook(p, look = {}) {
  const n = {...(p.look ?? {}), ...look};
  if (n.grade && !GRADES.includes(n.grade)) fail(`grade must be one of ${GRADES.join(', ')}`);
  for (const k of ['grain', 'vignette', 'contrast', 'saturation']) if (n[k] !== undefined) n[k] = Math.max(0, Math.min(k === 'contrast' || k === 'saturation' ? 2 : 1, Number(n[k]) || 0));
  return {...p, look: n};
}

// Brand theme every motion graphic and caption reads (kit: useTheme()).
export function setTheme(p, theme = {}) {
  const hex = /^#[0-9a-fA-F]{6}$/;
  const n = {...(p.theme ?? {}), ...theme};
  for (const k of ['accent', 'accent2', 'bg', 'surface', 'text', 'muted']) if (n[k] !== undefined && !hex.test(n[k])) fail(`theme.${k} must be a #rrggbb colour`);
  return {...p, theme: n};
}

// Character lock: the recurring characters every shot must keep identical (look, outfit, accessories).
export function setCharacters(p, characters = []) {
  if (!Array.isArray(characters) || characters.length > 4) fail('At most 4 locked characters');
  const media = new Set((p.media ?? []).map((m) => m.src));
  const names = new Set();
  const out = characters.map((c) => {
    const name = String(c?.name ?? '').trim().slice(0, 40);
    if (!name) fail('A locked character needs a name');
    if (names.has(name.toLowerCase())) fail(`Two characters are called ${name}`);
    names.add(name.toLowerCase());
    const refs = [...new Set(c.refs ?? [])];
    if (!refs.length || refs.length > 6) fail(`${name} needs 1-6 reference images`);
    for (const r of [...refs, ...(c.cutout ? [c.cutout] : [])]) if (!media.has(r)) fail(`No media ${r} in the bin`);
    return {name, description: String(c.description ?? '').trim().slice(0, 1000), refs, ...(c.cutout && {cutout: c.cutout})};
  });
  return {...p, characters: out};
}

// A clip's incoming transition is centred on the cut with the clip right before it on the same track.
export function transitionPartner(p, c) {
  return c.transitionIn ? p.clips.find((x) => x.track === c.track && x.id !== c.id && x.start + x.duration === c.start) ?? null : null;
}

export function addTrack(p, kind, {top = true} = {}) {
  const n = clone(p);
  const count = n.tracks.filter((t) => t.kind === kind).length + 1;
  const track = {id: uid(kind[0]), kind, name: `${kind === 'video' ? 'V' : 'A'}${count}`};
  // visual tracks are listed top layer first; audio tracks follow them
  if (kind === 'video') top ? n.tracks.unshift(track) : n.tracks.splice(n.tracks.findIndex((t) => t.kind === 'audio'), 0, track);
  else n.tracks.push(track);
  return {project: n, track};
}

// Places the clip on the requested track, or the first free track of the right kind, or a new track.
export function addClip(p, input) {
  let n = clone(p);
  const clip = {id: uid('c'), opacity: 1, scale: 1, x: 0, y: 0, ...input};
  if (!clip.type) fail('Clip needs a type');
  const kind = trackKindFor(clip.type);
  const candidates = clip.track ? [clip.track] : n.tracks.filter((t) => t.kind === kind).reverse().map((t) => t.id);
  for (const track of candidates) {
    try {
      check(n, {...clip, track});
      n.clips.push({...clip, track});
      return {project: n, clip: {...clip, track}};
    } catch (e) {
      if (clip.track) throw e;
    }
  }
  const added = addTrack(n, kind);
  n = added.project;
  const placed = {...clip, track: added.track.id};
  check(n, placed);
  n.clips.push(placed);
  return {project: n, clip: placed};
}

// Split audio: the video clip's sound becomes its own audio clip (same source, timing, trim and speed) and the video is muted.
export function detachAudio(p, id) {
  const c = p.clips.find((x) => x.id === id);
  if (!c) fail(`No clip ${id}`);
  if (c.type !== 'video' || !c.src) fail('Only video clips have audio to split off');
  if ((c.volume ?? 1) === 0) fail('This clip is already muted; its audio was split off or turned down');
  const audio = {type: 'audio', src: c.src, name: `${c.name ?? c.src.split('/').pop()} · audio`, start: c.start, duration: c.duration, trimBefore: c.trimBefore ?? 0, sourceDuration: c.sourceDuration, speed: c.speed, volume: c.volume ?? 1, ...(c.volumeKeys && {volumeKeys: c.volumeKeys}), ...(c.fadeIn && {fadeIn: c.fadeIn}), ...(c.fadeOut && {fadeOut: c.fadeOut})};
  const added = addClip(p, audio);
  return {project: updateClip(added.project, id, {volume: 0}), clip: added.clip};
}

export function updateClip(p, id, patch) {
  const n = clone(p);
  const i = n.clips.findIndex((c) => c.id === id);
  if (i < 0) fail(`No clip ${id}`);
  const bad = Object.keys(patch).filter((k) => !EDITABLE.includes(k));
  if (bad.length) fail(`Cannot edit ${bad.join(', ')}`);
  const next = {...n.clips[i], ...patch};
  check(n, next);
  n.clips[i] = next;
  return n;
}

// Trim either edge to a new timeline frame; media keeps its content in place on the left edge.
// fx are timed from the clip start: when the start moves, they keep their place in the picture
export const shiftFx = (fx, delta, duration) => {
  if (!fx) return fx;
  const out = fx.map((f) => ({...f, at: f.at - delta})).filter((f) => f.at + f.frames > 0 && f.at < duration).map((f) => (f.at < 0 ? {...f, frames: f.frames + f.at, at: 0} : f));
  return out.length ? out : undefined;
};

export function trimClip(p, id, {start, end: newEnd}) {
  const c = getClip(p, id);
  const patch = {};
  if (start !== undefined) {
    const delta = start - c.start;
    if (delta >= c.duration) fail('Trim would remove the whole clip');
    patch.start = start;
    patch.duration = c.duration - delta;
    if (c.fx) patch.fx = shiftFx(c.fx, delta, patch.duration);
    if (c.type === 'video' || c.type === 'audio') {
      patch.trimBefore = (c.trimBefore ?? 0) + delta * (c.speed ?? 1);
      if (patch.trimBefore < 0) fail('Cannot extend before the start of the source media');
    }
  }
  if (newEnd !== undefined) patch.duration = newEnd - (patch.start ?? c.start);
  return updateClip(p, id, patch);
}

export function splitClip(p, id, frame) {
  const c = getClip(p, id);
  if (frame <= c.start || frame >= end(c)) fail('Split point must be inside the clip');
  const n = clone(p);
  const left = {...c, duration: frame - c.start, ...(c.fx && {fx: shiftFx(c.fx, 0, frame - c.start)})};
  const right = {...c, id: uid('c'), start: frame, duration: end(c) - frame, ...(c.fx && {fx: shiftFx(c.fx, frame - c.start, end(c) - frame)})};
  if (c.type === 'video' || c.type === 'audio') right.trimBefore = (c.trimBefore ?? 0) + left.duration * (c.speed ?? 1);
  n.clips = n.clips.flatMap((x) => (x.id === id ? [left, right] : [x]));
  return {project: n, ids: [left.id, right.id]};
}

// ripple: close the gap each deleted clip leaves on its track
export function deleteClips(p, ids, {ripple = false} = {}) {
  let n = clone(p);
  const gone = n.clips.filter((c) => ids.includes(c.id)).sort((a, b) => b.start - a.start);
  n.clips = n.clips.filter((c) => !ids.includes(c.id));
  if (ripple) for (const g of gone) n.clips = n.clips.map((c) => (c.track === g.track && c.start >= end(g) ? {...c, start: c.start - g.duration} : c));
  return n;
}

export function duplicateClip(p, id) {
  const c = getClip(p, id);
  const {id: _drop, track, ...rest} = c;
  // try right after the original on the same track, else anywhere at that time
  try {
    return addClip(p, {...rest, track, start: end(c)});
  } catch {
    return addClip(p, {...rest, start: end(c)});
  }
}

export function updateTrack(p, id, patch) {
  const n = clone(p);
  const t = getTrack(n, id);
  Object.assign(t, Object.fromEntries(Object.entries(patch).filter(([k]) => ['name', 'muted', 'hidden', 'locked'].includes(k))));
  return n;
}

export function deleteTrack(p, id) {
  const n = clone(p);
  getTrack(n, id);
  if (n.clips.some((c) => c.track === id)) fail('Track is not empty');
  n.tracks = n.tracks.filter((t) => t.id !== id);
  return n;
}

// Every clip edge plus the playhead, for magnetic snapping in the UI.
export const snapPoints = (p, exceptId, playhead) => [0, playhead, ...p.clips.filter((c) => c.id !== exceptId).flatMap((c) => [c.start, end(c)])];

export function snap(value, points, threshold) {
  let best = value;
  let dist = threshold + 1;
  for (const pt of points) {
    const d = Math.abs(pt - value);
    if (d < dist) [best, dist] = [pt, d];
  }
  return dist <= threshold ? best : value;
}

// Short text form of the timeline for agents.
export const describe = (p) =>
  JSON.stringify({
    fps: p.fps,
    size: `${p.width}x${p.height}`,
    ...(p.look && {look: p.look}),
    ...(p.theme && {theme: p.theme}),
    durationInFrames: projectDuration(p),
    tracks: p.tracks.map((t) => ({id: t.id, kind: t.kind, name: t.name, ...(t.muted && {muted: true}), ...(t.hidden && {hidden: true})})),
    clips: [...p.clips]
      .sort((a, b) => a.start - b.start)
      .map(({id, track, type, start, duration, scene, src, text, trimBefore, volume, opacity, scale, name, brief, fit, speed, transitionIn, motion, role, duck, words, captionStyle, fx, textFx, matteOf}) =>
        Object.fromEntries(Object.entries({id, track, type, start, duration, scene, src, text, trimBefore, volume, opacity, scale: scale === 1 ? undefined : scale, name, brief, fit, speed, transitionIn, motion, role, duck, captionStyle, words: words ? `${words.length} words` : undefined, fx, textFx, matteOf}).filter(([, v]) => v !== undefined))),
    ...(p.characters?.length && {characters: p.characters}),
  });

// ---- cutting tools: chunking, multi-split, range removal, gaps, holds ----

// Split one clip at several timeline frames (outside points are ignored). One result, ids left to right.
export function splitAtFrames(p, id, frames) {
  const c = getClip(p, id);
  const cuts = [...new Set(frames.map(Math.round))].filter((f) => f > c.start && f < end(c)).sort((a, b) => a - b);
  if (!cuts.length) fail('No split points fall inside the clip');
  let n = p;
  let cur = id;
  const ids = [];
  for (const f of cuts) {
    const r = splitClip(n, cur, f);
    n = r.project;
    ids.push(r.ids[0]);
    cur = r.ids[1];
  }
  ids.push(cur);
  return {project: n, ids};
}

// Video chunking: pieces of `every` frames (the last one keeps the remainder).
export function splitEvery(p, id, every) {
  const c = getClip(p, id);
  const step = Math.round(every);
  if (!(step >= 1)) fail('Chunk length must be at least one frame');
  if (step >= c.duration) fail('Chunk length is as long as the clip');
  const frames = [];
  for (let f = c.start + step; f < end(c); f += step) frames.push(f);
  return splitAtFrames(p, id, frames);
}

// N equal parts.
export function splitInto(p, id, parts) {
  const c = getClip(p, id);
  const k = Math.round(parts);
  if (!(k >= 2)) fail('Split into at least 2 parts');
  if (k > c.duration) fail('More parts than frames');
  return splitAtFrames(p, id, Array.from({length: k - 1}, (_, i) => c.start + Math.round(((i + 1) * c.duration) / k)));
}

// A detached audio clip made by detachAudio stays in step with its video: same source, start and trim.
const partners = (p, c) => p.clips.filter((x) => x.id !== c.id && x.src && x.src === c.src && x.start === c.start && x.duration === c.duration && (x.trimBefore ?? 0) === (c.trimBefore ?? 0));

// Cut timeline ranges [from, to) out of a clip (and its detached audio), closing each hole: everything that
// starts after a removed range, on every track, moves left by its length. Clips spanning the cut are left alone.
export function removeRanges(p, id, ranges) {
  const c = getClip(p, id);
  const rs = ranges.map(([a, b]) => [Math.max(c.start, Math.round(a)), Math.min(end(c), Math.round(b))]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of rs) merged.length && r[0] <= merged.at(-1)[1] ? (merged.at(-1)[1] = Math.max(merged.at(-1)[1], r[1])) : merged.push([...r]);
  if (!merged.length) fail('Nothing to remove inside the clip');
  let n = p;
  const group = [c, ...partners(p, c)];
  // right to left, so earlier frame numbers stay valid
  for (const [a, b] of [...merged].reverse()) {
    let removed = [];
    for (const g of group) {
      const cur = n.clips.find((x) => x.src === g.src && x.track === g.track && x.start <= a && end(x) >= b && (x.id === g.id || x.start >= g.start));
      if (!cur) continue;
      let r = {project: n, ids: [cur.id]};
      const pts = [a, b].filter((f) => f > cur.start && f < end(cur));
      if (pts.length) r = splitAtFrames(n, cur.id, pts);
      n = r.project;
      const mid = n.clips.find((x) => r.ids.includes(x.id) && x.start === a);
      if (mid) removed.push(mid.id);
    }
    n = clone(n);
    n.clips = n.clips.filter((x) => !removed.includes(x.id)).map((x) => (x.start >= b ? {...x, start: x.start - (b - a)} : x));
    removed = [];
  }
  return {project: n, removed: merged.reduce((s, [a, b]) => s + b - a, 0), ranges: merged};
}

// Pull every clip on a track left so there are no empty frames between them (the first clip keeps its start).
export function closeGaps(p, trackId) {
  const n = clone(p);
  const on = n.clips.filter((c) => c.track === trackId).sort((a, b) => a.start - b.start);
  let at = on[0]?.start ?? 0;
  for (const c of on) (c.start = at), (at += c.duration);
  return n;
}

// Push everything on `track` that starts at or after `frame` right by `by` frames (makes room for a hold).
export function shiftAfter(p, track, frame, by) {
  const n = clone(p);
  n.clips = n.clips.map((c) => (c.track === track && c.start >= frame ? {...c, start: c.start + by} : c));
  return n;
}

// "Text behind the subject": the original clip stays as the background, a Behind track above it takes the text,
// and a Subject track above that takes the cut-out (same timing and framing, linked by matteOf).
// matte = {src, sourceDuration}; text = optional {text, start, duration, font, fontSize, color, align, y}.
export function behindSubject(p, clipId, matte, text) {
  let n = clone(p);
  const c = n.clips.find((x) => x.id === clipId) ?? fail(`No clip ${clipId}`);
  if (c.type !== 'video') fail('Text behind the subject needs a video clip');
  // an earlier cut-out of this clip is replaced, and its earlier text too when new text is given
  n.clips = n.clips.filter((x) => x.matteOf !== clipId && !(text?.text && x.behindOf === clipId));
  const at = n.tracks.findIndex((t) => t.id === c.track);
  const mk = (name) => ({id: uid('v'), kind: 'video', name});
  let behind = n.tracks.find((t, i) => i < at && t.name === 'Behind' && (!text?.text || !n.clips.some((x) => x.track === t.id && x.start < c.start + c.duration && c.start < x.start + x.duration)));
  let subject = n.tracks.find((t, i) => i < at && t.name === 'Subject' && !n.clips.some((x) => x.track === t.id && x.start < c.start + c.duration && c.start < x.start + x.duration));
  // tracks list the top layer first: [Subject, Behind, original]
  if (!behind) (behind = mk('Behind')), n.tracks.splice(at, 0, behind);
  const bi = n.tracks.findIndex((t) => t.id === behind.id);
  if (!subject || n.tracks.findIndex((t) => t.id === subject.id) > bi) (subject = mk('Subject')), n.tracks.splice(bi, 0, subject);
  const cut = {id: uid('c'), type: 'video', name: `${c.name ?? 'Clip'} · subject`, track: subject.id, src: matte.src, start: c.start, duration: c.duration, trimBefore: 0,
    sourceDuration: matte.sourceDuration, volume: 0, alpha: true, matteOf: clipId, matteKey: matteKeyOf(c),
    opacity: c.opacity ?? 1, scale: c.scale ?? 1, x: c.x ?? 0, y: c.y ?? 0, ...(c.fit && {fit: c.fit}), ...(c.motion && {motion: c.motion, motionAmount: c.motionAmount})};
  check(n, cut);
  n.clips.push(cut);
  let textClip = null;
  if (text?.text) {
    const fs = text.fontSize ?? Math.round(n.width * 0.26);
    // by default the words sit just above the head with their lower third tucked behind it (needs the matte's head line)
    const auto = matte.top != null && text.y === undefined && (text.align ?? 'top') === 'top' ? Math.max(0, Math.round(matte.top * n.height - 0.62 * fs - 0.06 * n.height)) : 0;
    textClip = {id: uid('c'), type: 'text', name: 'Behind text', behindOf: clipId, track: behind.id, start: text.start ?? c.start, duration: text.duration ?? c.duration, text: text.text,
      fontSize: fs, fontWeight: 900, color: text.color ?? '#ffffff', align: text.align ?? 'top', font: text.font ?? 'Anton', opacity: 1, scale: 1, x: 0, y: text.y ?? auto};
    check(n, textClip);
    n.clips.push(textClip);
  }
  return {project: n, subject: cut, text: textClip};
}
export const matteKeyOf = (c) => `${c.src}|${c.trimBefore ?? 0}|${c.duration}|${c.speed ?? 1}`;

// After any edit: a cut-out follows its original clip (position, framing); if the original's cut changed or it
// was deleted, the cut-out no longer matches and is removed.
export function syncMattes(p) {
  if (!p.clips.some((c) => c.matteOf)) return p;
  let changed = false;
  const clips = [];
  for (const m of p.clips) {
    if (!m.matteOf) { clips.push(m); continue; }
    const o = p.clips.find((x) => x.id === m.matteOf);
    if (!o || matteKeyOf(o) !== m.matteKey) { changed = true; continue; }
    const follow = {start: o.start, x: o.x ?? 0, y: o.y ?? 0, scale: o.scale ?? 1, opacity: o.opacity ?? 1, fit: o.fit, motion: o.motion, motionAmount: o.motionAmount};
    if (Object.entries(follow).some(([k, v]) => m[k] !== v)) (changed = true), clips.push({...m, ...follow});
    else clips.push(m);
  }
  if (!changed) return p;
  const next = {...p, clips};
  // a move that now collides on the Subject track drops the cut-out instead of overlapping
  return {...next, clips: next.clips.filter((c) => !c.matteOf || !next.clips.some((x) => x !== c && x.track === c.track && x.start < c.start + c.duration && c.start < x.start + x.duration))};
}
