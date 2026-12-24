// Images an agent should see (not only read about): references the user attached, tagged bin images, Taste Base
// style references. Every image is turned into a JPEG no larger than the model reads at full detail, cached by
// content, and sent as an image block with the prompt.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ff} from './project.mjs';

const exec = promisify(execFile);
export const MAX_SIDE = 1568;
export const MAX_IMAGES = 8;
export const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|tiff?|heic|heif|avif)$/i;

const cacheDir = () => path.join(os.tmpdir(), 'storyforge-view');

// A JPEG copy at most `side` px on its long side (HEIC goes through macOS sips, everything else through ffmpeg).
export async function toJpeg(src, out, {side = MAX_SIDE} = {}) {
  fs.mkdirSync(path.dirname(out), {recursive: true});
  const scale = `scale='if(gt(iw,ih),min(${side},iw),-2)':'if(gt(iw,ih),-2,min(${side},ih))'`;
  try {
    await ff('ffmpeg', ['-v', 'error', '-y', '-i', src, '-frames:v', '1', '-vf', `${scale},format=yuvj420p`, '-q:v', '3', out]);
  } catch (e) {
    if (process.platform !== 'darwin') throw e;
    await exec('sips', ['-s', 'format', 'jpeg', '-Z', String(side), src, '--out', out]);
  }
  if (!fs.existsSync(out)) throw new Error(`Could not read ${path.basename(src)} as an image`);
  return out;
}

// The model-ready copy of an image file, cached by its bytes.
export async function viewable(file) {
  const st = fs.statSync(file);
  if (/\.jpe?g$/i.test(file) && st.size < 200_000) return file; // a still or thumb the app made is small enough as it is
  const key = crypto.createHash('sha1').update(`${path.resolve(file)}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
  const out = path.join(cacheDir(), `${key}.jpg`);
  return fs.existsSync(out) ? out : toJpeg(file, out);
}

export const imageBlock = (jpg) => ({type: 'image', source: {type: 'base64', media_type: 'image/jpeg', data: fs.readFileSync(jpg).toString('base64')}});

// [{file, label}] → [text, image, text, image, ...] content blocks; unreadable files are named, not fatal
export async function imageBlocks(images = [], max = MAX_IMAGES) {
  const out = [];
  for (const im of images.slice(0, max)) {
    try {
      const jpg = await viewable(im.file);
      out.push({type: 'text', text: im.label ?? path.basename(im.file)}, imageBlock(jpg));
    } catch (e) {
      out.push({type: 'text', text: `(could not open ${im.label ?? path.basename(im.file)}: ${e.message})`});
    }
  }
  return out;
}

// The images among an agent's assets: bin images (public/<src>) and attached references (ref:<file>).
export function assetImages(cwd, assets = []) {
  return assets
    .filter((a) => a.type === 'image' || a.type === 'reference')
    .map((a) => ({file: a.file ?? path.join(cwd, 'public', a.src), label: a.type === 'reference' ? `Reference image ${a.src} (to look at, not to place in the video):` : `Image asset ${a.src}:`}))
    .filter((x) => fs.existsSync(x.file));
}
