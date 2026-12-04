import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as GR from '../core/grade.mjs';
import * as T from '../core/timeline.mjs';

const fail = (m) => { throw new Error(m); };

test('every grade resolves to tables that stay in range, and none is neutral', () => {
  for (const id of GR.GRADES) {
    const t = GR.gradeTables(GR.resolveGrade({grade: id}));
    for (const ch of [0, 1, 2]) {
      assert.equal(t[ch].length, 17, id);
      for (const v of t[ch]) assert.ok(v >= 0 && v <= 1, `${id} ${ch} ${v}`);
    }
  }
  assert.ok(GR.gradeNeutral(GR.resolveGrade({grade: 'none'})));
  assert.ok(!GR.gradeNeutral(GR.resolveGrade({grade: 'film-warm'})));
  assert.ok(!GR.gradeNeutral(GR.resolveGrade({grade: 'none', exposure: 0.3})));
});

test('a grade is checked: unknown names, out of range values and bad colours are refused', () => {
  assert.throws(() => GR.checkGrade({grade: 'sepia-dream'}, fail));
  assert.throws(() => GR.checkGrade({exposure: 9}, fail));
  assert.throws(() => GR.checkGrade({shadows: 'teal'}, fail));
  GR.checkGrade({grade: 'teal-orange', exposure: 0.2, shadows: '#103040', highlights: '#ffcc99', split: 0.4}, fail);
});

test('a backdrop needs a colour and a known surface, on footage only', () => {
  const clip = {type: 'video'};
  GR.checkBackdrop({color: '#e7e1d6', style: 'seamless', shadow: 0.3}, clip, fail);
  assert.throws(() => GR.checkBackdrop({color: 'cream'}, clip, fail));
  assert.throws(() => GR.checkBackdrop({color: '#e7e1d6', style: 'galaxy'}, clip, fail));
  assert.throws(() => GR.checkBackdrop({color: '#e7e1d6'}, {type: 'audio'}, fail));
  assert.deepEqual(GR.checkBackdrop({color: '#0b0d14', style: 'grid', line: '#5cf2ff'}, clip, fail), {color: '#0b0d14', style: 'grid', line: '#5cf2ff'});
  assert.throws(() => GR.checkBackdrop({color: '#0b0d14', style: 'grid', line: 'neon'}, clip, fail));
});

test('setLook merges, validates and drops cleared fields', () => {
  let p = {fps: 30, width: 1080, height: 1920, tracks: [], clips: [], media: []};
  p = T.setLook(p, {grade: 'film-cool', exposure: 0.2, subject: 'natural'});
  assert.equal(p.look.grade, 'film-cool');
  assert.equal(p.look.subject, 'natural');
  p = T.setLook(p, {exposure: null});
  assert.ok(!('exposure' in p.look));
  assert.throws(() => T.setLook(p, {grade: 'nope'}));
  assert.throws(() => T.setLook(p, {subject: 'purple'}));
});

test('panKeys slides at one speed and always covers the frame', async () => {
  const MK = await import('../core/motionkeys.mjs');
  const k = MK.panKeys({direction: 'right', duration: 90, width: 1080, height: 1920, amount: 0.08, push: 0.03});
  assert.equal(k.length, 2);
  assert.equal(k[0].x, -k[1].x);
  assert.equal(k[1].ease, 'linear');
  assert.ok(Math.abs(k[0].x) <= (k[0].scale - 1) * 1080 / 2);
  assert.equal(MK.panKeys({direction: 'up', duration: 30}).at(-1).at, 29);
});

test('the camera follows a head, eased, inside the margin the zoom gives', async () => {
  const MK = await import('../core/motionkeys.mjs');
  const {headOf, smoothPath} = await import('../core/track.mjs');
  const w = 72, h = 128, a = new Uint8Array(w * h);
  for (let y = 20; y < 40; y++) for (let x = 40; x < 56; x++) a[y * w + x] = 255;
  for (let y = 40; y < h; y++) for (let x = 20; x < 70; x++) a[y * w + x] = 255;
  const head = headOf(a, w, h);
  assert.ok(Math.abs(head.x - 48 / 72) < 0.03 && head.y > 0.15 && head.y < 0.32);
  assert.equal(headOf(new Uint8Array(w * h), w, h), null);
  const raw = Array.from({length: 45}, (_, i) => ({at: i * 2, x: 0.4 + (i > 20 ? 0.2 : 0) + (i % 2 ? 0.01 : -0.01), y: 0.35}));
  const pts = smoothPath(raw, 6);
  assert.ok(Math.max(...pts.slice(1).map((p, i) => Math.abs(p.x - pts[i].x))) < 0.03);
  const keys = MK.followKeys({points: pts, duration: 90, zoom: 1.2});
  assert.ok(keys.length <= 40 && keys.at(-1).at === 89);
  for (const k of keys) assert.ok(Math.abs(k.x) <= ((k.scale - 1) * 1080) / 2 + 1 && Math.abs(k.y) <= ((k.scale - 1) * 1920) / 2 + 1);
  assert.ok(keys[0].x > keys.at(-1).x);
  const ramp = MK.easedSlowRamp(90, 0.4, 14);
  assert.equal(ramp[0][1], 2.5);
  assert.equal(ramp.find((p) => p[0] === 14)[1], 1);
  assert.equal(ramp.at(-1)[0], 90);
});
