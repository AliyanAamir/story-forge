// Product cutout: lifts a product off a plain backdrop so designers can place it inside a scene
// (with its own shadows and light) instead of pasting the photo as a rectangle.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {ff, probe} from './project.mjs';

const CRC = Array.from({length: 256}, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

export function encodePng(rgba, w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Pure: RGBA in, RGBA with the backdrop made transparent (or a reason it could not be).
export function removeBackdrop(px, w, h, {tol = 42} = {}) {
  const at = (x, y) => (y * w + x) * 4;
  const border = [];
  for (let x = 0; x < w; x++) border.push(at(x, 0), at(x, h - 1));
  for (let y = 0; y < h; y++) border.push(at(0, y), at(w - 1, y));
  if (border.filter((i) => px[i + 3] < 20).length > border.length * 0.6) return {ok: true, already: true, px};
  const med = [0, 1, 2].map((k) => border.map((i) => px[i + k]).sort((a, b) => a - b)[border.length >> 1]);
  const dist = (i) => Math.hypot(px[i] - med[0], px[i + 1] - med[1], px[i + 2] - med[2]);
  const plain = border.filter((i) => dist(i) < tol).length / border.length;
  if (plain < 0.8) return {ok: false, reason: 'The photo has a busy background, so it cannot be lifted out automatically. Use it as a full-frame image inside a designed scene, or supply a PNG with transparency.'};
  const out = Buffer.from(px);
  const bg = new Uint8Array(w * h);
  const stack = [];
  for (const i of border) if (dist(i) < tol) (bg[i / 4] = 1, stack.push(i / 4));
  while (stack.length) {
    const p = stack.pop();
    const x = p % w, y = (p / w) | 0;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const q = ny * w + nx;
      if (!bg[q] && dist(q * 4) < tol) (bg[q] = 1, stack.push(q));
    }
  }
  let kept = 0, minX = w, minY = h, maxX = 0, maxY = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (bg[p]) {
      out[p * 4 + 3] = 0;
      continue;
    }
    kept++;
    // soften the edge: pixels touching the backdrop fade by how close they are to its colour
    const edge = (x > 0 && bg[p - 1]) || (x < w - 1 && bg[p + 1]) || (y > 0 && bg[p - w]) || (y < h - 1 && bg[p + w]);
    if (edge) out[p * 4 + 3] = Math.round(px[p * 4 + 3] * Math.min(1, Math.max(0.35, dist(p * 4) / (tol * 2.2))));
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (kept < w * h * 0.02) return {ok: false, reason: 'Almost nothing was left after removing the backdrop; the product may be the same colour as its background.'};
  return {ok: true, px: out, box: {x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1}, backdrop: `#${med.map((v) => v.toString(16).padStart(2, '0')).join('')}`};
}

// Main colours of the visible product, for matching light and palette around it.
export function palette(px, n = 4) {
  const buckets = new Map();
  for (let i = 0; i < px.length; i += 16) {
    if (px[i + 3] < 128) continue;
    const key = ((px[i] >> 5) << 6) | ((px[i + 1] >> 5) << 3) | (px[i + 2] >> 5);
    const b = buckets.get(key) ?? [0, 0, 0, 0];
    b[0] += px[i], b[1] += px[i + 1], b[2] += px[i + 2], b[3]++;
    buckets.set(key, b);
  }
  return [...buckets.values()].sort((a, b) => b[3] - a[3]).slice(0, n).map((b) => `#${[0, 1, 2].map((k) => Math.round(b[k] / b[3]).toString(16).padStart(2, '0')).join('')}`);
}

const crop = (px, w, {x, y, w: cw, h: ch}) => {
  const out = Buffer.alloc(cw * ch * 4);
  for (let r = 0; r < ch; r++) px.copy(out, r * cw * 4, ((y + r) * w + x) * 4, ((y + r) * w + x + cw) * 4);
  return out;
};

// Writes public/media/<name>-cutout.png and returns where it went plus the product's colours and shape.
export async function cutoutProduct(dir, src) {
  const file = path.join(dir, 'public', src);
  const info = await probe(file);
  if (!info.width || !info.height) throw new Error(`${src} is not an image`);
  let {width: w, height: h} = info;
  // keep the work small; products rarely need more than 1600px
  const s = Math.min(1, 1600 / Math.max(w, h));
  w = Math.round(w * s);
  h = Math.round(h * s);
  const {stdout} = await ff('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h},format=rgba`, '-f', 'image2pipe', '-c:v', 'rawvideo', '-'], {encoding: 'buffer', maxBuffer: 1 << 28});
  if (stdout.length < w * h * 4) throw new Error(`Could not read ${src}`);
  const r = removeBackdrop(stdout.subarray(0, w * h * 4), w, h);
  if (!r.ok) return {ok: false, reason: r.reason, palette: palette(stdout)};
  if (r.already) return {ok: true, src, already: true, palette: palette(r.px), width: w, height: h};
  const pad = Math.round(Math.max(r.box.w, r.box.h) * 0.02);
  const box = {x: Math.max(0, r.box.x - pad), y: Math.max(0, r.box.y - pad)};
  box.w = Math.min(w - box.x, r.box.w + pad * 2);
  box.h = Math.min(h - box.y, r.box.h + pad * 2);
  const name = `${path.basename(src).replace(/\.\w+$/, '')}-cutout.png`;
  fs.writeFileSync(path.join(dir, 'public', 'media', name), encodePng(crop(r.px, w, box), box.w, box.h));
  return {ok: true, src: `media/${name}`, width: box.w, height: box.h, palette: palette(r.px), backdrop: r.backdrop};
}
