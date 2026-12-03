import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spotCandidates, chooseSpots, volumeFor, parseLoudnorm, master} from '../core/soundpass.mjs';
import {ff} from '../core/project.mjs';

const proj = (clips) => ({fps: 30, tracks: [{id: 'v1', kind: 'video'}, {id: 'h', kind: 'video', hidden: true}], clips});

test('candidates come from transitions, treatments, 3D text, graphics and story beats', () => {
  const p = proj([
    {id: 'a', type: 'video', track: 'v1', start: 0, duration: 60},
    {id: 'b', type: 'video', track: 'v1', start: 60, duration: 60, transitionIn: {type: 'whip', frames: 8}, fx: [{type: 'impact', at: 30, frames: 6}]},
    {id: 'c', type: 'video', track: 'v1', start: 120, duration: 60, transitionIn: {type: 'crossfade', frames: 8}},
    {id: 't', type: 'text', track: 'v1', start: 200, duration: 30, text: 'BIG', textFx: '3d-gold'},
    {id: 's', type: 'scene', track: 'v1', start: 240, duration: 30},
    {id: 'x', type: 'text', track: 'h', start: 10, duration: 30, text: 'hidden'},
  ]);
  const c = spotCandidates(p, {story: {beats: [{name: 'payoff', at: 9}, {name: 'nonsense', at: 2}]}});
  const by = (k) => c.filter((s) => s.kind === k).map((s) => s.frame);
  assert.deepEqual(by('whoosh'), [64]); // middle of the whip
  assert.deepEqual(by('impact').sort((a, b) => a - b), [90, 200]);
  assert.deepEqual(by('pop'), [240]);
  assert.deepEqual(by('boom'), [270]);
  assert.ok(!c.some((s) => s.why.includes('crossfade') || s.why.includes('hidden')));
});

test('chosen spots respect the density cap, the gap and existing effects, strongest first', () => {
  const cands = Array.from({length: 20}, (_, i) => ({frame: i * 15, kind: 'pop', intensity: i === 7 ? 0.9 : 0.3, why: `c${i}`}));
  const s = chooseSpots(cands, {fps: 30, duration: 300, maxPer10s: 3, gapSeconds: 1, existing: [0]});
  assert.equal(s.length, 2); // 10 s at 3 per 10 s, minus the one already there; small pops capped
  assert.ok(s.some((x) => x.frame === 105)); // the strong one wins
  for (const x of s) assert.ok(x.frame >= 30, 'nothing on top of the existing effect');
  for (let i = 1; i < s.length; i++) assert.ok(s[i].frame - s[i - 1].frame >= 30);
});

test('the biggest moment gets a sub layer and louder levels', () => {
  const s = chooseSpots([{frame: 90, kind: 'boom', intensity: 1, why: 'payoff'}, {frame: 10, kind: 'pop', intensity: 0.3, why: 'p'}], {fps: 30, duration: 300});
  assert.ok(s.some((x) => x.kind === 'bass-drop' && x.frame === 90 && x.layer));
  assert.ok(volumeFor({intensity: 1}) > volumeFor({intensity: 0.3}));
});

test('parses loudnorm measurements', () => {
  const m = parseLoudnorm('junk\n{\n "input_i" : "-23.10",\n "input_tp" : "-4.0",\n "target_offset" : "0.2"\n}\n');
  assert.equal(m.input_i, -23.1);
  assert.equal(parseLoudnorm('nothing'), null);
});

test('master brings a quiet export to -14 LUFS with the video untouched', {timeout: 120000}, async () => {
  const file = path.join(os.tmpdir(), `sf-master-${process.pid}.mp4`);
  try {
    await ff('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-af', 'volume=0.05', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', file]);
    const r = await master(file);
    assert.ok(r.before < -25, `before ${r.before}`);
    assert.ok(Math.abs(r.after + 14) <= 1, `after ${r.after}`);
    assert.ok(r.truePeak <= -0.9, `true peak ${r.truePeak}`);
  } finally {
    fs.rmSync(file, {force: true});
  }
});

test('small moments never fill the budget', () => {
  const cands = Array.from({length: 30}, (_, i) => ({frame: i * 60, kind: 'pop', intensity: 0.3, why: `g${i}`}));
  const s = chooseSpots(cands, {fps: 30, duration: 1800, maxPer10s: 2.5});
  assert.equal(s.length, 5); // a third of 15
});
