import test from 'node:test';
import assert from 'node:assert/strict';
import {fillerRanges, searchWords, pickHighlights, beatsFromPeaks, tempoOf, rollCut, syncCutsToBeats, speechLevel, gainFor, coverOffset} from '../core/smart.mjs';
import {PEAKS_PER_SEC} from '../core/silence.mjs';

const W = (s) => s.split(' ').map((word, i) => ({word, start: i * 0.4, end: i * 0.4 + 0.3}));

test('fillers and stutters are found, real words are kept', () => {
  const r = fillerRanges(W('So um I I think uh this works'));
  assert.deepEqual(r.map((x) => x[2]), ['um', 'i', 'uh']);
  assert.ok(r.every(([a, b]) => b > a));
  assert.deepEqual(fillerRanges(W('like you know'), {extra: ['like']}).map((x) => x[2]), ['like']);
  assert.equal(fillerRanges(W('I I'), {repeats: false}).length, 0);
});

test('transcript search finds exact phrases first, then close matches', () => {
  const words = W('Today we talk about pricing plans and then the free trial for teams');
  const [hit] = searchWords(words, 'free trial');
  assert.equal(hit.score, 1);
  assert.equal(hit.text, 'free trial');
  const loose = searchWords(words, 'pricing for teams');
  assert.ok(loose.length && loose[0].score < 1);
  assert.deepEqual(searchWords(words, 'zebra'), []);
});

test('highlights end on sentences, do not overlap and prefer hooks', () => {
  const text = 'Nobody tells you the secret to growth. It is boring work every single day. Why do 90 percent of people quit? Because they stop too early and never look back.';
  const words = text.split(' ').map((word, i) => ({word, start: i * 0.35, end: i * 0.35 + 0.3}));
  const h = pickHighlights(words, {minSec: 2, maxSec: 8, count: 3});
  assert.ok(h.length >= 2);
  for (let i = 1; i < h.length; i++) assert.ok(h[i].score <= h[i - 1].score);
  for (const a of h) for (const b of h) if (a !== b) assert.ok(a.end <= b.start || b.end <= a.start);
  assert.match(h[0].text, /[.!?]$/);
});

test('beats are found on level jumps and give a tempo', () => {
  const peaks = new Array(PEAKS_PER_SEC * 8).fill(0.05);
  for (let t = 0.5; t < 8; t += 0.5) peaks[Math.round(t * PEAKS_PER_SEC)] = 0.9; // 120 bpm
  const beats = beatsFromPeaks(peaks);
  assert.ok(beats.length >= 12);
  assert.equal(tempoOf(beats), 120);
});

const proj = (clips) => ({fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video', name: 'V1'}], clips, media: []});

test('roll edits move a cut both ways and refuse when footage runs out', () => {
  const p = proj([
    {id: 'a', track: 'v1', type: 'video', src: 'x.mp4', start: 0, duration: 60, trimBefore: 0, sourceDuration: 300},
    {id: 'b', track: 'v1', type: 'video', src: 'y.mp4', start: 60, duration: 60, trimBefore: 30, sourceDuration: 300},
  ]);
  const later = rollCut(p, 'a', 'b', 66);
  assert.deepEqual(later.clips.map((c) => [c.start, c.duration, c.trimBefore]), [[0, 66, 0], [66, 54, 36]]);
  const earlier = rollCut(p, 'a', 'b', 50);
  assert.deepEqual(earlier.clips.map((c) => [c.start, c.duration, c.trimBefore]), [[0, 50, 0], [50, 70, 20]]);
  assert.throws(() => rollCut(p, 'a', 'b', 20), /No source footage/);
});

test('cuts snap to nearby beats only', () => {
  const p = proj([
    {id: 'a', track: 'v1', type: 'video', src: 'x.mp4', start: 0, duration: 60, trimBefore: 0, sourceDuration: 300},
    {id: 'b', track: 'v1', type: 'video', src: 'y.mp4', start: 60, duration: 60, trimBefore: 30, sourceDuration: 300},
    {id: 'c', track: 'v1', type: 'video', src: 'z.mp4', start: 120, duration: 60, trimBefore: 30, sourceDuration: 300},
  ]);
  const r = syncCutsToBeats(p, 'v1', [63, 140], {tolerance: 6});
  assert.deepEqual(r.moved, [{from: 60, to: 63}]);
  assert.equal(r.project.clips.find((c) => c.id === 'c').start, 120);
});

test('levels ignore silence and gains stay in a safe range', () => {
  const peaks = [...new Array(50).fill(0.01), ...new Array(50).fill(0.3)];
  assert.equal(speechLevel(peaks).level, 0.3);
  assert.equal(gainFor(0.3, 0.6), 2);
  assert.equal(gainFor(0.9, 0.1), 0.25);
  assert.equal(gainFor(0), 1);
});

test('reframing keeps the subject in frame without showing an edge', () => {
  // 16:9 source into 9:16: plenty of room left and right
  const right = coverOffset({srcW: 1920, srcH: 1080, W: 1080, H: 1920, fx: 0.5});
  assert.ok(right.x < 0 && right.y === 0);
  const edge = coverOffset({srcW: 1920, srcH: 1080, W: 1080, H: 1920, fx: 1});
  assert.equal(edge.x, -Math.round((1920 * (1920 / 1080) - 1080) / 2));
  assert.deepEqual(coverOffset({srcW: 1080, srcH: 1920, W: 1080, H: 1920, fx: 0.5}), {x: 0, y: 0});
});
