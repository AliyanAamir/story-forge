// Finishing passes that work on the whole timeline: music ducking, word captions and smoothing cuts.
// All return a new project; the Studio applies them as one undoable edit.
import {cachedWords, transcribe} from './transcribe.mjs';

const isVoice = (p, c) => {
  if (c.role === 'music' || c.role === 'sfx' || c.duck !== undefined) return false;
  if (c.type === 'audio') return true;
  return c.type === 'video' && !!p.media?.find((m) => m.src === c.src)?.hasAudio && (c.volume ?? 1) > 0;
};
const muted = (p) => new Set(p.tracks.filter((t) => t.muted || t.hidden).map((t) => t.id));

// words of one placed clip, in timeline frames (only the part of the source that is used)
function clipWords(p, c, words) {
  const fps = p.fps, sp = c.speed ?? 1;
  const a = (c.trimBefore ?? 0) / fps, b = a + (c.duration * sp) / fps;
  return words
    .filter((w) => w.start >= a - 0.05 && w.end <= b + 0.05 && w.start < b && w.end > a)
    .map((w) => ({text: w.word, start: c.start + Math.round(((Math.max(w.start, a) - a) * fps) / sp), end: c.start + Math.round(((Math.min(w.end, b) - a) * fps) / sp)}));
}

// timeline spans (frames) where someone is talking
export function speechSpans(dir, p) {
  const off = muted(p);
  const spans = [];
  for (const c of p.clips) {
    if (off.has(c.track) || !isVoice(p, c)) continue;
    const words = cachedWords(dir, c.src);
    if (words?.length) for (const w of clipWords(p, c, words)) spans.push([w.start, w.end]);
    else spans.push([c.start, c.start + c.duration]);
  }
  spans.sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] - last[1] <= p.fps * 0.35) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  return merged;
}

// Gain keys for a music clip: `amount` under speech, full in the gaps, quick dip and smooth recovery.
export function duckKeys(p, c, spans, amount = 0.3) {
  const attack = Math.round(p.fps * 0.12), release = Math.round(p.fps * 0.45);
  const rel = spans.map(([s, e]) => [s - c.start, e - c.start]).filter(([s, e]) => e > -release && s < c.duration + attack);
  if (!rel.length) return [[0, 1]];
  const keys = [];
  const push = (f, g) => {
    f = Math.max(0, Math.min(c.duration, Math.round(f)));
    const last = keys[keys.length - 1];
    if (last && f <= last[0]) {
      if (g < last[1]) last[1] = g;
      return;
    }
    keys.push([f, g]);
  };
  // short gaps stay ducked (music swelling for half a second between sentences sounds pumpy)
  const blocks = [];
  for (const s of rel) {
    const last = blocks[blocks.length - 1];
    if (last && s[0] - last[1] < attack + release + p.fps * 0.5) last[1] = Math.max(last[1], s[1]);
    else blocks.push([...s]);
  }
  push(0, blocks[0][0] - attack <= 0 ? amount : 1);
  for (const [s, e] of blocks) {
    push(s - attack, 1);
    push(s, amount);
    push(e, amount);
    push(e + release, 1);
  }
  return keys;
}

// Recompute ducking for every music clip (clips with `duck` set).
export function autoDuck(dir, p) {
  if (!p.clips.some((c) => c.duck !== undefined)) return p;
  const spans = speechSpans(dir, p);
  return {...p, clips: p.clips.map((c) => (c.duck !== undefined ? {...c, volumeKeys: duckKeys(p, c, spans, c.duck)} : c))};
}

// Word captions for everything spoken on the timeline, exactly as said, timed to the words.
export async function captionWords(dir, p) {
  const off = muted(p);
  const words = [];
  for (const c of [...p.clips].sort((a, b) => a.start - b.start)) {
    if (off.has(c.track) || !isVoice(p, c)) continue;
    const w = cachedWords(dir, c.src) ?? (await transcribe(dir, c.src)).words;
    words.push(...clipWords(p, c, w));
  }
  // keep them in order and never overlapping
  words.sort((a, b) => a.start - b.start);
  for (let i = 1; i < words.length; i++) if (words[i].start < words[i - 1].end) words[i - 1].end = Math.max(words[i - 1].start + 1, words[i].start);
  return words;
}

// the video track that carries most of the footage
export const mainTrack = (p) => {
  const total = {};
  for (const c of p.clips) if (c.type === 'video') total[c.track] = (total[c.track] ?? 0) + c.duration;
  return Object.entries(total).sort((a, b) => b[1] - a[1])[0]?.[0];
};

const STYLES = {
  energetic: ['whip', 'zoom', 'flash', 'whip-up', 'glitch', 'zoom'],
  smooth: ['crossfade', 'blur', 'light-leak', 'crossfade'],
  minimal: ['crossfade'],
  slides: ['slide', 'panel', 'slide-up', 'slide'],
};
/**
 * The editor's polish pass on the main footage track:
 * - a cut to a different take or shot gets a real transition (style decides which kinds, rotating)
 * - a jump cut inside the same take alternates a punch-in so it reads as a camera change
 * - long static shots get a slow push-in
 * Returns the project and the cut list (frame + transition) so sound effects can be laid on them.
 */
export function smoothCuts(p, {style = 'energetic', frames, track} = {}) {
  const t = track ?? mainTrack(p);
  if (!t) return {project: p, cuts: []};
  const kinds = STYLES[style] ?? STYLES.energetic;
  const len = frames ?? (style === 'minimal' ? 6 : style === 'smooth' ? 12 : style === 'slides' ? 16 : 10);
  const list = p.clips.filter((c) => c.track === t && (c.type === 'video' || c.type === 'image' || c.type === 'scene')).sort((a, b) => a.start - b.start);
  const next = new Map(p.clips.map((c) => [c.id, c]));
  const cuts = [];
  let k = 0;
  let punched = false;
  for (let i = 0; i < list.length; i++) {
    const c = {...list[i]};
    const prev = i > 0 ? list[i - 1] : null;
    const adjacent = prev && prev.start + prev.duration === c.start;
    const sameTake = adjacent && prev.src && prev.src === c.src;
    if (adjacent && !sameTake) {
      const frames2 = Math.max(2, Math.min(len, Math.floor(Math.min(prev.duration, c.duration) * 0.8)));
      c.transitionIn = {type: kinds[k++ % kinds.length], frames: frames2};
      punched = false;
      cuts.push({frame: c.start, type: c.transitionIn.type, clip: c.id});
    } else if (sameTake) {
      // alternate framing so the jump reads as a deliberate camera change
      punched = !punched;
      delete c.transitionIn;
      cuts.push({frame: c.start, type: 'punch', clip: c.id});
    } else punched = false;
    if (c.type === 'video' || c.type === 'image') {
      if (punched) (c.motion = 'punch'), (c.motionAmount = 0.14);
      else if (c.duration > p.fps * 2.5) (c.motion = 'push-in'), (c.motionAmount = 0.06);
      else if (c.motion === 'punch') delete c.motion;
    }
    next.set(c.id, c);
  }
  return {project: {...p, clips: p.clips.map((c) => next.get(c.id))}, cuts, track: t};
}

// which sound effect suits each kind of cut
export const CUT_SFX = {whip: 'whoosh', 'whip-up': 'whoosh', zoom: 'swish', flash: 'impact', glitch: 'glitch', blur: 'swish', push: 'whoosh', crossfade: null, 'light-leak': 'sparkle', dip: null, punch: null, 'zoom-through': 'whoosh', glide: 'swish', 'glide-up': 'swish', melt: null};
