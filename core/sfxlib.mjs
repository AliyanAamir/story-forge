// Recorded sound effects: a pack of CC0 recordings that ships with the app (assets/sfx), plus CC0 effects
// found on demand through Openverse (mostly Freesound). Every file is trimmed, level-matched and told where its
// hit lands, so an effect can be placed so its hit sits exactly on a cut or a reveal.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ff} from './project.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PACK_DIR = path.join(here, '..', 'assets', 'sfx');
// titles that are not what a video editor means by the effect (game, horror, household, voice, music)
const JUNK = /music|song|loop|voice|speech|vocal|ambien|field recording|door|knock|inhale|breath|minecraft|game over|alarm|insect|damage|horror|scream|fart|burp|cough|footstep|animal|dog|cat\b|bird|ringtone|LL-Q/i;
const UA = {'User-Agent': 'Storyforge/0.1 (video editor; sound effects search)'};

// What each kind is for and what it should sound like. dur = acceptable length range in seconds.
export const KINDS = {
  whoosh: {q: ['whoosh', 'swoosh transition', 'air whoosh'], dur: [0.3, 2.2], use: 'movement and whip transitions'},
  swish: {q: ['swish fast', 'quick swish', 'swipe'], dur: [0.12, 0.9], use: 'small fast moves, text slides'},
  impact: {q: ['cinematic impact hit', 'impact hit', 'punch hit'], dur: [0.3, 3.5], use: 'reveals, stamps, hard cuts'},
  boom: {q: ['cinematic boom', 'sub boom', 'trailer boom'], dur: [0.8, 5], use: 'the biggest reveal of the video'},
  'bass-drop': {q: ['bass drop', 'sub drop'], dur: [0.6, 4], use: 'the drop into the hook'},
  riser: {q: ['riser', 'tension riser', 'build up sweep'], dur: [1, 6], use: 'building into a reveal (it peaks at the end)'},
  reverse: {q: ['reverse cymbal', 'reverse swell'], dur: [0.8, 4], use: 'sucking into a cut (it peaks at the end)'},
  pop: {q: ['pop', 'bubble pop', 'cork pop'], dur: [0.04, 0.6], use: 'text, stickers and graphics appearing'},
  click: {q: ['ui click', 'mouse click', 'button click'], dur: [0.02, 0.4], use: 'UI, cursor, list items'},
  tick: {q: ['tick', 'clock tick'], dur: [0.02, 0.4], use: 'counters, small marks'},
  shutter: {q: ['camera shutter'], dur: [0.1, 1.2], use: 'freeze frames, photos, screenshots'},
  typing: {q: ['keyboard typing', 'typing'], dur: [0.8, 6], use: 'on-screen typing'},
  ding: {q: ['ding', 'notification ding', 'bell ding'], dur: [0.2, 2.5], use: 'a positive beat, a correct answer'},
  sparkle: {q: ['sparkle chime', 'magic chime', 'shimmer'], dur: [0.4, 3], use: 'something special appearing'},
  glitch: {q: ['glitch', 'digital glitch'], dur: [0.1, 1.6], use: 'glitch cuts and errors'},
  scratch: {q: ['record scratch', 'vinyl scratch'], dur: [0.2, 1.6], use: 'a comic stop, "wait, what"'},
  swoosh: {q: ['sword swoosh', 'whip crack'], dur: [0.15, 1.2], use: 'sharp, aggressive moves'},
};
export const KIND_NAMES = Object.keys(KINDS);
// kinds whose hit is at the end (they build up to it)
const BUILDS = new Set(['riser', 'reverse']);

let manifest;
export function pack() {
  if (manifest) return manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(PACK_DIR, 'manifest.json'), 'utf8'));
  } catch {
    manifest = {};
  }
  return manifest;
}
// the n-th take of a kind (wraps), or null when the pack has none
export function take(kind, n = 0) {
  const list = pack()[kind] ?? [];
  if (!list.length) return null;
  const t = list[((n % list.length) + list.length) % list.length];
  return {...t, path: path.join(PACK_DIR, t.file)};
}

// loudness envelope (10ms windows) of any audio file
async function envelope(file) {
  const {stdout} = await ff('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], {encoding: 'buffer', maxBuffer: 64 * 1024 * 1024});
  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, 'latin1');
  const win = 80;
  const env = [];
  for (let i = 0; i + 1 < buf.length; i += win * 2) {
    let m = 0;
    for (let k = i; k < Math.min(buf.length - 1, i + win * 2); k += 2) m = Math.max(m, Math.abs(buf.readInt16LE(k)));
    env.push(m / 32768);
  }
  return env;
}

// Trim silence at both ends, bring the peak to -1 dBFS, short fade out; write a 44.1k stereo MP3.
// Returns {dur, peak} or null when the file is unusable (silent, too long or too short for the kind).
export async function prepareEffect(src, out, kind) {
  const spec = KINDS[kind] ?? {dur: [0.02, 8]};
  const tmp = `${out}.tmp.wav`;
  await ff('ffmpeg', ['-y', '-v', 'error', '-i', src, '-ac', '2', '-ar', '44100',
    '-af', 'silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.005,areverse,silenceremove=start_periods=1:start_threshold=-54dB:start_silence=0.02,areverse', tmp]);
  try {
    const env = await envelope(tmp);
    const dur = env.length / 100;
    const max = Math.max(0, ...env);
    if (max < 0.02 || dur < spec.dur[0] || dur > spec.dur[1]) return null;
    // a "constant noise" file (no shape) is not an effect
    const mean = env.reduce((a, b) => a + b, 0) / env.length;
    if (!BUILDS.has(kind) && kind !== 'typing' && mean / max > 0.72 && dur > 0.6) return null;
    const gain = Math.min(24, 20 * Math.log10(0.89 / max));
    const fade = Math.min(0.08, dur * 0.2);
    await ff('ffmpeg', ['-y', '-v', 'error', '-i', tmp, '-af', `volume=${gain.toFixed(2)}dB,afade=t=out:st=${Math.max(0, dur - fade).toFixed(3)}:d=${fade.toFixed(3)}`, '-c:a', 'libmp3lame', '-b:a', '192k', '-map_metadata', '-1', out]);
    const i = BUILDS.has(kind) ? env.length - 1 - [...env].reverse().findIndex((v) => v >= max * 0.9) : env.findIndex((v) => v >= max * 0.6);
    return {dur: +dur.toFixed(3), peak: +(Math.max(0, i) / 100).toFixed(3)};
  } finally {
    fs.rmSync(tmp, {force: true});
  }
}

// CC0 sound effects from Openverse (no key needed). Short clips only; Freesound previews are high-quality MP3s.
export async function searchEffects(query, {max = 12, maxSeconds = 8} = {}) {
  const url = `https://api.openverse.org/v1/audio/?q=${encodeURIComponent(query)}&license=cc0&page_size=20`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {headers: UA}).catch(() => null);
    if (res?.ok) {
      const d = await res.json();
      return (d.results ?? [])
        .filter((r) => r.url && /freesound/.test(r.url) && (!r.duration || r.duration / 1000 <= maxSeconds) && !JUNK.test(r.title ?? ''))
        .slice(0, max)
        .map((r) => ({id: r.id, title: r.title, creator: r.creator, url: r.url, page: r.foreign_landing_url, seconds: r.duration ? r.duration / 1000 : null, license: 'CC0'}));
    }
    await new Promise((s) => setTimeout(s, 800 * (attempt + 1)));
  }
  throw new Error('The sound effects search is not answering; try again in a minute');
}

export async function download(url, file) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, {headers: UA}).catch(() => null);
    if (res?.ok) return fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    await new Promise((s) => setTimeout(s, 1000 * (attempt + 1)));
  }
  throw new Error(`Could not download ${url}`);
}
