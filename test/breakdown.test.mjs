import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {aviFrames, frameStats, findEvents, pickMoments} from '../core/breakdown.mjs';
import {breakdownText} from '../core/inspire.mjs';
import {dropReference} from '../core/project.mjs';

const frame = (v) => Buffer.alloc(1024, v);
const avi = (frames) => Buffer.concat([Buffer.from('RIFFxxxxAVI LIST'), ...frames.flatMap((f) => {
  const h = Buffer.alloc(8);
  h.write('00db', 0, 'latin1');
  h.writeUInt32LE(f.length, 4);
  return [h, f];
})]);

test('raw frames come out of the AVI stream', () => {
  const out = aviFrames(avi([frame(10), frame(20), frame(30)]));
  assert.equal(out.length, 3);
  assert.equal(out[2][0], 30);
});

test('cuts, flashes and dips to black are found', () => {
  const seq = [...Array(24).fill(60), ...Array(24).fill(140), 250, ...Array(23).fill(90), ...Array(12).fill(5)];
  const {cuts, flashes, blacks} = findEvents(frameStats(seq.map(frame)), 12);
  assert.deepEqual(cuts.slice(0, 2), [2, 4]);
  assert.deepEqual(flashes, [4]);
  assert.deepEqual(blacks, [6]);
});

test('frames are picked around cuts and drops, without near-duplicates', () => {
  const m = pickMoments({duration: 10, cuts: [2, 4], drops: [6]}, 12);
  assert.ok(m.length <= 12);
  assert.ok(m.some((x) => x.why.includes('drop')) && m.some((x) => x.why.includes('cut')));
  for (let i = 1; i < m.length; i++) assert.ok(m[i].at - m[i - 1].at >= 0.15);
});

test('a busy video is looked at from start to end, its opening, ending and motion graphics included', () => {
  // the numbers of the first reel made with real models
  const cuts = [6.92, 9.17, 11.83, 13.25, 16.83, 18.92, 22.3, 25.42, 27.6, 30.6], drops = [4.08, 9.02, 16.82, 32.94];
  const must = [{at: 2.16, why: 'motion graphic Weekships'}, {at: 24.07, why: 'motion graphic Userpathstops'}, {at: 28.46, why: 'motion graphic Bottleneckmoves'}];
  const m = pickMoments({duration: 35.24, cuts, drops, must}, 18);
  assert.equal(m.length, 18);
  assert.ok(m[0].at < 0.5 && m.at(-1).at > 34.5, 'start and end');
  for (const x of must) assert.ok(m.some((y) => y.why === x.why), x.why);
  for (let i = 1; i < m.length; i++) assert.ok(m[i].at - m[i - 1].at < 4.5, `nothing seen between ${m[i - 1].at} and ${m[i].at} s`);
});

test('the breakdown text carries the soundtrack, scenes and recipe', () => {
  const t = breakdownText({summary: 'S', format: '9:16', palette: ['#000000'], direction: 'D', pacing: 'fast', soundtrack: {track: 'Song', artist: 'Ann', confidence: 'likely', how: 'caption', genre: 'phonk', mood: 'dark', bpm: 128, structure: [{part: 'drop', start: 3, end: 8}], queries: ['dark phonk']}, drops: [{at: 3, before: 'riser', on: 'flash + zoom'}], scenes: [{start: 0, end: 3, shot: 'car', music: 'intro', transitionIn: 'hard cut', effects: ['shake'], text: '', grade: 'teal'}], recipe: [{owner: 'music', tool: 'soundtrack', do: 'dark phonk, drop at 3s'}]}, {cuts: [3], avgShot: 1.5, onBeat: {count: 1, of: 1}, flashes: [3], audio: {bpm: 128}});
  for (const s of ['"Song" by Ann', 'Beat drops', 'flash + zoom', '1. 0-3s', 'music: soundtrack: dark phonk']) assert.ok(t.includes(s), s);
});

test('downloaded references are deleted, user files never', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  const refs = path.join(dir, '.cache', 'refs');
  fs.mkdirSync(path.join(refs, 'abc_mp4'), {recursive: true});
  for (const f of ['abc.mp4', 'abc.info.json', 'abc_mp4/m00.jpg']) fs.writeFileSync(path.join(refs, f), 'x');
  const mine = path.join(dir, 'mine.mp4');
  fs.writeFileSync(mine, 'x');
  dropReference(dir, path.join(refs, 'abc.mp4'));
  dropReference(dir, mine);
  assert.deepEqual(fs.readdirSync(refs), []);
  assert.ok(fs.existsSync(mine));
});
