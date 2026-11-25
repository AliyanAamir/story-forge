import path from 'node:path';
import fs from 'node:fs';
import {bundle} from '@remotion/bundler';
import {makeCancelSignal, renderMedia, renderStill, selectComposition} from '@remotion/renderer';

// The bundle links to the project's media instead of copying it (media can be gigabytes),
// and is deleted after the render: every render used to leave a full copy of the media in the temp folder.
export const prepare = async (dir, project) => {
  const serveUrl = await bundle({entryPoint: path.join(dir, 'src/index.ts'), publicDir: path.join(dir, 'public'), symlinkPublicDir: true});
  const inputProps = {project};
  try {
    const composition = await selectComposition({serveUrl, id: 'Video', inputProps, timeoutInMilliseconds: TIMEOUT, chromiumOptions});
    return {serveUrl, inputProps, composition};
  } catch (e) {
    release({serveUrl});
    throw e;
  }
};
export const release = ({serveUrl} = {}) => {
  if (serveUrl && !/^https?:/.test(serveUrl)) fs.rmSync(serveUrl, {recursive: true, force: true});
};

// Phone footage is often HEVC with a keyframe every few seconds, so a frame that stacks several videos
// (freeze-frames seek far from the playing video) can take well over Remotion's 30s default to decode.
export const TIMEOUT = 5 * 60 * 1000;
// Draw with the GPU: headless Chrome otherwise paints blur, filters and SVG on the CPU (10x+ slower for designed scenes).
const chromiumOptions = {gl: 'angle'};

// Export formats. crf by quality where the codec supports it (lower = better).
export const FORMATS = {
  mp4: {label: 'MP4 · H.264', note: 'Plays everywhere', codec: 'h264', ext: 'mp4', crf: {high: 16, standard: 20, small: 26}},
  hevc: {label: 'MP4 · HEVC', note: 'Same quality, about half the size', codec: 'h265', ext: 'mp4', crf: {high: 20, standard: 24, small: 30}},
  prores: {label: 'MOV · ProRes 422', note: 'For Final Cut, Premiere, Resolve', codec: 'prores', ext: 'mov'},
  webm: {label: 'WebM · VP9', note: 'For websites', codec: 'vp9', ext: 'webm', crf: {high: 24, standard: 31, small: 40}},
  gif: {label: 'GIF', note: 'Loops in chats and docs, 15 fps', codec: 'gif', ext: 'gif', everyNthFrame: 2},
  mp3: {label: 'MP3', note: 'Audio only', codec: 'mp3', ext: 'mp3', audio: true},
  wav: {label: 'WAV', note: 'Audio only, lossless', codec: 'wav', ext: 'wav', audio: true},
};
export const SCALES = [0.5, 1, 1.5, 2];
export const QUALITIES = ['high', 'standard', 'small'];

// Resolves with p, or rejects with "Export stopped" as soon as signal aborts.
const untilAborted = (p, signal) => !signal ? p : new Promise((resolve, reject) => {
  if (signal.aborted) return reject(new Error('Export stopped'));
  const stop = () => reject(new Error('Export stopped'));
  signal.addEventListener('abort', stop, {once: true});
  p.then((v) => (signal.removeEventListener('abort', stop), resolve(v)), (e) => (signal.removeEventListener('abort', stop), reject(e)));
});

export async function renderProject(dir, project, {onProgress = () => {}, signal, format = 'mp4', scale = 1, quality = 'standard'} = {}) {
  const f = FORMATS[format];
  if (!f) throw new Error(`Unknown format ${format}`);
  if (!SCALES.includes(scale)) throw new Error('Unsupported resolution');
  if (!QUALITIES.includes(quality)) throw new Error('Unsupported quality');
  if (signal?.aborted) throw new Error('Export stopped');
  onProgress({progress: 0, stage: 'preparing'});
  // bundling can take a while and cannot be interrupted: on cancel, stop waiting at once and clean up when it lands
  const preparing = prepare(dir, project);
  let prepared;
  try {
    prepared = await untilAborted(preparing, signal);
  } catch (e) {
    if (signal?.aborted) preparing.then(release, () => {});
    throw e;
  }
  const {serveUrl, inputProps, composition} = prepared;
  let outputLocation;
  try {
  // stopped while bundling: never start the browser
  if (signal?.aborted) throw new Error('Export stopped');
  fs.mkdirSync(path.join(dir, 'out'), {recursive: true});
  outputLocation = path.join(dir, 'out', `${(project.title || 'video').replace(/[^\w-]+/g, '-')}-${Date.now()}.${f.ext}`);
  const {cancelSignal, cancel} = makeCancelSignal();
  signal?.addEventListener('abort', () => cancel(), {once: true});
  // the render itself is raced too, so a cancel answers right away even if Chrome takes a moment to wind down
  await untilAborted(renderMedia({
    composition,
    serveUrl,
    inputProps,
    codec: f.codec,
    outputLocation,
    cancelSignal,
    timeoutInMilliseconds: TIMEOUT,
    chromiumOptions,
    onProgress: ({progress, renderedFrames, encodedFrames, stitchStage}) => onProgress({progress, rendered: renderedFrames, encoded: encodedFrames, total: composition.durationInFrames, stage: stitchStage === 'muxing' ? 'muxing' : 'rendering'}),
    ...(!f.audio && {scale}),
    ...(f.crf && {crf: f.crf[quality]}),
    ...(f.codec === 'prores' && {proResProfile: 'standard'}),
    ...(f.everyNthFrame && {everyNthFrame: f.everyNthFrame}),
  }), signal);
  return outputLocation;
  } catch (e) {
    if (signal?.aborted) {
      if (outputLocation) fs.rmSync(outputLocation, {force: true});
      throw new Error('Export stopped');
    }
    throw e;
  } finally {
    release(prepared);
  }
}

// Frames for the reviewer: start, middle and end of each clip, written to .cache/frames/<Scene>-<n>.png
export async function renderClipFrames(dir, project, clips) {
  const prepared = await prepare(dir, project);
  const {serveUrl, inputProps, composition} = prepared;
  const outDir = path.join(dir, '.cache', 'frames');
  fs.mkdirSync(outDir, {recursive: true});
  try {
    for (const c of clips) {
      const frames = [c.start + 5, c.start + Math.floor(c.duration / 2), c.start + c.duration - 3].map((f) => Math.min(Math.max(f, c.start), c.start + c.duration - 1));
      for (const [i, frame] of frames.entries()) {
        await renderStill({composition, serveUrl, inputProps, frame, output: path.join(outDir, `${c.scene}-${i + 1}.png`), scale: 0.5, timeoutInMilliseconds: TIMEOUT, chromiumOptions});
      }
    }
  } finally {
    release(prepared);
  }
}

// Stills at given timeline frames for agents that check their own cut: small JPEGs, one bundle for all.
export async function renderStills(dir, project, frames, {width = 360, prepared, sub = 'watch'} = {}) {
  const own = !prepared;
  const p = prepared ?? (await prepare(dir, project));
  const {serveUrl, inputProps, composition} = p;
  try {
  // each caller gets its own folder: parallel builders and the editor must not wipe each other's frames
  const outDir = path.join(dir, '.cache', sub.replace(/[^\w-]/g, '_'));
  fs.rmSync(outDir, {recursive: true, force: true});
  fs.mkdirSync(outDir, {recursive: true});
  const scale = Math.min(1, width / project.width);
  const out = [];
  for (const frame of frames) {
    const file = path.join(outDir, `f${String(frame).padStart(6, '0')}.jpeg`);
    await renderStill({composition, serveUrl, inputProps, frame, output: file, scale, imageFormat: 'jpeg', jpegQuality: 70, timeoutInMilliseconds: TIMEOUT, chromiumOptions});
    out.push({frame, file});
  }
  return out;
  } finally {
    if (own) release(p);
  }
}

// One full-size PNG of the timeline at `frame` (graphics, captions and grade included): thumbnails and cover images.
export async function exportStill(dir, project, frame, file) {
  const p = await prepare(dir, project);
  try {
    await renderStill({composition: p.composition, serveUrl: p.serveUrl, inputProps: p.inputProps, frame, output: file, imageFormat: 'png', timeoutInMilliseconds: TIMEOUT, chromiumOptions});
    return file;
  } finally {
    release(p);
  }
}
