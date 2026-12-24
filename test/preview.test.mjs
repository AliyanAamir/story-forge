import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {startPreview} from '../core/preview.mjs';
import {readProject} from '../core/project.mjs';

// Opening another project closes the preview of the last one. Its page may still be loading a video at that moment:
// waiting for that stream left the switch hanging for good, with the old project on screen and nothing behind it.
test('the preview closes at once, also while its page is still loading a video', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-pv-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  fs.mkdirSync(path.join(dir, 'public/media'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'public/media/long.mp4'), Buffer.alloc(40 << 20));
  const preview = await startPreview(dir, {getProject: () => readProject(dir)});
  const req = http.get(`${preview.url}media/long.mp4`);
  req.on('error', () => {});
  const res = await new Promise((r) => req.on('response', r)); // headers are in, the body is never read
  assert.equal(res.statusCode, 200);
  res.on('error', () => {});
  const t0 = Date.now();
  const closed = await Promise.race([preview.close().then(() => true), new Promise((r) => setTimeout(r, 3000, false))]);
  req.destroy();
  assert.ok(closed, 'still waiting for the stream');
  assert.ok(Date.now() - t0 < 1000);
});
