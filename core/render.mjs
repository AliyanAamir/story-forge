// Export and stills with the HyperFrames producer (@hyperframes/producer), in process.
// index.html is composed from project.json first (core/compose.mjs); the producer seeks it frame by frame in the
// headless Chrome shipped with the app (vendor/chrome) and encodes with the bundled ffmpeg. No network, no CLI.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {execFile, execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {composeProject} from './compose.mjs';
import {syncKit} from './kit.mjs';
import {ffmpegPath, ffprobePath, chromePath} from './engine-env.mjs';
import {listUserFontFiles} from './project.mjs';

const run = promisify(execFile);
let producer = null;
const hf = async () => (producer ??= await import('@hyperframes/producer'));

// Export formats. crf by quality where the codec supports it (lower = better).
export const FORMATS = {
  mp4: {label: 'MP4 · H.264', note: 'Plays everywhere', ext: 'mp4', hf: 'mp4', crf: {high: 16, standard: 20, small: 26}},
  hevc: {label: 'MP4 · HEVC', note: 'Same quality, about half the size', ext: 'mp4', hf: 'mp4', hevc: {high: 20, standard: 24, small: 30}},
  prores: {label: 'MOV · ProRes 422', note: 'For Final Cut, Premiere, Resolve', ext: 'mov', hf: 'mov'},
  webm: {label: 'WebM · VP9', note: 'For websites', ext: 'webm', hf: 'webm', crf: {high: 24, standard: 31, small: 40}},
  gif: {label: 'GIF', note: 'Loops in chats and docs, 15 fps', ext: 'gif', hf: 'gif'},
  mp3: {label: 'MP3', note: 'Audio only', ext: 'mp3', audio: true},
  wav: {label: 'WAV', note: 'Audio only, lossless', ext: 'wav', audio: true},
};
export const SCALES = [0.5, 1, 1.5, 2];
export const QUALITIES = ['high', 'standard', 'small'];

const ffmpeg = (args, opts = {}) => run(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], {maxBuffer: 1 << 26, ...opts});
// a source frame as a still (transition rolls past the media's ends)
const extract = (src, seconds, out) => {
  try {
    execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(Math.max(0, seconds)), '-i', src, '-frames:v', '1', '-q:v', '3', out], {stdio: 'ignore'});
  } catch {}
};

// Writes the composition the producer renders: <dir>/<entry>, next to project.json so its paths resolve.
export function prepare(dir, project, {entry = 'index.html', silent = false} = {}) {
  syncKit(dir, listUserFontFiles(dir), project.theme);
  const r = composeProject(dir, project, {extract, silent});
  const file = path.join(dir, entry);
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== r.html) fs.writeFileSync(file, r.html);
  return {entry, frames: r.frames, html: r.html};
}

async function job(cfg) {
  const {createRenderJob, resolveConfig} = await hf();
  return createRenderJob({
    hdrMode: 'force-sdr',
    strictness: 'best-effort',
    producerConfig: resolveConfig({chromePath: chromePath(), browserGpuMode: 'hardware', enableBrowserPool: true}),
    logger: quietLogger,
    ...cfg,
  });
}
const quietLogger = {debug() {}, info() {}, warn(...a) { if (process.env.STORYFORGE_DEBUG) console.warn('[hf]', ...a); }, error(...a) { console.error('[hf]', ...a); }, child() { return quietLogger; }};

// Renders running at the same moment, whoever asked for them. Five Builders looking at their frames while the Editor
// watches the cut used to start fifteen browsers at once: the Mac ran out of memory and every one of them crawled.
export const RENDERS_AT_ONCE = Number(process.env.SF_RENDERS) || 3;
let rendering = 0;
const waiting = [];
export async function inTurn(fn, signal) {
  if (signal?.aborted) throw new Error('Export stopped');
  if (rendering < RENDERS_AT_ONCE) rendering++;
  else await new Promise((res, rej) => {
    const drop = () => (waiting.splice(waiting.indexOf(go), 1), rej(new Error('Export stopped')));
    const go = () => (signal?.removeEventListener('abort', drop), res());
    waiting.push(go);
    signal?.addEventListener('abort', drop, {once: true});
  });
  try {
    return await fn();
  } finally {
    waiting.length ? waiting.shift()() : rendering--; // the place goes straight to the next in line
  }
}

// One render job to outPath. onJob(job) sees progress.
const execute = (dir, cfg, outPath, opts = {}) => inTurn(() => executeNow(dir, cfg, outPath, opts), opts.signal);
async function executeNow(dir, cfg, outPath, {signal, onJob} = {}) {
  const {executeRenderJob, RenderCancelledError} = await hf();
  const j = await job(cfg);
  try {
    await executeRenderJob(j, dir, outPath, (jj) => onJob?.(jj), signal);
  } catch (e) {
    if (signal?.aborted || e instanceof RenderCancelledError) throw new Error('Export stopped');
    throw e;
  }
  return j;
}

// seconds of timeline per export piece
export const EXPORT_PIECE = 10;
const STAGE = {capture: 'rendering', encode: 'encoding', assemble: 'muxing'};

// seconds per piece of the Critic's cut: at half the frames a piece can be longer (35 s in one go was measured)
const PREVIEW_PIECE = 24;

// The whole timeline's sound, mixed by the engine in a second or two. 6 dB down, so loud moments are not clipped: the
// Critic's file gets its loudness set afterwards. null when it cannot be mixed apart (a scene with its own sound).
async function mixSound(dir, project, html, seconds, work, signal) {
  const own = project.clips.some((c) => c.type === 'scene' && c.scene && fs.existsSync(path.join(dir, 'scenes', `${c.scene}.html`)) && /<audio\b|data-has-audio/.test(fs.readFileSync(path.join(dir, 'scenes', `${c.scene}.html`), 'utf8')));
  if (own) return null;
  const {parseAudioElements, processCompositionAudio} = await import('@hyperframes/engine');
  const parts = parseAudioElements(html);
  if (!parts.length) return null;
  const file = path.join(work, 'mix.wav');
  const r = await processCompositionAudio(parts, dir, path.join(work, 'sound'), file, seconds, signal, {audioGain: 0.5}, dir).catch(() => null);
  if (signal?.aborted) throw new Error('Export stopped');
  return r?.success ? file : null;
}

// preview: the cut for the Critic, not for the user: half the frames, a light encode, and the sound mixed once beside
// the picture. An export limits, encodes and measures the sound of every piece, in a browser of its own: on a busy Mac
// that took longer than the picture. Same picture size, same timing. (Pieces side by side were measured too and are
// slower: one piece uses every core. So was half the picture size: next to nothing saved.)
// motionBlur: HyperFrames' sub-frame motion blur (several moments inside each frame's shutter, averaged): slower,
// smoother on fast moves.
export async function renderProject(dir, project, {onProgress = () => {}, signal, format = 'mp4', scale = 1, quality = 'standard', motionBlur = false, preview = false} = {}) {
  const f = FORMATS[format];
  if (!f) throw new Error(`Unknown format ${format}`);
  if (!SCALES.includes(scale)) throw new Error('Unsupported resolution');
  if (!QUALITIES.includes(quality)) throw new Error('Unsupported quality');
  if (signal?.aborted) throw new Error('Export stopped');
  onProgress({progress: 0, stage: 'preparing'});
  let {entry, frames: total, html} = prepare(dir, project);
  fs.mkdirSync(path.join(dir, 'out'), {recursive: true});
  const out = path.join(dir, 'out', `${(project.title || 'video').replace(/[^\w-]+/g, '-')}-${Date.now()}.${f.ext}`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-render-'));
  try {
    if (f.audio) {
      // render a silent-video mp4 at the lowest cost, then keep only its audio
      const tmp = path.join(work, 'a.mp4');
      await execute(dir, {fps: project.fps, quality: 'draft', format: 'mp4', entryFile: entry}, tmp, {signal, onJob: (j) => onProgress({progress: (j.progress ?? 0) / 100 * 0.95, rendered: Math.round(((j.progress ?? 0) / 100) * total), total, stage: 'rendering'})});
      await ffmpeg(['-i', tmp, '-vn', ...(format === 'mp3' ? ['-c:a', 'libmp3lame', '-q:a', '2'] : ['-c:a', 'pcm_s16le']), out]);
    } else {
      const mix = preview && format === 'mp4' && scale === 1 ? await mixSound(dir, project, html, total / project.fps, work, signal) : null;
      if (mix) entry = prepare(dir, project, {entry: 'critic.html', silent: true}).entry;
      const raw = mix || f.hevc || scale !== 1 ? path.join(work, `r.${f.ext}`) : out;
      const cfg = {
        fps: format === 'gif' ? 15 : preview && project.fps >= 24 ? Math.round(project.fps / 2) : project.fps,
        quality: preview ? 'draft' : quality === 'small' ? 'standard' : 'high',
        format: f.hf,
        entryFile: entry,
        ...(f.crf && {crf: f.crf[quality]}),
        ...(f.hevc && {crf: 12}),
        ...(format === 'prores' && {proresProfile: '422'}),
        ...(format === 'gif' && {gifLoop: 0}),
        ...(motionBlur && {motionBlur: {samplesPerFrame: quality === 'high' ? 12 : 8, shutterAngle: 180}}),
      };
      const share = raw === out ? 1 : 0.9;
      const seconds = total / project.fps;
      const size = mix ? PREVIEW_PIECE : EXPORT_PIECE;
      if (f.hf === 'mp4' && seconds > size * 1.5) {
        // A long timeline rendered as one job slows down frame after frame (a 50 s reel took 23 minutes); the same
        // reel in short pieces takes about 3. The pieces are frame-exact ranges, joined without re-encoding the picture.
        const n = Math.ceil(seconds / size);
        const list = [];
        for (let i = 0; i < n; i++) {
          if (signal?.aborted) throw new Error('Export stopped');
          const piece = path.join(work, `p${String(i).padStart(3, '0')}.mp4`);
          const from = i * size, to = Math.min(seconds, from + size);
          await execute(dir, {...cfg, range: {startSeconds: from, endSeconds: to}}, piece, {signal, onJob: (j) => {
            const done = (i + (j.progress ?? 0) / 100) / n;
            onProgress({progress: done * share * 0.97, rendered: Math.round(done * total), total, stage: 'rendering'});
          }});
          list.push(`file '${piece.replace(/'/g, "'\\''")}'`);
        }
        onProgress({progress: share * 0.98, rendered: total, total, stage: 'muxing'});
        const listFile = path.join(work, 'pieces.txt');
        fs.writeFileSync(listFile, list.join('\n') + '\n');
        // the sound is re-encoded once across the joins so no piece boundary clicks
        await ffmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-map', '0:v', '-map', '0:a?', '-c:v', 'copy', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-b:a', '192k', ...(raw === out ? ['-movflags', '+faststart'] : []), raw]);
      } else {
        await execute(dir, cfg, raw, {signal, onJob: (j) => onProgress({progress: ((j.progress ?? 0) / 100) * share, rendered: Math.round(((j.progress ?? 0) / 100) * total), total, stage: STAGE[j.stageProgress?.stage] ?? 'rendering'})});
      }
      if (mix) {
        await ffmpeg(['-i', raw, '-i', mix, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]);
      } else if (raw !== out) {
        onProgress({progress: 0.92, rendered: total, total, stage: 'encoding'});
        const vf = scale !== 1 ? ['-vf', `scale=${Math.round((project.width * scale) / 2) * 2}:${Math.round((project.height * scale) / 2) * 2}:flags=lanczos`] : [];
        const v = f.hevc ? ['-c:v', 'libx265', '-crf', String(f.hevc[quality]), '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p']
          : format === 'mp4' ? ['-c:v', 'libx264', '-crf', String(f.crf[quality]), '-pix_fmt', 'yuv420p']
          : format === 'webm' ? ['-c:v', 'libvpx-vp9', '-crf', String(f.crf[quality]), '-b:v', '0']
          : format === 'prores' ? ['-c:v', 'prores_ks', '-profile:v', '2']
          : [];
        await ffmpeg(['-i', raw, ...vf, ...v, ...(format === 'gif' ? [] : ['-c:a', 'copy']), ...(f.ext === 'mp4' ? ['-movflags', '+faststart'] : []), out]);
      }
    }
    onProgress({progress: 1, rendered: total, total, stage: 'done'});
    return out;
  } catch (e) {
    fs.rmSync(out, {force: true});
    if (signal?.aborted) throw new Error('Export stopped');
    throw e;
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
    if (entry === 'critic.html') fs.rmSync(path.join(dir, entry), {force: true});
  }
}

// One frame of the timeline as a full-size PNG.
// A single frame that never arrives (a scene that never settles, media that never loads) used to hold its caller,
// and the agent waiting on it, for ever: every frame has a time limit and can be stopped.
export const FRAME_TIMEOUT = 150000;
// The limit starts when the frame's turn comes, not while it waits in line.
const frameToPng = (dir, project, entry, frame, file, opts = {}) => inTurn(() => frameNow(dir, project, entry, frame, file, opts), opts.signal);
async function frameNow(dir, project, entry, frame, file, {signal, timeout = FRAME_TIMEOUT} = {}) {
  if (signal?.aborted) throw new Error('Stopped');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-still-'));
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  signal?.addEventListener('abort', onAbort, {once: true});
  let late = false, timer;
  try {
    const t = frame / project.fps;
    const run = executeNow(dir, {fps: project.fps, quality: 'high', format: 'png-sequence', entryFile: entry, range: {startSeconds: t, endSeconds: t + 1 / project.fps}}, work, {signal: stop.signal});
    run.catch(() => {});
    // the race ends the wait even when the renderer does not honour the cancel
    await Promise.race([run, new Promise((_, rej) => {
      timer = setTimeout(() => { late = true; stop.abort(); rej(new Error(`Frame ${frame} took more than ${Math.round(timeout / 1000)} s to render and was given up`)); }, timeout);
      stop.signal.addEventListener('abort', () => !late && rej(new Error('Stopped')), {once: true});
    })]);
    const png = fs.readdirSync(work).filter((f) => f.endsWith('.png')).sort()[0];
    if (!png) throw new Error(`No frame rendered at ${frame}`);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.copyFileSync(path.join(work, png), file);
    return file;
  } catch (e) {
    if (late) throw new Error(`Frame ${frame} took more than ${Math.round(timeout / 1000)} s to render and was given up`);
    if (signal?.aborted) throw new Error('Stopped');
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    fs.rmSync(work, {recursive: true, force: true});
  }
}
const clampFrame = (project, f) => Math.max(0, Math.min(Math.round(f), Math.max(0, project.frames ?? Infinity)));
const toImage = async (png, out, width, jpeg) => ffmpeg(['-i', png, ...(width ? ['-vf', `scale=${Math.round(width / 2) * 2}:-2:flags=lanczos`] : []), ...(jpeg ? ['-q:v', '4'] : []), out]);

// Frames for the reviewer: start, middle and end of each clip, written to .cache/frames/<Scene>-<n>.png
export async function renderClipFrames(dir, project, clips, opts = {}) {
  const {entry} = prepare(dir, project);
  const outDir = path.join(dir, '.cache', 'frames');
  fs.mkdirSync(outDir, {recursive: true});
  for (const c of clips) {
    const frames = [c.start + 5, c.start + Math.floor(c.duration / 2), c.start + c.duration - 3].map((f) => Math.min(Math.max(f, c.start), c.start + c.duration - 1));
    for (const [i, frame] of frames.entries()) {
      const tmp = path.join(outDir, `.${c.scene}-${i + 1}.full.png`);
      await frameToPng(dir, project, entry, frame, tmp, opts);
      await toImage(tmp, path.join(outDir, `${c.scene}-${i + 1}.png`), project.width / 2);
      fs.rmSync(tmp, {force: true});
    }
  }
}

export const STILLS_AT_ONCE = Number(process.env.SF_STILLS) || 3;
// Stills at given timeline frames for agents that check their own cut: small JPEGs.
export async function renderStills(dir, project, frames, {width = 360, sub = 'watch', signal} = {}) {
  const {entry} = prepare(dir, project);
  // each caller gets its own folder: parallel builders and the editor must not wipe each other's frames
  const outDir = path.join(dir, '.cache', sub.replace(/[^\w-]/g, '_'));
  fs.rmSync(outDir, {recursive: true, force: true});
  fs.mkdirSync(outDir, {recursive: true});
  // a few frames render at once (each is its own short job in the shared browser pool); the list keeps its order
  const out = frames.map((frame) => ({frame, file: path.join(outDir, `f${String(frame).padStart(6, '0')}.jpeg`)}));
  let next = 0;
  const worker = async () => {
    while (next < out.length) {
      const {frame, file} = out[next++];
      const tmp = path.join(outDir, `.f${frame}.png`);
      await frameToPng(dir, project, entry, clampFrame(project, frame), tmp, {signal});
      await toImage(tmp, file, Math.min(project.width, width), true);
      fs.rmSync(tmp, {force: true});
    }
  };
  await Promise.all(Array.from({length: Math.min(STILLS_AT_ONCE, out.length)}, worker));
  return out;
}

// One full-size PNG of the timeline at `frame` (graphics, captions and grade included): thumbnails and cover images.
export async function exportStill(dir, project, frame, file) {
  const {entry} = prepare(dir, project);
  return frameToPng(dir, project, entry, frame, file);
}

export {ffprobePath};
