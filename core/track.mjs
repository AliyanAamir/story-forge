// Where the subject's head is through a clip, so the camera can follow it. The person is cut out on small frames
// (the same model as the subject matte), the head is the top of that shape, and the path is smoothed so the
// camera moves like an operator and not like a tracker: slow, late and without jitter.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {ff, ffmpegPath} from './project.mjs';
import {cutoutSubjects} from './rembg.mjs';
import {VIDEO_MODELS} from './matte.mjs';

const GW = 72;

// One alpha plane (w x h, 0-255) -> the head centre as fractions of the frame, or null when nobody is there.
export function headOf(a, w, h) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    let x0 = -1, x1 = -1, n = 0;
    for (let x = 0; x < w; x++) if (a[y * w + x] > 96) { if (x0 < 0) x0 = x; x1 = x; n++; }
    rows.push(n >= 2 ? [x0, x1] : null);
  }
  const top = rows.findIndex(Boolean);
  if (top < 0) return null;
  // the head is as wide as the widest row just under the crown; its height is a little more than that
  let wide = 0;
  for (let y = top; y < Math.min(h, top + Math.ceil(h * 0.1)); y++) if (rows[y]) wide = Math.max(wide, rows[y][1] - rows[y][0] + 1);
  const tall = Math.max(2, Math.min(h - top, Math.round(wide * 1.25)));
  let sx = 0, n = 0;
  for (let y = top; y < top + tall; y++) for (let x = 0; x < w; x++) if (a[y * w + x] > 96) { sx += x; n++; }
  if (!n) return null;
  return {x: (sx / n + 0.5) / w, y: (top + tall / 2) / h, size: wide / w};
}

// Moving average, run twice: removes tracker jitter and gives the path soft starts and stops.
export function smoothPath(pts, radius) {
  const pass = (list) => list.map((p, i) => {
    let x = 0, y = 0, n = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(list.length - 1, i + radius); j++) { x += list[j].x; y += list[j].y; n++; }
    return {...p, x: x / n, y: y / n};
  });
  return radius > 0 ? pass(pass(pts)) : pts;
}

const raw = (args) => new Promise((res, rej) => execFile(ffmpegPath(), args, {encoding: 'buffer', maxBuffer: 1 << 28}, (e, out) => (e ? rej(e) : res(out))));

// points: [{at, x, y}] every `every` timeline frames from the clip start, x/y the head centre as 0-1 of the frame.
export async function trackHead(dir, clip, {fps, every = 2, say = () => {}, segment = (pairs) => cutoutSubjects(pairs, {model: VIDEO_MODELS.person, say})} = {}) {
  if (clip.type !== 'video' || !clip.src) throw new Error('Only video clips can be tracked');
  const speed = clip.speed ?? 1;
  const key = crypto.createHash('sha1').update(`${clip.src}|${clip.trimBefore ?? 0}|${clip.duration}|${speed}|${every}`).digest('hex').slice(0, 12);
  const file = path.join(dir, '.cache', 'track', `${key}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const work = path.join(dir, '.cache', 'track', key);
  const inDir = path.join(work, 'in'), cutDir = path.join(work, 'cut');
  fs.rmSync(work, {recursive: true, force: true});
  fs.mkdirSync(inDir, {recursive: true});
  fs.mkdirSync(cutDir, {recursive: true});
  try {
    say('Finding the subject through the shot…');
    await ff('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-ss', ((clip.trimBefore ?? 0) / fps).toFixed(3), '-t', ((clip.duration * speed) / fps).toFixed(3), '-i', path.join(dir, 'public', clip.src),
      '-vf', `fps=${fps / speed / every},scale=-2:384`, '-start_number', '0', path.join(inDir, '%05d.png')], {timeout: 10 * 60 * 1000});
    const frames = fs.readdirSync(inDir).filter((f) => f.endsWith('.png')).sort();
    if (!frames.length) throw new Error('No frames could be read from the clip');
    const res = await segment(frames.map((f) => [path.join(inDir, f), path.join(cutDir, f)]));
    const {width, height} = res.find((r) => r?.width) ?? {};
    if (!width) throw new Error('The subject could not be found in this shot');
    const gh = Math.max(2, Math.round((GW * height) / width / 2) * 2);
    const buf = await raw(['-nostdin', '-v', 'error', '-start_number', '0', '-i', path.join(cutDir, '%05d.png'), '-vf', `alphaextract,scale=${GW}:${gh}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
    const count = Math.floor(buf.length / (GW * gh));
    let last = null, found = 0;
    const pts = [];
    for (let i = 0; i < count; i++) {
      const h = headOf(buf.subarray(i * GW * gh, (i + 1) * GW * gh), GW, gh);
      if (h) { last = h; found++; }
      pts.push({at: i * every, ...(h ?? last ?? {x: 0.5, y: 0.35})});
    }
    if (found < count * 0.5) throw new Error('No clear subject in this shot to follow');
    const first = pts.find((p) => p.size);
    const seen = pts.map((p) => (p.size ? p : {...p, x: first.x, y: first.y}));
    // a raised hand or a missed frame moves the "top of the person" for a few frames: the median drops those
    const mid = (i, k) => seen.slice(Math.max(0, i - 3), i + 4).map((q) => q[k]).sort((a, b) => a - b);
    const out = {every, points: seen.map((p, i) => ({at: p.at, x: +mid(i, 'x')[mid(i, 'x').length >> 1].toFixed(4), y: +mid(i, 'y')[mid(i, 'y').length >> 1].toFixed(4)}))};
    fs.writeFileSync(file, JSON.stringify(out));
    return out;
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}
