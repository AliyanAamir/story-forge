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
