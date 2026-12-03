// Downloads ffprobe from the same ffmpeg-static release as the bundled ffmpeg (b6.0), into vendor/ffprobe, once.
// ffmpeg-static ships only ffmpeg; the matching ffprobe lives in the same GitHub release.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tag = require('ffmpeg-static/package.json')['ffmpeg-static']['binary-release-tag'];
const out = path.join(root, 'vendor', 'ffprobe', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');

if (fs.existsSync(out)) {
  console.log(out);
} else {
  const url = `https://github.com/eugeneware/ffmpeg-static/releases/download/${tag}/ffprobe-${os.platform()}-${os.arch()}.gz`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`ffprobe download failed: ${res.status} ${url}`);
  fs.mkdirSync(path.dirname(out), {recursive: true});
  fs.writeFileSync(out, zlib.gunzipSync(Buffer.from(await res.arrayBuffer())));
  fs.chmodSync(out, 0o755);
  console.log(out);
}
