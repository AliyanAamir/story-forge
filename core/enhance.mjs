// Footage clean-up for phone and messaging-app video: stabilize (two-pass vid.stab), denoise, upscale and sharpen,
// written as a new file so the original stays untouched. All local ffmpeg, no model downloads.
import fs from 'node:fs';
import path from 'node:path';
import {ff, probe} from './project.mjs';

export const STABILIZE = ['off', 'smooth', 'locked'];
export const DENOISE = ['off', 'light', 'strong'];

// the filter chain after stabilization: denoise first (so sharpening doesn't amplify noise), then upscale, then sharpen
export function chain({denoise = 'light', sharpen = 0.5, width, height, maxSide = 1920}) {
  const f = [];
  if (denoise === 'light') f.push('hqdn3d=2:1.5:4:3');
  if (denoise === 'strong') f.push('nlmeans=s=3:p=7:r=9', 'hqdn3d=1.5:1.5:3:3');
  // upscale so the long side reaches maxSide (even sizes for x264); never downscale here
  const long = Math.max(width, height);
  if (long < maxSide) {
    const k = maxSide / long;
    const w = Math.round((width * k) / 2) * 2;
    const h = Math.round((height * k) / 2) * 2;
    f.push(`scale=${w}:${h}:flags=lanczos+accurate_rnd+full_chroma_int`);
  }
  if (sharpen > 0) f.push(`cas=${Math.min(1, 0.25 + sharpen * 0.6).toFixed(2)}`, `unsharp=5:5:${(sharpen * 0.6).toFixed(2)}:5:5:0`);
  f.push('format=yuv420p');
  return f;
}

// input/output are absolute paths. Returns {width, height, duration, steps}.
export async function enhanceVideo(input, output, {stabilize = 'smooth', denoise = 'light', sharpen = 0.5, maxSide = 1920, signal} = {}) {
  const info = await probe(input);
  if (!info.hasVideo || info.isImage) throw new Error('Not a video file');
  if (info.duration > 180) throw new Error('Clean footage up to 3 minutes at a time; split the source first');
  // the displayed size (rotation applied), so a vertical phone clip upscales on its long side
  const {stdout} = await ff('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation', '-of', 'json', input]).catch(() => ({stdout: '{}'}));
  const s = JSON.parse(stdout || '{}').streams?.[0] ?? {};
  const rot = Math.abs(Number(s.side_data_list?.find((d) => d.rotation != null)?.rotation ?? 0)) % 180 === 90;
  const width = rot ? s.height : s.width;
  const height = rot ? s.width : s.height;
  if (!width || !height) throw new Error('Could not read the video size');
  fs.mkdirSync(path.dirname(output), {recursive: true});
  const steps = [];
  const pre = [];
  const trf = `${output}.trf`;
  try {
    if (stabilize !== 'off') {
      const tripod = stabilize === 'locked' ? ':tripod=1' : '';
      await ff('ffmpeg', ['-v', 'error', '-y', '-i', input, '-vf', `vidstabdetect=shakiness=7:accuracy=15:stepsize=6${tripod}:result=${trf}`, '-f', 'null', '-'], {signal, timeout: 15 * 60 * 1000});
      // optzoom=1 zooms just enough to hide the moving borders; smoothing is in frames either side
      // cap the correction (about 3% of the frame, ~1.5°) so the zoom that hides the borders stays small: a big zoom
      // on low-resolution footage softens it more than the shake hurts
      const cap = `maxshift=${Math.round(Math.min(width, height) * 0.03)}:maxangle=0.025`;
      pre.push(stabilize === 'locked' ? `vidstabtransform=input=${trf}:tripod=1:${cap}:optzoom=1:interpol=bicubic` : `vidstabtransform=input=${trf}:smoothing=12:${cap}:optzoom=1:interpol=bicubic`);
      steps.push(stabilize === 'locked' ? 'locked off (tripod)' : 'stabilized');
    }
    const vf = [...pre, ...chain({denoise, sharpen, width, height, maxSide})].join(',');
    if (denoise !== 'off') steps.push(`denoised (${denoise})`);
    if (Math.max(width, height) < maxSide) steps.push(`upscaled ${width}×${height} → long side ${maxSide}`);
    if (sharpen > 0) steps.push('sharpened');
    await ff('ffmpeg', ['-v', 'error', '-y', '-i', input, '-vf', vf, '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', '-map_metadata', '-1', output], {signal, timeout: 30 * 60 * 1000});
  } finally {
    fs.rmSync(trf, {force: true});
  }
  const out = await probe(output);
  return {duration: out.duration, steps};
}
