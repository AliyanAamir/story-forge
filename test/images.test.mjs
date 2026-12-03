import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ff} from '../core/project.mjs';
import {toJpeg, imageBlocks, assetImages, MAX_SIDE, MAX_IMAGES} from '../core/images.mjs';
import {Studio} from '../core/studio.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-img-'));
const png = path.join(dir, 'big.png');
await ff('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=red:size=3000x1500', '-frames:v', '1', png]);

test('images are shrunk to what a model reads and never enlarged', async () => {
  const size = async (f) => JSON.parse((await ff('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', f])).stdout).streams[0];
  const a = await size(await toJpeg(png, path.join(dir, 'a.jpg')));
  assert.equal(a.width, MAX_SIDE);
  const small = path.join(dir, 's.png');
  await ff('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=blue:size=200x301', '-frames:v', '1', small]);
  assert.ok((await size(await toJpeg(small, path.join(dir, 'b.jpg')))).width <= 200);
});

test('prompt blocks carry the picture, name unreadable files and cap the count', async () => {
  const b = await imageBlocks([{file: png, label: 'L'}, {file: path.join(dir, 'nope.png'), label: 'N'}]);
  assert.equal(b[1].source.media_type, 'image/jpeg');
  assert.ok(b[2].text.includes('could not open N'));
  assert.equal((await imageBlocks(Array(20).fill({file: png, label: 'x'}))).filter((x) => x.type === 'image').length, MAX_IMAGES);
});

test('attachments resolve to reference assets, and bad references to nothing', async () => {
  const st = {dir, project: {media: [{src: 'media/a.mp4', type: 'video'}]}, __proto__: Studio.prototype};
  const [r] = await st.attach({paths: [png]});
  assert.match(r.src, /^ref:.+\.jpg$/);
  const assets = st.resolveAssets([r.src, 'media/a.mp4', 'ref:../../etc.jpg', 'ref:missing.jpg']);
  assert.deepEqual(assets.map((a) => a.type), ['reference', 'video']);
  assert.equal(assetImages(dir, assets).length, 1);
  const pasted = await st.attach({data: [{name: 'p', type: 'image/png', base64: fs.readFileSync(png).toString('base64')}]});
  assert.equal(pasted.length, 1);
  await assert.rejects(st.attach({paths: [path.join(dir, 'x.txt')]}), /not an image/);
  let imported;
  st.importMedia = async ([f]) => ((imported = f), {media: ['media/big.png']});
  assert.equal(await st.attachToBin(r.src), 'media/big.png');
  assert.equal(path.basename(imported), 'big.png');
});
