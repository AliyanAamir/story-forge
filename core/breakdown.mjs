// Scout's measurements of a reference video, made before it looks at a single frame:
// every cut, white flashes and dips to black, the beat grid, tempo and drops of the soundtrack, the loudness
// curve, frames around every cut and on every drop, and what the platform says about the track.
// Works with the minimal ffmpeg that ships inside the app: frames come out as tiny raw greyscale images in an AVI.
import fs from 'node:fs';
import path from 'node:path';
import * as P from './project.mjs';
import {beatsFromPeaks, tempoOf, dropsIn} from './smart.mjs';
import {PEAKS_PER_SEC} from './silence.mjs';

const SIDE = 32; // analysis frames are 32x32 greyscale
const RATE = 12; // analysis frames per second

// Raw frames from an AVI byte stream: every '00db'/'00dc' chunk is one frame.
export function aviFrames(buf, size = SIDE * SIDE) {
  const out = [];
  for (let i = 0; i + 8 <= buf.length; ) {
    const tag = buf.toString('latin1', i, i + 4);
    if ((tag === '00db' || tag === '00dc') && buf.readUInt32LE(i + 4) === size) {
      out.push(buf.subarray(i + 8, i + 8 + size));
      i += 8 + size + (size & 1);
    } else i++;
  }
  return out;
}

// Per-frame brightness (0-255) and difference from the previous frame (0-255).
export function frameStats(frames) {
  return frames.map((f, k) => {
    let sum = 0, diff = 0;
    const prev = frames[k - 1];
    for (let i = 0; i < f.length; i++) {
      sum += f[i];
      if (prev) diff += Math.abs(f[i] - prev[i]);
    }
    return {luma: sum / f.length, diff: prev ? diff / f.length : 0};
  });
}

// Cuts: a frame that differs from the last far more than the frames around it. Flashes: a short jump to near white.
// Blacks: the picture dips to near black. Times in seconds.
export function findEvents(stats, rate = RATE) {
  const cuts = [], flashes = [], blacks = [];
  const t = (k) => +(k / rate).toFixed(2);
  for (let k = 1; k < stats.length; k++) {
    const around = stats.slice(Math.max(1, k - 6), k).concat(stats.slice(k + 1, k + 7)).map((s) => s.diff);
    const local = around.length ? around.reduce((a, b) => a + b, 0) / around.length : 0;
    if (stats[k].diff > 22 && stats[k].diff > local * 2.6 && (!cuts.length || t(k) - cuts.at(-1) >= 0.25)) cuts.push(t(k));
    const base = (stats[k - 1].luma + (stats[k + 3]?.luma ?? stats[k - 1].luma)) / 2;
    if (stats[k].luma > 215 && stats[k].luma - base > 60 && (!flashes.length || t(k) - flashes.at(-1) > 0.4)) flashes.push(t(k));
    if (stats[k].luma < 14 && stats[k - 1].luma >= 14) blacks.push(t(k));
  }
  return {cuts, flashes, blacks};
}

// Up to `max` moments worth looking at. Always the opening and the ending, and the moments the caller names (must);
// then just before and after cuts, drops and flashes; the rest goes where nobody has looked yet. A busy video has more
// events than frames: those are thinned over its whole length. (Keeping the first ones left the Critic of a real reel
// without a frame before 3.7 s or after 30.5 s, and it marked the hook down as empty.)
export function pickMoments({duration, cuts = [], drops = [], flashes = [], must = []}, max = 36) {
  const m = [];
  const add = (at, why) => at >= 0 && at < duration && !m.some((x) => Math.abs(x.at - at) < 0.15) && m.push({at: +at.toFixed(2), why});
  for (const x of must.slice(0, Math.floor(max / 3))) add(x.at, x.why);
  for (const at of [0.3, 1.5]) add(at, 'opening');
  add(duration - 0.4, 'ending');
  const events = [
    ...drops.flatMap((d) => [[d - 0.3, `before the drop at ${d}s`], [d + 0.15, `on the drop at ${d}s`]]),
    ...flashes.map((f) => [f, `flash at ${f}s`]),
    ...cuts.flatMap((c) => [[c - 0.1, `end of the shot before the cut at ${c}s`], [c + 0.12, `start of the shot after the cut at ${c}s`]]),
  ].sort((a, b) => a[0] - b[0]);
  const room = Math.floor((max - m.length) * 0.75);
  const kept = events.length <= room ? events : Array.from({length: room}, (_, i) => events[Math.floor((i * events.length) / room)]);
  for (const [at, why] of kept) add(at, why);
  while (m.length < max) {
    const at = [0, ...m.map((x) => x.at).sort((a, b) => a - b), duration];
    const i = at.slice(1).reduce((best, t, k) => (t - at[k] > at[best + 1] - at[best] ? k : best), 0);
    if (at[i + 1] - at[i] < 0.4) break;
    add((at[i] + at[i + 1]) / 2, 'regular sample');
  }
  return m.sort((a, b) => a.at - b.at);
}

// What yt-dlp saved about the post: track and artist when the platform names them, caption, tags.
export function readInfo(file) {
  const json = file.replace(/\.\w+$/, '.info.json');
  if (!fs.existsSync(json)) return null;
  try {
    const i = JSON.parse(fs.readFileSync(json, 'utf8'));
    return {track: i.track ?? i.music_title ?? null, artist: i.artist ?? i.creator ?? i.music_artist ?? null, album: i.album ?? null, title: i.title ?? null, description: (i.description ?? '').slice(0, 1500), uploader: i.uploader ?? i.channel ?? null, tags: (i.tags ?? []).slice(0, 20), likes: i.like_count ?? null, views: i.view_count ?? null};
  } catch {
    return null;
  }
}

export async function analyzeReference(dir, file, {say = () => {}, max, must} = {}) {
  const info = await P.probe(file);
  if (!info.hasVideo || !info.duration) throw new Error('That file has no video to study');
  const folder = path.join(dir, '.cache', 'refs', path.basename(file).replace(/\W+/g, '_'));
  fs.mkdirSync(folder, {recursive: true});
  say('Measuring cuts, flashes and pacing…');
  const {stdout: avi} = await P.ff('ffmpeg', ['-v', 'error', '-i', file, '-an', '-r', String(RATE), '-vf', `scale=${SIDE}:${SIDE},format=gray`, '-c:v', 'rawvideo', '-f', 'avi', 'pipe:1'], {encoding: 'buffer', maxBuffer: 1 << 30});
  const stats = frameStats(aviFrames(avi));
  const {cuts, flashes, blacks} = findEvents(stats);
  let audio = {bpm: null, beats: [], drops: [], loudness: []};
  if (info.hasAudio) {
    say('Listening to the soundtrack: beats, tempo, drops…');
    const rate = 4000;
    const {stdout} = await P.ff('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'], {encoding: 'buffer', maxBuffer: 1 << 30});
    const at = stdout.indexOf('data') + 8;
    const pcm = Buffer.from(stdout.subarray(at, at + ((stdout.length - at) & ~1)));
    const peaks = P.peaks(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1), rate / PEAKS_PER_SEC);
    const beats = beatsFromPeaks(peaks);
    const loudness = [];
    for (let s = 0; s < Math.ceil(info.duration); s++) {
      const seg = peaks.slice(s * PEAKS_PER_SEC, (s + 1) * PEAKS_PER_SEC);
      loudness.push(seg.length ? +(seg.reduce((a, b) => a + b, 0) / seg.length).toFixed(2) : 0);
    }
    audio = {bpm: tempoOf(beats), beats: beats.slice(0, 96), drops: dropsIn(peaks, 0, info.duration, {count: 4}), loudness};
  }
  // which cuts land on a beat (within 2 analysis frames)
  const onBeat = cuts.filter((c) => audio.beats.some((b) => Math.abs(b - c) <= 2 / RATE));
  const shots = [0, ...cuts].map((s, i, all) => ({start: s, end: +(all[i + 1] ?? info.duration).toFixed(2)}));
  say(`Found ${cuts.length} cuts${audio.bpm ? `, ${audio.bpm} BPM` : ''}${audio.drops.length ? `, drops at ${audio.drops.join('s, ')}s` : ''}. Grabbing frames…`);
  const moments = pickMoments({duration: info.duration, cuts, drops: audio.drops, flashes, must}, max);
  const grabbed = moments.map((mo, i) => ({file: path.join(folder, `m${String(i).padStart(2, '0')}-${mo.at.toFixed(2)}s.jpg`), ...mo}));
  const todo = [...grabbed];
  await Promise.all(Array.from({length: 6}, async () => {
    for (let f; (f = todo.shift()); ) await P.ff('ffmpeg', ['-v', 'error', '-y', '-ss', f.at.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', f.file]).catch(() => {});
  }));
  const frames = grabbed.filter((f) => fs.existsSync(f.file));
  if (!frames.length) throw new Error('Could not read frames from that video');
  return {
    ...info,
    frames,
    cuts,
    shots,
    avgShot: +(info.duration / shots.length).toFixed(2),
    flashes,
    blacks,
    onBeat: {count: onBeat.length, of: cuts.length},
    audio,
    post: readInfo(file),
  };
}
