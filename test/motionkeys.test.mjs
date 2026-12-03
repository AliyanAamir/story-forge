// Keyframes and speed ramps on clips (core/motionkeys.mjs, and what the timeline and composer do with them).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as MK from '../core/motionkeys.mjs';
import * as T from '../core/timeline.mjs';
import {composeProject} from '../core/compose.mjs';

const project = (clip = {}) => ({fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video'}, {id: 'a1', kind: 'audio'}], clips: [
  {id: 'a', type: 'video', track: 'v1', src: 'media/a.mp4', start: 0, duration: 60, trimBefore: 30, sourceDuration: 900, ...clip},
]});

test('each keyed property runs on its own, held outside its keys and eased into each key', () => {
  const keys = [{at: 0, scale: 1}, {at: 10, scale: 2, ease: 'linear'}, {at: 20, x: 100}, {at: 30, x: 0, scale: 1, ease: 'hold'}];
  assert.deepEqual(MK.keyedAt(keys, 5), {x: 100, y: 0, scale: 1.5, rotate: 0, opacity: 1, blur: 0});
  assert.equal(MK.keyedAt(keys, 25).x, 100, 'hold stays until the key');
  assert.equal(MK.keyedAt(keys, 30).x, 0);
  assert.equal(MK.keyedAt(keys, -5).scale, 1);
  assert.equal(MK.keyedAt(keys, 99).scale, 1);
  assert.deepEqual(MK.keyedAt(undefined, 3), MK.KEY_PROPS);
  for (const e of MK.KEY_EASES) (assert.ok(Math.abs(MK.EASE[e](0)) < 1e-9, e), assert.ok(Math.abs(MK.EASE[e](1) - 1) < 1e-9, e));
  assert.ok(MK.EASE.back(0.7) > 1, 'back overshoots');
});

test('keyframes are checked, and an empty list removes them', () => {
  const p = project();
  const q = T.updateClip(p, 'a', {keys: [{at: 0, scale: 1}, {at: 8, scale: 1.3, ease: 'out'}], origin: [0.5, 0.35]});
  assert.equal(q.clips[0].keys.length, 2);
  assert.deepEqual(q.clips[0].origin, [0.5, 0.35]);
  assert.throws(() => T.updateClip(p, 'a', {keys: [{at: 4, scale: 1}, {at: 4, scale: 2}]}), /in order/);
  assert.throws(() => T.updateClip(p, 'a', {keys: [{at: 0, zoom: 2}]}), /can set/);
  assert.throws(() => T.updateClip(p, 'a', {keys: [{at: 0, scale: 99}]}), /0\.05 to 20/);
  assert.throws(() => T.updateClip(p, 'a', {keys: [{at: 0, scale: 1, ease: 'bounce'}]}), /ease must be/);
  assert.throws(() => T.updateClip(p, 'a', {origin: [2, 0]}), /origin/);
  const r = T.updateClip(q, 'a', {keys: [], origin: []});
  assert.equal(r.clips[0].keys, undefined);
  assert.equal(r.clips[0].origin, undefined);
});

test('trimming or splitting a clip keeps its motion where it was in the picture', () => {
  const p = T.updateClip(project(), 'a', {keys: [{at: 0, scale: 1}, {at: 20, scale: 2, ease: 'linear'}, {at: 40, scale: 1, ease: 'linear'}]});
  const t = T.trimClip(p, 'a', {start: 10});
  assert.deepEqual(t.clips[0].keys, [{at: 0, scale: 1.5}, {at: 10, scale: 2, ease: 'linear'}, {at: 30, scale: 1, ease: 'linear'}]);
  const {project: s} = T.splitClip(p, 'a', 30);
  assert.deepEqual(s.clips[0].keys, [{at: 0, scale: 1}, {at: 20, scale: 2, ease: 'linear'}, {at: 30, scale: 1.5, ease: 'linear'}]);
  assert.deepEqual(s.clips[1].keys, [{at: 0, scale: 1.5}, {at: 10, scale: 1, ease: 'linear'}]);
  // the part after the motion ended holds nothing worth keeping
  assert.equal(T.splitClip(p, 'a', 45).project.clips[1].keys, undefined);
});

test('a ramp is the area under its rate: source frames, average and the view from any frame', () => {
  const c = {ramp: [[0, 0.5], [30, 0.5], [60, 2]]};
  assert.equal(MK.sourceFrames(c, 30), 15);
  assert.equal(MK.sourceFrames(c, 60), 15 + 37.5);
  assert.equal(MK.sourceFrames(c, -10), -5, 'before the clip it runs at the first rate');
  assert.equal(MK.sourceFrames(c, 90), 52.5 + 60, 'after the last point it holds the last rate');
  assert.equal(MK.rateAt(c, 45), 1.25);
  assert.equal(MK.rampAverage(c.ramp, 60), 0.875);
  assert.deepEqual(MK.rampFrom(c, 45, 15), [[0, 1.25], [15, 2]]);
  assert.deepEqual(MK.rampFrom(c, -10, 50), [[0, 0.5], [10, 0.5], [40, 0.5], [50, 1]]);
  assert.equal(MK.sourceFrames({speed: 2}, 10), 20);
  // a preset stretched over a clip and scaled to play the same source as before
  const hero = MK.normaliseRamp(MK.presetRamp('hero', 40), 40, 1);
  assert.ok(Math.abs(MK.sourceFrames({ramp: hero}, 40) - 40) < 0.05);
  assert.throws(() => MK.presetRamp('warp', 40), /No speed ramp/);
});

test('a ramped clip knows its average speed, and trims and splits stay on the same source frames', () => {
  const p = T.updateClip(project(), 'a', {ramp: [[0, 0.5], [30, 0.5], [60, 2]]});
  assert.equal(p.clips[0].speed, 0.875);
  assert.throws(() => T.updateClip(project({sourceDuration: 60}), 'a', {ramp: [[0, 4], [60, 4]]}), /longer than its source/);
  assert.throws(() => T.updateClip(project(), 'a', {ramp: [[5, 1], [60, 2]]}), /first ramp point/);
  assert.throws(() => T.updateClip(project(), 'a', {ramp: [[0, 1], [60, 20]]}), /0\.1 to 8/);
  const {project: s} = T.splitClip(p, 'a', 30);
  assert.deepEqual(s.clips[0].ramp, [[0, 0.5], [30, 0.5]]);
  assert.equal(s.clips[0].speed, 0.5);
  assert.deepEqual(s.clips[1].ramp, [[0, 0.5], [30, 2]]);
  assert.equal(s.clips[1].trimBefore, 45, 'the right half starts where the left stopped in the source');
  assert.equal(s.clips[1].speed, 1.25);
  const t = T.trimClip(p, 'a', {start: 30});
  assert.equal(t.clips[0].trimBefore, 45);
  assert.deepEqual(t.clips[0].ramp, [[0, 0.5], [30, 2]]);
  // setting a plain speed drops the ramp
  const flat = T.updateClip(p, 'a', {speed: 1});
  assert.equal(flat.clips[0].ramp, undefined);
  assert.equal(flat.clips[0].speed, 1);
  assert.throws(() => T.updateClip({...project(), clips: [{id: 'i', type: 'image', track: 'v1', src: 'media/i.png', start: 0, duration: 30}]}, 'i', {ramp: [[0, 1], [30, 2]]}), /Only video/);
});

test('the composition plays a ramp as a rate lane and leaves plain clips alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-keys-'));
  const plain = composeProject(dir, project({speed: 2})).html;
  assert.match(plain, /data-media-start="1" data-playback-rate="2"/);
  assert.ok(!plain.includes('"rate"'));
  const p = T.updateClip(project({volume: 0}), 'a', {ramp: [[0, 0.5], [30, 0.5], [60, 2]]});
  const html = composeProject(dir, p).html;
  const v = html.match(/<video id="m-a-main"[^>]*>/)[0];
  assert.ok(!v.includes('data-playback-rate'));
  assert.match(v, /data-media-start="1"/);
  assert.deepEqual(JSON.parse(v.match(/data-automation="([^"]+)"/)[1].replace(/&quot;/g, '"')), {version: 1, lanes: [{target: 'rate', points: [{t: 0, v: 0.5}, {t: 1, v: 0.5}, {t: 2, v: 2}]}]});
  // with sound, the rate lane rides with the volume lane
  const loud = T.updateClip(project({volumeKeys: [[0, 1], [60, 0]]}), 'a', {ramp: [[0, 1], [60, 2]]});
  const lanes = JSON.parse(composeProject(dir, loud).html.match(/<video id="m-a-main"[^>]*data-automation="([^"]+)"/)[1].replace(/&quot;/g, '"')).lanes;
  assert.deepEqual(lanes.map((l) => l.target), ['volume', 'rate']);
  // the clip after a ramped one starts its transition roll where the ramp really ended
  const two = {...p, clips: [...p.clips, {id: 'b', type: 'video', track: 'v1', src: 'media/b.mp4', start: 60, duration: 30, trimBefore: 0, sourceDuration: 900, transitionIn: {type: 'whip', frames: 8}}]};
  const post = composeProject(dir, two).html.match(/<video id="m-a-post"[^>]*>/)[0];
  assert.match(post, /data-media-start="2\.75" data-playback-rate="2"/);
});

test('a gaze camera move stays inside the frame and passes the clip checks', async () => {
  const MK = await import('../core/motionkeys.mjs');
  const T = await import('../core/timeline.mjs');
  for (const look of Object.values(MK.LOOKS)) for (const back of [0, 12]) {
    const keys = MK.gazeKeys({look, duration: 90, at: 20, frames: 24, amount: 0.1, back});
    for (const k of keys) {
      // the zoom leaves more margin than the slide uses, so no edge of the picture shows
      assert.ok(Math.abs(k.x) <= ((k.scale - 1) / 2) * 1080 + 1 && Math.abs(k.y) <= ((k.scale - 1) / 2) * 1920 + 1, JSON.stringify(k));
    }
    const p = {fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video'}], clips: [{id: 'a', type: 'video', track: 'v1', src: 'm.mp4', start: 0, duration: 90, trimBefore: 0, sourceDuration: 300}]};
    assert.equal(T.updateClip(p, 'a', {keys}).clips[0].keys.length, keys.length);
  }
});
