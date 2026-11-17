import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

process.env.STORYFORGE_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-act-'));
const {review, shotsFrom} = await import('../core/analyze.mjs');
const {removeBackdrop, encodePng, palette} = await import('../core/cutout.mjs');
const {logAction, listActions, actionFacets} = await import('../core/activity.mjs');

const project = (clips, media = []) => ({fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video'}, {id: 'a1', kind: 'audio'}], clips, media});

test('review flags black gaps, flash frames, letterboxing, short text and silence', () => {
  const p = project([
    {id: 'a', track: 'v1', type: 'video', src: 'media/a.mp4', start: 0, duration: 60},
    {id: 'b', track: 'v1', type: 'video', src: 'media/a.mp4', start: 90, duration: 5},
    {id: 't', track: 'v1', type: 'text', text: 'one two three four five six seven', start: 95, duration: 20},
  ], [{src: 'media/a.mp4', type: 'video', width: 1920, height: 1080, duration: 10}]);
  const issues = review('/nowhere', p).join('\n');
  assert.match(issues, /Black\/empty picture from 2s to 3s/);
  assert.match(issues, /only 5 frames/);
  assert.match(issues, /black bars; set fit "cover"/);
  assert.match(issues, /7 words on screen/);
  assert.match(issues, /No sound anywhere/);
});

test('review is quiet for a clean cut that fills the frame', () => {
  const p = project([
    {id: 'a', track: 'v1', type: 'video', src: 'media/a.mp4', start: 0, duration: 45, fit: 'cover'},
    {id: 'b', track: 'v1', type: 'video', src: 'media/b.mp4', start: 45, duration: 40, fit: 'cover'},
    {id: 'm', track: 'a1', type: 'audio', src: 'media/m.mp3', start: 0, duration: 85},
  ], [{src: 'media/a.mp4', type: 'video', width: 1920, height: 1080, duration: 10}, {src: 'media/b.mp4', type: 'video', width: 1920, height: 1080, duration: 10}, {src: 'media/m.mp3', type: 'audio', duration: 30}]);
  assert.deepEqual(review('/nowhere', p), []);
});

test('shotsFrom finds hard changes and per-second motion without counting the cut', () => {
  const diffs = [0.01, 0.01, 0.01, 0.5, 0.01, 0.02, 0.01, 0.01, 0.01, 0.01];
  const {shots, motion} = shotsFrom({rate: 5, diffs}, 2);
  assert.deepEqual(shots, [{start: 0, end: 0.8}, {start: 0.8, end: 2}]);
  assert.equal(motion.length, 2);
  assert.ok(motion[0] < 5, 'the hard cut itself does not count as motion');
});

test('removeBackdrop lifts a product off a plain backdrop and crops to it', () => {
  const w = 40, h = 30;
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const inside = x >= 10 && x < 30 && y >= 8 && y < 22;
    px.set(inside ? [200, 30, 40, 255] : [250, 250, 248, 255], i);
  }
  const r = removeBackdrop(px, w, h);
  assert.ok(r.ok);
  assert.deepEqual(r.box, {x: 10, y: 8, w: 20, h: 14});
  assert.equal(r.px[3], 0); // corner is transparent
  assert.equal(r.px[(15 * w + 20) * 4 + 3], 255); // product stays solid
  assert.equal(palette(r.px)[0], '#c81e28');
});

test('removeBackdrop refuses busy backgrounds', () => {
  const w = 20, h = 20;
  const px = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([(i * 97) % 256, (i * 31) % 256, (i * 57) % 256, 255], i * 4);
  assert.equal(removeBackdrop(px, w, h).ok, false);
});

test('encodePng writes a valid PNG', () => {
  const png = encodePng(Buffer.alloc(4 * 3 * 2, 255), 3, 2);
  assert.deepEqual([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join(''), 'PNG');
  assert.equal(png.readUInt32BE(16), 3);
  assert.equal(png.readUInt32BE(20), 2);
  const idat = png.indexOf('IDAT');
  const len = png.readUInt32BE(idat - 4);
  assert.equal(zlib.inflateSync(png.subarray(idat + 4, idat + 4 + len)).length, (3 * 4 + 1) * 2);
});

test('action log keeps every step, newest first, filterable', () => {
  logAction({project: 'reel', agent: 'Editor', role: 'editor', kind: 'start', detail: 'Cut a reel'});
  logAction({project: 'reel', agent: 'Hook Finder', role: 'specialist', kind: 'tool', detail: 'WebSearch', parent: 'Orchestrator'});
  logAction({project: 'promo', agent: 'You', role: 'user', kind: 'edit', detail: 'split clip'});
  assert.equal(listActions()[0].detail, 'split clip');
  assert.deepEqual(listActions({project: 'reel'}).map((a) => a.agent), ['Hook Finder', 'Editor']);
  assert.equal(listActions({q: 'websearch'}).length, 1);
  assert.equal(listActions({kind: 'edit'}).length, 1);
  assert.deepEqual(actionFacets().projects, ['promo', 'reel']);
});
