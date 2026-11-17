// Pure timeline operations. The UI and the agents' editing tools both go through these,
// so every edit (human or agent) obeys the same rules. All ops return a new project.

export const VISUAL = ['scene', 'video', 'image', 'text'];
export const AUDIO = ['audio'];
const trackKindFor = (type) => (AUDIO.includes(type) ? 'audio' : 'video');
const EDITABLE = ['start', 'duration', 'track', 'trimBefore', 'volume', 'opacity', 'scale', 'x', 'y', 'fadeIn', 'fadeOut', 'text', 'fontSize', 'color', 'fontWeight', 'background', 'align', 'muted', 'name', 'brief', 'speed', 'transition', 'fit'];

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

function check(p, clip) {
  if (!Number.isInteger(clip.start) || clip.start < 0) fail(`Clip start must be a whole frame >= 0`);
  if (!Number.isInteger(clip.duration) || clip.duration < 1) fail(`Clip duration must be a whole frame >= 1`);
  const t = getTrack(p, clip.track);
  if (t.kind !== trackKindFor(clip.type)) fail(`A ${clip.type} clip cannot go on ${t.kind} track ${t.name}`);
  if (clip.sourceDuration && (clip.trimBefore ?? 0) + clip.duration * (clip.speed ?? 1) > clip.sourceDuration + 1)
    fail(`Clip ${clip.name ?? clip.id} is longer than its source media`);
  if (overlaps(p, clip)) fail(`Clip would overlap another clip on ${t.name}`);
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
export function trimClip(p, id, {start, end: newEnd}) {
  const c = getClip(p, id);
  const patch = {};
  if (start !== undefined) {
    const delta = start - c.start;
    if (delta >= c.duration) fail('Trim would remove the whole clip');
    patch.start = start;
    patch.duration = c.duration - delta;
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
  const left = {...c, duration: frame - c.start};
  const right = {...c, id: uid('c'), start: frame, duration: end(c) - frame};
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
    durationInFrames: projectDuration(p),
    tracks: p.tracks.map((t) => ({id: t.id, kind: t.kind, name: t.name, ...(t.muted && {muted: true}), ...(t.hidden && {hidden: true})})),
    clips: [...p.clips]
      .sort((a, b) => a.start - b.start)
      .map(({id, track, type, start, duration, scene, src, text, trimBefore, volume, opacity, name, brief, fit, speed}) =>
        Object.fromEntries(Object.entries({id, track, type, start, duration, scene, src, text, trimBefore, volume, opacity, name, brief, fit, speed}).filter(([, v]) => v !== undefined))),
  });
