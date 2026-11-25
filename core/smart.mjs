// Smarter editing passes the agents call as tools: filler words, transcript search, highlight picking,
// cutting on the beat, levelling voices and reframing for another aspect ratio.
// Everything here is pure (words, peaks and projects in; ranges, scores and projects out) so it is easy to test.
import * as T from './timeline.mjs';
import {PEAKS_PER_SEC} from './silence.mjs';

// ---- filler words ----
// Sounds that are never content. "like", "so", "you know" are left alone: too often they mean something.
export const FILLERS = ['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'er', 'ah', 'ahh', 'eh', 'hmm', 'mm', 'mhm'];
const norm = (w) => String(w).toLowerCase().replace(/[^a-z0-9']/g, '');

// Source-second ranges to cut: filler words, plus the first of a word said twice in a row (a stutter: "I I think").
// words: [{word, start, end}] in source seconds. extra: more words to treat as fillers.
export function fillerRanges(words, {extra = [], repeats = true, pad = 0.02} = {}) {
  const set = new Set([...FILLERS, ...extra.map(norm)].filter(Boolean));
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const n = norm(w.word);
    if (!n) continue;
    const next = words[i + 1];
    const stutter = repeats && next && norm(next.word) === n && next.start - w.end < 0.6 && n.length < 12;
    if (set.has(n) || stutter) {
      // cut up to the next word so no breath or half-syllable is left hanging
      const end = next ? Math.min(next.start, w.end + 0.25) : w.end + pad;
      out.push([Math.max(0, w.start - pad), end, n]);
    }
  }
  return out;
}

// ---- transcript search ----
// Find where something is said. An exact phrase scores 1; otherwise phrases are ranked by how many query words they share.
export function searchWords(words, query, {context = 2.5, limit = 8} = {}) {
  const q = String(query).toLowerCase().split(/\s+/).map(norm).filter((w) => w.length > 1);
  if (!q.length || !words?.length) return [];
  const toks = words.map((w) => norm(w.word));
  const hits = [];
  // exact phrase
  for (let i = 0; i + q.length <= toks.length; i++) {
    if (q.every((w, j) => toks[i + j] === w || (w.length > 3 && toks[i + j].startsWith(w)))) hits.push({i, j: i + q.length - 1, score: 1});
  }
  // keyword overlap in a sliding window of about the query length + 6 words
  if (!hits.length) {
    const span = q.length + 6;
    for (let i = 0; i < toks.length; i++) {
      const win = toks.slice(i, i + span);
      const shared = q.filter((w) => win.some((t) => t === w || (w.length > 3 && t.startsWith(w)))).length;
      if (shared && shared / q.length >= 0.5) {
        const k = win.findLastIndex((t) => q.some((w) => t === w || (w.length > 3 && t.startsWith(w))));
        hits.push({i, j: i + k, score: +(0.9 * (shared / q.length)).toFixed(2)});
      }
    }
  }
  // best first, no two hits on overlapping words
  hits.sort((a, b) => b.score - a.score || a.i - b.i);
  const taken = [];
  for (const h of hits) if (!taken.some((t) => h.i <= t.j && t.i <= h.j)) taken.push(h);
  return taken.slice(0, limit).map((h) => {
    const s = words[h.i].start, e = words[h.j].end;
    const ctx = words.filter((w) => w.end > s - context && w.start < e + context).map((w) => w.word).join(' ');
    return {start: +s.toFixed(2), end: +e.toFixed(2), score: h.score, text: words.slice(h.i, h.j + 1).map((w) => w.word).join(' '), context: ctx};
  });
}

// ---- highlight picking ----
const HOOK = ['secret', 'never', 'always', 'mistake', 'why', 'how', 'best', 'worst', 'stop', 'nobody', 'everyone', 'truth', 'actually', 'crazy', 'insane', 'free', 'money', 'first', 'last', 'only', 'biggest', 'wrong', 'hack', 'tip', 'warning', 'you'];
// average peak level over [a, b) seconds of the waveform
export function levelBetween(peaks, a, b) {
  const i = Math.max(0, Math.floor(a * PEAKS_PER_SEC)), j = Math.min(peaks?.length ?? 0, Math.ceil(b * PEAKS_PER_SEC));
  if (!peaks || j <= i) return 0;
  let s = 0;
  for (let k = i; k < j; k++) s += peaks[k];
  return s / (j - i);
}
// Group words into self-contained moments of minSec..maxSec seconds that end on a sentence or a pause, and score each
// for how well it would stand alone as a clip: a hook word, a question, a number, energy, pace.
export function pickHighlights(words, {peaks, minSec = 6, maxSec = 40, count = 5} = {}) {
  if (!words?.length) return [];
  const ends = (i) => /[.!?]$/.test(words[i].word) || (words[i + 1] ? words[i + 1].start - words[i].end > 0.6 : true);
  const avg = peaks?.length ? levelBetween(peaks, words[0].start, words.at(-1).end) || 1 : 1;
  const cands = [];
  for (let i = 0; i < words.length; i++) {
    if (i > 0 && !ends(i - 1)) continue; // start on a fresh sentence
    for (let j = i; j < words.length; j++) {
      const len = words[j].end - words[i].start;
      if (len > maxSec) break;
      if (len < minSec || !ends(j)) continue;
      const seg = words.slice(i, j + 1);
      const text = seg.map((w) => w.word).join(' ');
      const toks = seg.map((w) => norm(w.word));
      const first = toks.slice(0, 8);
      const hook = first.filter((t) => HOOK.includes(t)).length;
      const question = /\?/.test(seg.slice(0, 15).map((w) => w.word).join(' ')) ? 1 : 0;
      const number = toks.some((t) => /^\d/.test(t)) ? 1 : 0;
      const pace = seg.length / len; // words per second; 2.5-3.5 is lively
      const energy = peaks?.length ? levelBetween(peaks, words[i].start, words[j].end) / avg : 1;
      const fill = toks.filter((t) => FILLERS.includes(t)).length / seg.length;
      const score = 1.2 * Math.min(hook, 2) + question + 0.6 * number + Math.min(1, pace / 3) + 0.8 * Math.min(1.5, energy) - 3 * fill + (len >= 12 && len <= 30 ? 0.4 : 0);
      cands.push({start: +words[i].start.toFixed(2), end: +words[j].end.toFixed(2), seconds: +len.toFixed(1), score: +score.toFixed(2), text, why: [hook && 'hook words up front', question && 'opens a question', number && 'has a number', pace > 2.6 && 'lively pace', energy > 1.15 && 'high energy'].filter(Boolean)});
    }
  }
  cands.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cands) {
    if (out.some((o) => c.start < o.end && o.start < c.end)) continue;
    out.push(c);
    if (out.length >= count) break;
  }
  return out;
}

// ---- beats ----
// Onsets (seconds) in a waveform: where the level jumps above its local average. Good enough for drums and hits.
export function beatsFromPeaks(peaks, {from = 0, seconds, minGap = 0.24, sensitivity = 1.4} = {}) {
  const a = Math.floor(from * PEAKS_PER_SEC);
  const b = Math.min(peaks.length, Math.ceil((from + (seconds ?? peaks.length / PEAKS_PER_SEC)) * PEAKS_PER_SEC));
  const flux = [];
  for (let i = a; i < b; i++) flux.push(Math.max(0, peaks[i] - (peaks[i - 1] ?? peaks[i])));
  const win = Math.round(PEAKS_PER_SEC * 0.75);
  const out = [];
  let last = -Infinity;
  for (let k = 1; k < flux.length - 1; k++) {
    const lo = Math.max(0, k - win), hi = Math.min(flux.length, k + win);
    let mean = 0;
    for (let m = lo; m < hi; m++) mean += flux[m];
    mean /= hi - lo;
    const t = k / PEAKS_PER_SEC;
    if (flux[k] > 0.02 && flux[k] > mean * sensitivity && flux[k] >= flux[k - 1] && flux[k] >= flux[k + 1] && t - last >= minGap) {
      out.push(+t.toFixed(3));
      last = t;
    }
  }
  return out;
}
// Tempo from onsets: the most common gap between neighbouring onsets, folded into 70-180 bpm.
export function tempoOf(beats) {
  if (beats.length < 4) return null;
  const votes = new Map();
  for (let i = 1; i < beats.length; i++) {
    let bpm = 60 / (beats[i] - beats[i - 1]);
    while (bpm < 70) bpm *= 2;
    while (bpm > 180) bpm /= 2;
    const k = Math.round(bpm);
    votes.set(k, (votes.get(k) ?? 0) + 1 + (votes.get(k - 1) ?? 0) * 0.5 + (votes.get(k + 1) ?? 0) * 0.5);
  }
  return [...votes].sort((x, y) => y[1] - x[1])[0][0];
}

// Roll edit: move the cut between two touching clips to `frame`; the left clip gets longer and the right shorter, or the reverse.
export function rollCut(p, leftId, rightId, frame) {
  const L = p.clips.find((c) => c.id === leftId), R = p.clips.find((c) => c.id === rightId);
  if (!L || !R || T.end(L) !== R.start) throw new Error('Those clips do not touch');
  const d = frame - R.start;
  if (!d) return p;
  if (d >= R.duration || -d >= L.duration) throw new Error('The cut would swallow a clip');
  const media = (c) => c.type === 'video' || c.type === 'audio';
  const rightPatch = {start: R.start + d, duration: R.duration - d, ...(media(R) && {trimBefore: (R.trimBefore ?? 0) + d * (R.speed ?? 1)})};
  if (rightPatch.trimBefore < 0) throw new Error('No source footage before that clip');
  // shrink first so the two never overlap in between
  return d > 0 ? T.updateClip(T.updateClip(p, R.id, rightPatch), L.id, {duration: L.duration + d}) : T.updateClip(T.updateClip(p, L.id, {duration: L.duration + d}), R.id, rightPatch);
}

// Move every cut on a track to the nearest beat within `tolerance` frames. Cuts that cannot move (no spare footage) stay.
export function syncCutsToBeats(p, track, beatFrames, {tolerance = 6} = {}) {
  let n = p;
  const moved = [], kept = [];
  const beats = [...beatFrames].sort((a, b) => a - b);
  const on = () => n.clips.filter((c) => c.track === track).sort((a, b) => a.start - b.start);
  const pairs = on().flatMap((c, i, all) => (all[i + 1] && T.end(c) === all[i + 1].start ? [[c.id, all[i + 1].id]] : []));
  for (const [l, r] of pairs) {
    const cut = n.clips.find((c) => c.id === r).start;
    const best = beats.reduce((m, b) => (Math.abs(b - cut) < Math.abs(m - cut) ? b : m), Infinity);
    if (!Number.isFinite(best) || best === cut || Math.abs(best - cut) > tolerance) continue;
    try {
      n = rollCut(n, l, r, best);
      moved.push({from: cut, to: best});
    } catch (e) {
      kept.push({at: cut, reason: e.message});
    }
  }
  return {project: n, moved, kept};
}

// ---- levels ----
// How loud a stretch of speech is: the 80th percentile of the voiced peaks (ignores silence), and how much of it clips.
export function speechLevel(peaks, {from = 0, seconds} = {}) {
  const a = Math.floor(from * PEAKS_PER_SEC);
  const b = Math.min(peaks.length, Math.ceil((from + (seconds ?? peaks.length / PEAKS_PER_SEC)) * PEAKS_PER_SEC));
  const voiced = peaks.slice(a, b).filter((v) => v > 0.03).sort((x, y) => x - y);
  if (!voiced.length) return {level: 0, clipped: 0};
  return {level: voiced[Math.floor(voiced.length * 0.8)], clipped: +(voiced.filter((v) => v >= 0.98).length / voiced.length).toFixed(3)};
}
// Volume that brings `level` to `target`, kept to 0.25-2 so nothing is pushed into distortion or silenced.
export const gainFor = (level, target = 0.6) => (level > 0 ? +Math.min(2, Math.max(0.25, target / level)).toFixed(2) : 1);

// ---- reframing ----
export const ASPECTS = {'9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080], '4:5': [1080, 1350]};
// Offset (canvas px from centre) that keeps a subject in frame when a source is cover-fitted into W x H.
// fx, fy: where the subject sits in the source, -1 (left/top edge) to 1 (right/bottom edge), 0 = centre.
export function coverOffset({srcW, srcH, W, H, fx = 0, fy = 0}) {
  const s = Math.max(W / srcW, H / srcH);
  const sw = srcW * s, sh = srcH * s;
  const mx = (sw - W) / 2, my = (sh - H) / 2;
  const clamp = (v, m) => Math.round(Math.max(-m, Math.min(m, v))) || 0;
  return {x: clamp((-fx * sw) / 2, mx), y: clamp((-fy * sh) / 2, my)};
}

// Where a music track "drops": the biggest jumps in level (next second vs the two before), at least 4s apart.
export function dropsIn(peaks, from = 0, seconds, {count = 3} = {}) {
  const a = Math.floor(from * PEAKS_PER_SEC);
  const b = Math.min(peaks.length, Math.ceil((from + (seconds ?? peaks.length / PEAKS_PER_SEC)) * PEAKS_PER_SEC));
  const avg = (i, j) => {
    i = Math.max(a, i);
    j = Math.min(b, j);
    if (j <= i) return 0;
    let s = 0;
    for (let k = i; k < j; k++) s += peaks[k];
    return s / (j - i);
  };
  const step = Math.round(PEAKS_PER_SEC / 4);
  const cands = [];
  for (let i = a + PEAKS_PER_SEC * 2; i < b - PEAKS_PER_SEC; i += step) {
    const lift = avg(i, i + PEAKS_PER_SEC) - avg(i - PEAKS_PER_SEC * 2, i);
    if (lift > 0.08) cands.push({t: (i - a) / PEAKS_PER_SEC, lift});
  }
  cands.sort((x, y) => y.lift - x.lift);
  const out = [];
  for (const c of cands) if (out.every((o) => Math.abs(o - c.t) >= 4) && out.length < count) out.push(c.t);
  return out.sort((x, y) => x - y).map((t) => +t.toFixed(2));
}
