import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ff, probe} from '../core/project.mjs';
import {enhanceVideo, chain} from '../core/enhance.mjs';

test('the filter chain denoises before it upscales and sharpens, and never downscales', () => {
  const c = chain({denoise: 'light', sharpen: 0.5, width: 480, height: 848});
  assert.ok(c[0].startsWith('hqdn3d') && c.some((f) => f.startsWith('scale=1086:1920')) && c.findIndex((f) => f.startsWith('cas')) > c.findIndex((f) => f.startsWith('scale')));
  assert.ok(!chain({width: 1080, height: 1920}).some((f) => f.startsWith('scale=')));
});

test('a small shaky clip comes out stabilized and full size', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-enh-'));
  const src = path.join(dir, 'in.mp4');
  // a moving pattern shifted by a wobble, like a handheld phone
  await ff('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=25:duration=1', '-vf', "crop=320:600:20+10*sin(n):20+8*cos(n*1.3),noise=alls=12:allf=t", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  const out = path.join(dir, 'out.mp4');
  const r = await enhanceVideo(src, out, {});
  const info = await probe(out);
  assert.equal(info.height, 1920);
  assert.ok(r.steps.includes('stabilized') && r.steps.some((s) => s.startsWith('upscaled')));
  assert.ok(Math.abs(r.duration - 1) < 0.15);
});
