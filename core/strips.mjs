// Filmstrips for the timeline: frames of a video file sampled across its whole length, made once and cached in
// .cache/strips/<file>/ (0001.jpg … plus strip.json). The timeline lays them along each clip by its trim and speed,
// and shows a big one under the pointer on hover.
import fs from 'node:fs';
import path from 'node:path';
import {ff, probe} from './project.mjs';

const HEIGHT = 216; // big enough for the hover view, small enough to stay cheap
const MAX_FRAMES = 150;
const busy = new Map();

export function ensureStrip(dir, src) {
  const name = path.basename(String(src));
  const file = path.join(dir, 'public', 'media', name);
  const out = path.join(dir, '.cache', 'strips', name);
  const manifest = path.join(out, 'strip.json');
  if (fs.existsSync(manifest)) return Promise.resolve(JSON.parse(fs.readFileSync(manifest, 'utf8')));
  if (!fs.existsSync(file)) return Promise.reject(new Error(`No media ${name}`));
  const key = `${dir}|${name}`;
  if (busy.has(key)) return busy.get(key);
  const job = (async () => {
    const info = await probe(file);
    if (!info.hasVideo || info.isImage || !info.duration) throw new Error(`${name} has no video frames`);
    const step = Math.max(0.5, info.duration / MAX_FRAMES);
    fs.rmSync(out, {recursive: true, force: true});
    fs.mkdirSync(out, {recursive: true});
    // one frame every `step` seconds, starting at 0 (frame n is at (n - 1) * step)
    await ff('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vf', `fps=1/${step},scale=-2:${HEIGHT}`, '-q:v', '5', path.join(out, '%04d.jpg')], {maxBuffer: 1 << 24});
    const count = fs.readdirSync(out).filter((f) => f.endsWith('.jpg')).length;
    let width = Math.round(HEIGHT * 16 / 9);
    try {
      const {stdout} = await ff('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', path.join(out, '0001.jpg')]);
      width = JSON.parse(stdout).streams?.[0]?.width ?? width;
    } catch {}
    const m = {step, count, width, height: HEIGHT, duration: info.duration};
    fs.writeFileSync(manifest, JSON.stringify(m));
    return m;
  })().finally(() => busy.delete(key));
  busy.set(key, job);
  return job;
}
