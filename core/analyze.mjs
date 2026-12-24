// Eyes for the agents: what is inside a piece of footage, and what the cut on the timeline really looks like.
// Results carry small JPEGs that go back to the agent as images, so it judges with its own eyes.
import fs from 'node:fs';
import path from 'node:path';
import {ff, probe, waveform, PEAKS_PER_SEC} from './project.mjs';
import {renderStills} from './render.mjs';
import {VISUAL} from './timeline.mjs';
import {cachedWords, wordAt} from './transcribe.mjs';

const r2 = (n) => Math.round(n * 100) / 100;
const jpeg = (file) => ({type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: 'image/jpeg'});

// Visual change between frames from tiny greyscale frames (the bundled ffmpeg has no scene filter).
// Every decoded frame is kept so cut times are exact; long sources are thinned to 10 fps.
async function motionProfile(file, duration) {
  const W = 32, H = 18;
  const thin = duration > 600 ? ['-r', '10'] : ['-vsync', 'passthrough'];
  const {stdout} = await ff('ffmpeg', ['-v', 'error', '-i', file, '-an', '-vf', `scale=${W}:${H},format=gray`, ...thin, '-f', 'image2pipe', '-c:v', 'rawvideo', '-'], {encoding: 'buffer', maxBuffer: 1 << 29});
  const size = W * H;
  const n = Math.floor(stdout.length / size);
  const rate = n / Math.max(duration, 0.01);
  const diff = (a, b) => {
    let d = 0;
    for (let k = 0; k < size; k++) d += Math.abs(stdout[a * size + k] - stdout[b * size + k]);
    return d / size / 255;
  };
  const diffs = [];
  for (let i = 1; i < n; i++) diffs.push(diff(i, i - 1));
  // motion over ~0.2s windows so the numbers mean the same at any frame rate
  const stride = Math.max(1, Math.round(rate / 5));
  const motion = [];
  for (let i = stride; i < n; i += stride) motion.push({t: i / rate, d: diff(i, i - stride)});
  return {rate, diffs, motion};
}

// Hard shot changes inside the source, and how much is moving per second.
export function shotsFrom({rate, diffs, motion}, duration) {
  const sorted = [...diffs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const cuts = [];
  diffs.forEach((d, i) => {
    if (d > 0.1 && d > median * 4 && (!cuts.length || (i + 1) / rate - cuts.at(-1) > 0.4)) cuts.push((i + 1) / rate);
  });
  const bounds = [0, ...cuts, duration];
  const shots = bounds.slice(1).map((e, i) => ({start: r2(bounds[i]), end: r2(e)}));
  const samples = motion ?? diffs.map((d, i) => ({t: (i + 1) / rate, d}));
  const perSec = [];
  for (let s = 0; s < Math.ceil(duration); s++) {
    // a cut is not motion: leave the hard change itself out of the average
    const w = samples.filter((m) => m.t > s && m.t <= s + 1 && !cuts.some((c) => Math.abs(c - m.t) < 0.25)).map((m) => m.d);
    perSec.push(w.length ? r2((w.reduce((a, b) => a + b, 0) / w.length) * 100) : 0);
  }
  return {shots, motion: perSec};
}

async function silences(file) {
  const r = await ff('ffmpeg', ['-hide_banner', '-v', 'info', '-i', file, '-vn', '-af', 'silencedetect=n=-35dB:d=0.25', '-f', 'null', '-'], {maxBuffer: 1 << 24}).catch((e) => e);
  const log = String(r.stderr ?? '');
  const out = [];
  let start = null;
  for (const m of log.matchAll(/silence_(start|end): ([\d.]+)/g)) {
    if (m[1] === 'start') start = Number(m[2]);
    else if (start !== null) (out.push({start: r2(start), end: r2(Number(m[2]))}), (start = null));
  }
  if (start !== null) out.push({start: r2(start), end: null});
  return out;
}

const peaksOf = (dir, src) => {
  const f = path.join(dir, '.cache', 'waves', `${path.basename(src)}.json`);
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
// average level (0-1, sqrt scale) of the source around second t
const levelAt = (peaks, t, span = 0.1) => {
  if (!peaks) return 0;
  const a = Math.max(0, Math.floor((t - span) * PEAKS_PER_SEC));
  const b = Math.min(peaks.length, Math.ceil((t + span) * PEAKS_PER_SEC));
  const w = peaks.slice(a, b);
  return w.length ? w.reduce((x, y) => x + y, 0) / w.length : 0;
};

const inspectDir = (dir, src) => path.join(dir, '.cache', 'inspect', path.basename(src).replace(/\W+/g, '_'));
const stamp = (file) => {
  const st = fs.statSync(file);
  return `v1:${st.size}:${Math.round(st.mtimeMs)}`;
};

// What a media file is like all the way through: quiet spots, shots, motion. The slow part of looking at footage
// (it decodes the whole file), so it is measured once per file and kept; two agents asking at once share one pass.
const measuring = new Map();
export function measureMedia(dir, media) {
  const file = path.join(dir, 'public', media.src), kept = path.join(inspectDir(dir, media.src), 'measured.json');
  const key = stamp(file);
  try {
    const had = JSON.parse(fs.readFileSync(kept, 'utf8'));
    if (had.key === key) return Promise.resolve(had);
  } catch {}
  const id = `${file}:${key}`;
  if (!measuring.has(id)) measuring.set(id, (async () => {
    const duration = media.duration || (await probe(file)).duration;
    const sound = !!media.hasAudio || media.type === 'audio';
    const [quiet, seen] = await Promise.all([
      sound ? silences(file) : null,
      media.type === 'video' ? motionProfile(file, duration).then((p) => shotsFrom(p, duration)) : null,
      sound && waveform(dir, path.basename(media.src)).catch(() => {}),
    ]);
    const r = {key, duration, silences: quiet, ...seen};
    fs.mkdirSync(path.dirname(kept), {recursive: true});
    fs.writeFileSync(kept, JSON.stringify(r));
    return r;
  })().finally(() => measuring.delete(id)));
  return measuring.get(id);
}

// One media file: frames to look at, shots, motion, and quiet spots where a cut will not clip a word.
export async function inspectMedia(dir, media, {frames: maxFrames = 10, from = 0, to} = {}) {
  const file = path.join(dir, 'public', media.src);
  if (!fs.existsSync(file)) throw new Error(`No file for ${media.src}`);
  const outDir = inspectDir(dir, media.src);
  fs.mkdirSync(outDir, {recursive: true});
  if (media.type === 'image') {
    const info = await probe(file).catch(() => ({}));
    const f = path.join(outDir, 'still.jpg');
    await ff('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', 'scale=512:-2', '-frames:v', '1', f]);
    return {summary: {src: media.src, type: 'image', width: info.width, height: info.height}, images: [jpeg(f)]};
  }
  const known = await measureMedia(dir, media);
  const duration = known.duration;
  const end = Math.min(to ?? duration, duration);
  const summary = {src: media.src, type: media.type, seconds: r2(duration), width: media.width, height: media.height, hasAudio: !!media.hasAudio || media.type === 'audio'};
  if (summary.hasAudio) summary.silences = (known.silences ?? []).filter((s) => (s.end ?? duration) > from && s.start < end);
  const images = [];
  if (media.type === 'video') {
    const {shots, motion} = known;
    summary.shots = shots.filter((s) => s.end > from && s.start < end);
    summary.motionPerSecond = motion.slice(Math.floor(from), Math.ceil(end));
    summary.motionNote = 'motionPerSecond: average % of the picture changing each second; peaks are action, near 0 is a static or dead moment.';
    // a frame from the middle of each shot, topped up with evenly spaced ones
    const times = summary.shots.map((s) => (Math.max(s.start, from) + Math.min(s.end, end)) / 2);
    for (let i = 0; times.length < maxFrames && i < maxFrames; i++) times.push(from + ((end - from) * (i + 0.5)) / maxFrames);
    const picked = [...new Set(times.map(r2))].sort((a, b) => a - b);
    const n = Math.min(maxFrames, picked.length);
    const chosen = [...new Set(Array.from({length: n}, (_, i) => picked[Math.floor((i * picked.length) / n)]))];
    const mark = known.key.replace(/\W+/g, '-'); // a replaced file never shows its old frames
    const stills = chosen.map((t) => ({t, f: path.join(outDir, `t${t.toFixed(2)}-${mark}.jpg`)}));
    const todo = stills.filter((s) => !fs.existsSync(s.f));
    await Promise.all(Array.from({length: 4}, async () => {
      for (let s; (s = todo.shift()); ) await ff('ffmpeg', ['-v', 'error', '-y', '-ss', s.t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=384:-2', s.f]).catch(() => {});
    }));
    const got = stills.filter((s) => fs.existsSync(s.f));
    summary.frames = got.map((s) => s.t);
    images.push(...got.map((s) => jpeg(s.f)));
    summary.framesNote = `The images below are, in order, the source at ${summary.frames.map((t) => `${t}s`).join(', ')}.`;
  }
  return {summary, images};
}

// What the cut looks like: stills on both sides of every cut plus regular samples, and mechanical problems.
// at = exact frames to look at (several spots of the cut in one render) instead of sampling a range
export async function watchTimeline(dir, project, {from = 0, to, max = 16, at, signal} = {}) {
  const total = Math.max(1, ...project.clips.map((c) => c.start + c.duration));
  if (at?.length) {
    at = [...new Set(at.map((f) => Math.max(0, Math.min(Math.round(f), total - 1))))].sort((a, b) => a - b);
    from = at[0];
    to = at[at.length - 1] + 1;
  }
  const end = Math.min(to ?? total, total);
  const hidden = new Set(project.tracks.filter((t) => t.hidden).map((t) => t.id));
  const visual = project.clips.filter((c) => VISUAL.includes(c.type) && !hidden.has(c.track));
  const cuts = [...new Set(visual.flatMap((c) => [c.start, c.start + c.duration]))].filter((f) => f > from && f < end).sort((a, b) => a - b);
  let frames = cuts.flatMap((c) => [c - 1, c]);
  const step = Math.max(project.fps, Math.round((end - from) / Math.max(4, max - frames.length)));
  for (let f = from + Math.round(project.fps / 2); f < end && frames.length < max * 1.5; f += step) frames.push(f);
  frames = [...new Set(frames)].filter((f) => f >= from && f < end).sort((a, b) => a - b);
  if (frames.length > max) {
    // keep both sides of as many cuts as fit, spread over the whole edit
    const keep = Math.floor(max / 2);
    const every = cuts.length / keep;
    const cutPick = cuts.length > keep ? Array.from({length: keep}, (_, i) => cuts[Math.floor(i * every)]) : cuts;
    frames = [...new Set(cutPick.flatMap((c) => [c - 1, c]))].sort((a, b) => a - b).slice(0, max);
  }
  if (at?.length) frames = at;
  const issues = review(dir, project, {from, end});
  const stills = await renderStills(dir, project, frames, {signal});
  const sec = (f) => r2(f / project.fps);
  return {
    summary: {
      seconds: sec(total),
      cuts: cuts.map(sec),
      shots: cutsToShots(cuts, from, end).map(([a, b]) => ({from: sec(a), to: sec(b), seconds: sec(b - a)})),
      issues,
      framesNote: `The images below are the rendered video at, in order: ${frames.map((f) => `${sec(f)}s${cuts.includes(f) ? ' (first frame after a cut)' : cuts.includes(f + 1) ? ' (last frame before a cut)' : ''}`).join(', ')}.`,
    },
    images: stills.map((s) => jpeg(s.file)),
  };
}

const cutsToShots = (cuts, from, end) => {
  const b = [from, ...cuts, end];
  return b.slice(1).map((e, i) => [b[i], e]);
};

// Mechanical problems a viewer would notice; the agent fixes these before taste.
export function review(dir, project, {from = 0, end} = {}) {
  const fps = project.fps;
  const total = end ?? Math.max(0, ...project.clips.map((c) => c.start + c.duration));
  const sec = (f) => r2(f / fps);
  const hidden = new Set(project.tracks.filter((t) => t.hidden).map((t) => t.id));
  const muted = new Set(project.tracks.filter((t) => t.muted).map((t) => t.id));
  const clips = project.clips.filter((c) => !hidden.has(c.track));
  const issues = [];
  // black frames: no full-frame visual covering the moment (text alone does not fill the frame)
  const fill = clips.filter((c) => ['scene', 'video', 'image'].includes(c.type));
  let gapStart = null;
  for (let f = from; f <= total; f++) {
    const covered = f < total && fill.some((c) => f >= c.start && f < c.start + c.duration);
    if (!covered && f < total && gapStart === null) gapStart = f;
    if ((covered || f === total) && gapStart !== null) {
      issues.push(`Black/empty picture from ${sec(gapStart)}s to ${sec(f)}s.`);
      gapStart = null;
    }
  }
  for (const c of clips) {
    const label = `${c.name ?? c.src ?? c.scene ?? c.id} (${c.id}, ${sec(c.start)}s)`;
    if (VISUAL.includes(c.type) && c.type !== 'text' && c.duration < Math.round(fps * 0.3)) issues.push(`${label} is only ${c.duration} frames: reads as a flash frame.`);
    if (c.type === 'text') {
      const words = (c.text ?? '').split(/\s+/).filter(Boolean).length;
      const need = Math.max(0.8, words / 3.5);
      if (c.duration / fps < need) issues.push(`${label}: ${words} words on screen for ${sec(c.duration)}s; needs about ${r2(need)}s to read.`);
    }
    const m = project.media?.find((x) => x.src === c.src);
    if ((c.type === 'video' || c.type === 'image') && m?.width && m?.height && (c.fit ?? 'contain') === 'contain' && (c.scale ?? 1) <= 1.02) {
      const a = m.width / m.height;
      const b = project.width / project.height;
      if (Math.abs(a - b) / b > 0.08) issues.push(`${label}: ${m.width}x${m.height} source in a ${project.width}x${project.height} frame shows black bars; set fit "cover" to fill the frame.`);
    }
    // cutting through sound: loud at the in or out point of footage/audio
    if ((c.type === 'video' && m?.hasAudio && !muted.has(c.track) && (c.volume ?? 1) > 0) || c.type === 'audio') {
      const peaks = peaksOf(dir, c.src);
      const sp = c.speed ?? 1;
      const inT = (c.trimBefore ?? 0) / fps;
      const outT = inT + (c.duration * sp) / fps;
      const words = cachedWords(dir, c.src);
      const wIn = c.trimBefore > 0 && wordAt(words, inT);
      const wOut = outT < (m?.duration ?? Infinity) - 0.1 && wordAt(words, outT);
      if (wIn) issues.push(`${label} starts inside the word "${wIn.word}" (source ${wIn.start}-${wIn.end}s); start at ${r2(Math.max(0, wIn.start - 0.05))}s or after ${wIn.end}s.`);
      else if (!words && c.trimBefore > 0 && levelAt(peaks, inT) > 0.45) issues.push(`${label} starts in the middle of sound at source ${r2(inT)}s (likely a clipped word); move the in point into a pause.`);
      if (wOut) issues.push(`${label} ends inside the word "${wOut.word}" (source ${wOut.start}-${wOut.end}s); end at ${r2(wOut.end + 0.08)}s or before ${wOut.start}s.`);
      else if (!words && outT < (m?.duration ?? Infinity) - 0.1 && levelAt(peaks, outT) > 0.45) issues.push(`${label} ends in the middle of sound at source ${r2(outT)}s (likely a clipped word); move the out point into a pause or add a short fadeOut.`);
    }
  }
  // the same source continuing on the next clip with a small skip reads as a jump cut
  const byTrack = {};
  for (const c of clips.filter((x) => x.type === 'video')) (byTrack[c.track] ??= []).push(c);
  for (const list of Object.values(byTrack)) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) {
      const [a, b] = [list[i - 1], list[i]];
      const skip = (b.trimBefore ?? 0) - ((a.trimBefore ?? 0) + a.duration * (a.speed ?? 1));
      if (a.src === b.src && b.start === a.start + a.duration && skip > 0 && skip < fps * 1.5 && (a.motion ?? 'none') === (b.motion ?? 'none') && (a.scale ?? 1) === (b.scale ?? 1)) issues.push(`Jump cut at ${sec(b.start)}s: same shot of ${a.src} skips ${sec(skip)}s. Fine for talking-head pacing; otherwise cover it with a different shot or a punch-in (scale 1.15).`);
    }
  }
  if (!project.clips.some((c) => c.type === 'audio' || (c.type === 'video' && project.media?.find((x) => x.src === c.src)?.hasAudio))) issues.push('No sound anywhere: social video almost always needs music, voice or footage sound.');
  // finishing: a talking cut needs a music bed, ducking, captions, and transitions where the take changes
  const talk = clips.filter((c) => c.type === 'video' && !muted.has(c.track) && (c.volume ?? 1) > 0 && project.media?.find((x) => x.src === c.src)?.hasAudio && c.role !== 'music');
  const talkSecs = talk.reduce((n, c) => n + c.duration, 0) / fps;
  const music = clips.filter((c) => c.type === 'audio' && (c.role === 'music' || c.duck !== undefined));
  if (talkSecs > 8 && !music.length) issues.push(`No music bed under ${Math.round(talkSecs)}s of talking footage: lay in a real track (search_free_music or Epidemic; it is ducked under the voice).`);
  if (music.some((c) => /\(placeholder\)/.test(c.name ?? ''))) issues.push('The music is a synthesized placeholder: replace it with a real track (search_free_music or Epidemic) before export.');
  if (music.length && talkSecs > 3 && music.some((c) => !c.volumeKeys?.length)) issues.push('Music is not ducked under the voice: set duck on the music clip or call duck_music.');
  if (talkSecs > 8 && !clips.some((c) => c.type === 'captions')) issues.push('Spoken footage has no captions: call add_captions.');
  for (const list of Object.values(byTrack)) {
    const hard = list.filter((b, i) => i > 0 && list[i - 1].start + list[i - 1].duration === b.start && list[i - 1].src !== b.src && !b.transitionIn);
    if (hard.length >= 2) issues.push(`${hard.length} hard cuts between different takes/shots show the change (${hard.slice(0, 6).map((b) => `${sec(b.start)}s`).join(', ')}${hard.length > 6 ? '…' : ''}): run smooth_cuts or set transitionIn on those clips.`);
  }
  return issues;
}
