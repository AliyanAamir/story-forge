// Cut the main subject out of a video clip, frame by frame, into a WebM with a transparent background.
// Stacked over the original clip it lets text and graphics sit between the background and the person.
// Only the part of the source the clip uses is processed. Frames go through rembg (core/rembg.mjs) in batches,
// the alpha is smoothed over neighbouring frames so the edge does not flicker, and the result is cached.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {ff} from './project.mjs';
import {cutoutSubjects} from './rembg.mjs';

// Video needs speed: u2net_human_seg cuts a person cleanly at ~0.3 s a frame (BiRefNet takes ~11 s).
// best = BiRefNet, for a short clip where the finest hair edge matters.
export const VIDEO_MODELS = {person: 'u2net_human_seg', object: 'isnet-general-use', best: 'birefnet-portrait'};
const BATCH = 48;
const MAX_HEIGHT = 1080;

// segment(pairs) is replaceable for tests; by default rembg
export async function matteClip(dir, clip, {fps, subject = 'person', say = () => {}, segment = (pairs) => cutoutSubjects(pairs, {model: VIDEO_MODELS[subject] ?? VIDEO_MODELS.person, say}), signal} = {}) {
  if (clip.type !== 'video' || !clip.src) throw new Error('Only video clips can have their subject cut out');
  const speed = clip.speed ?? 1;
  const from = (clip.trimBefore ?? 0) / fps;
  const secs = (clip.duration * speed) / fps;
  const key = crypto.createHash('sha1').update(JSON.stringify([clip.src, clip.trimBefore ?? 0, clip.duration, speed, fps, subject])).digest('hex').slice(0, 12);
  const name = `${path.basename(clip.src).replace(/\.\w+$/, '')}-subject-${key}.webm`;
  const out = path.join(dir, 'public', 'media', name);
  if (fs.existsSync(out)) {
    let top = null;
    try {
      top = JSON.parse(fs.readFileSync(`${out}.json`, 'utf8')).top;
    } catch {}
    return {src: `media/${name}`, file: out, cached: true, top};
  }

  const work = path.join(dir, '.cache', 'matte', key);
  const inDir = path.join(work, 'in'), cutDir = path.join(work, 'cut');
  fs.rmSync(work, {recursive: true, force: true});
  fs.mkdirSync(inDir, {recursive: true});
  fs.mkdirSync(cutDir, {recursive: true});
  try {
    say('Reading the clip frames…');
    // one frame per timeline frame: the matte plays at speed 1 for the clip's whole length
    const rate = fps / speed;
    await ff('ffmpeg', ['-v', 'error', '-y', '-ss', from.toFixed(3), '-t', secs.toFixed(3), '-i', path.join(dir, 'public', clip.src),
      '-vf', `fps=${rate},scale=-2:'min(${MAX_HEIGHT},ih)'`, '-start_number', '0', path.join(inDir, '%05d.png')], {timeout: 20 * 60 * 1000});
    const frames = fs.readdirSync(inDir).filter((f) => f.endsWith('.png')).sort();
    if (!frames.length) throw new Error('No frames could be read from the clip');
    const tops = [];
    for (let i = 0; i < frames.length; i += BATCH) {
      if (signal?.aborted) throw new Error('Stopped');
      const part = frames.slice(i, i + BATCH);
      say(`Cutting out the subject: frame ${i + 1}-${i + part.length} of ${frames.length}…`);
      const res = await segment(part.map((f) => [path.join(inDir, f), path.join(cutDir, f)]));
      // where the top of the subject (the head) sits, as a fraction of the frame height
      for (const r of res ?? []) if (r?.box && r.height) tops.push(r.box[1] / r.height);
    }
    const done = fs.readdirSync(cutDir).filter((f) => f.endsWith('.png'));
    if (done.length < frames.length) throw new Error(`Only ${done.length} of ${frames.length} frames were cut out`);
    say('Smoothing the edges and saving the cut-out video…');
    fs.mkdirSync(path.dirname(out), {recursive: true});
    // split colour and alpha, average the alpha over 3 frames and soften it 1px (no edge flicker), merge, encode with alpha
    await ff('ffmpeg', ['-v', 'error', '-y', '-framerate', String(fps), '-start_number', '0', '-i', path.join(cutDir, '%05d.png'),
      '-filter_complex', '[0:v]format=rgba,split[c][a];[a]alphaextract,tmix=frames=3,gblur=sigma=0.8[m];[c][m]alphamerge,format=yuva420p[v]',
      '-map', '[v]', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '28', '-row-mt', '1', '-auto-alt-ref', '0', '-metadata:s:v:0', 'alpha_mode=1', out], {timeout: 30 * 60 * 1000});
    const top = tops.length ? tops.sort((a, b) => a - b)[Math.floor(tops.length / 2)] : null;
    if (top !== null) fs.writeFileSync(`${out}.json`, JSON.stringify({top}));
    return {src: `media/${name}`, file: out, frames: frames.length, cached: false, top};
  } catch (e) {
    fs.rmSync(out, {force: true});
    throw e;
  } finally {
    // frames are large: never keep them
    fs.rmSync(work, {recursive: true, force: true});
  }
}
