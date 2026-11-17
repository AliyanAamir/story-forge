import path from 'node:path';
import fs from 'node:fs';
import {bundle} from '@remotion/bundler';
import {renderMedia, renderStill, selectComposition} from '@remotion/renderer';

export const prepare = async (dir, project) => {
  const serveUrl = await bundle({entryPoint: path.join(dir, 'src/index.ts'), publicDir: path.join(dir, 'public')});
  const inputProps = {project};
  const composition = await selectComposition({serveUrl, id: 'Video', inputProps});
  return {serveUrl, inputProps, composition};
};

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

export async function renderProject(dir, project, {onProgress = () => {}, signal, format = 'mp4', scale = 1, quality = 'standard'} = {}) {
  const f = FORMATS[format];
  if (!f) throw new Error(`Unknown format ${format}`);
  if (!SCALES.includes(scale)) throw new Error('Unsupported resolution');
  if (!QUALITIES.includes(quality)) throw new Error('Unsupported quality');
  const {serveUrl, inputProps, composition} = await prepare(dir, project);
  fs.mkdirSync(path.join(dir, 'out'), {recursive: true});
  const outputLocation = path.join(dir, 'out', `${(project.title || 'video').replace(/[^\w-]+/g, '-')}-${Date.now()}.${f.ext}`);
  let cancel;
  const cancelSignal = (fn) => (cancel = fn);
  signal?.addEventListener('abort', () => cancel?.());
  await renderMedia({
    composition,
    serveUrl,
    inputProps,
    codec: f.codec,
    outputLocation,
    cancelSignal,
    onProgress: ({progress}) => onProgress(progress),
    ...(!f.audio && {scale}),
    ...(f.crf && {crf: f.crf[quality]}),
    ...(f.codec === 'prores' && {proResProfile: 'standard'}),
    ...(f.everyNthFrame && {everyNthFrame: f.everyNthFrame}),
  });
  return outputLocation;
}

// Frames for the reviewer: start, middle and end of each clip, written to .cache/frames/<Scene>-<n>.png
export async function renderClipFrames(dir, project, clips) {
  const {serveUrl, inputProps, composition} = await prepare(dir, project);
  const outDir = path.join(dir, '.cache', 'frames');
  fs.mkdirSync(outDir, {recursive: true});
  for (const c of clips) {
    const frames = [c.start + 5, c.start + Math.floor(c.duration / 2), c.start + c.duration - 3].map((f) => Math.min(Math.max(f, c.start), c.start + c.duration - 1));
    for (const [i, frame] of frames.entries()) {
      await renderStill({composition, serveUrl, inputProps, frame, output: path.join(outDir, `${c.scene}-${i + 1}.png`), scale: 0.5});
    }
  }
}

// Stills at given timeline frames for agents that check their own cut: small JPEGs, one bundle for all.
export async function renderStills(dir, project, frames, {width = 360, prepared} = {}) {
  const {serveUrl, inputProps, composition} = prepared ?? (await prepare(dir, project));
  const outDir = path.join(dir, '.cache', 'watch');
  fs.rmSync(outDir, {recursive: true, force: true});
  fs.mkdirSync(outDir, {recursive: true});
  const scale = Math.min(1, width / project.width);
  const out = [];
  for (const frame of frames) {
    const file = path.join(outDir, `f${String(frame).padStart(6, '0')}.jpeg`);
    await renderStill({composition, serveUrl, inputProps, frame, output: file, scale, imageFormat: 'jpeg', jpegQuality: 70});
    out.push({frame, file});
  }
  return out;
}
