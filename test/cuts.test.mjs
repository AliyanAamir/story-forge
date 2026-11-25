import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../core/timeline.mjs';
import {silentRanges} from '../core/silence.mjs';

const base = () => {
  const p = T.emptyProject({fps: 30});
  return T.addClip(p, {type: 'video', src: 'media/a.mp4', start: 0, duration: 300, trimBefore: 0, sourceDuration: 600, volume: 1});
};

test('chunking splits a clip into equal pieces with continuous source trims', () => {
  const {project, clip} = base();
  const r = T.splitEvery(project, clip.id, 90);
  const parts = r.ids.map((id) => r.project.clips.find((c) => c.id === id));
  assert.deepEqual(parts.map((c) => [c.start, c.duration, c.trimBefore]), [[0, 90, 0], [90, 90, 90], [180, 90, 180], [270, 30, 270]]);
  assert.equal(T.splitInto(project, clip.id, 3).ids.length, 3);
  assert.throws(() => T.splitEvery(project, clip.id, 300), /as long as/);
});

test('removing ranges cuts the footage, closes the holes and moves later clips left', () => {
  const {project, clip} = base();
  const later = T.addClip(project, {type: 'text', text: 'end card', start: 300, duration: 60});
  const r = T.removeRanges(later.project, clip.id, [[30, 60], [120, 150]]);
  const vids = r.project.clips.filter((c) => c.type === 'video').sort((a, b) => a.start - b.start);
  assert.deepEqual(vids.map((c) => [c.start, c.duration, c.trimBefore]), [[0, 30, 0], [30, 60, 60], [90, 150, 150]]);
  assert.equal(r.project.clips.find((c) => c.type === 'text').start, 240);
  assert.equal(r.removed, 60);
});

test('a detached audio clip is cut together with its video', () => {
  const {project, clip} = base();
  const d = T.detachAudio(project, clip.id);
  const r = T.removeRanges(d.project, clip.id, [[60, 90]]);
  const audio = r.project.clips.filter((c) => c.type === 'audio').sort((a, b) => a.start - b.start);
  assert.deepEqual(audio.map((c) => [c.start, c.duration, c.trimBefore]), [[0, 60, 0], [60, 210, 90]]);
});

test('closing gaps packs a track', () => {
  const {project} = base();
  let p = T.addClip(project, {type: 'text', text: 'a', start: 10, duration: 20}).project;
  p = T.addClip(p, {type: 'text', text: 'b', start: 100, duration: 20}).project;
  const track = p.clips.find((c) => c.text === 'a').track;
  const n = T.closeGaps(p, track);
  assert.deepEqual(n.clips.filter((c) => c.track === track).map((c) => c.start).sort((a, b) => a - b), [10, 30]);
});

test('silence detection finds quiet stretches and keeps a little padding', () => {
  const peaks = [...Array(50).fill(0.5), ...Array(50).fill(0.01), ...Array(50).fill(0.6)]; // 1s talk, 1s quiet, 1s talk
  const r = silentRanges(peaks, {from: 0, seconds: 3});
  assert.equal(r.length, 1);
  assert.ok(Math.abs(r[0][0] - 1.08) < 0.03 && Math.abs(r[0][1] - 1.92) < 0.03, JSON.stringify(r));
  assert.deepEqual(silentRanges(peaks, {from: 0, seconds: 3, minSec: 2}), []);
});
