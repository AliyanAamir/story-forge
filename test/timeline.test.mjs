import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as T from '../core/timeline.mjs';

const vid = {type: 'video', src: 'a.mp4', sourceDuration: 300, trimBefore: 0};

test('add places clips and avoids overlap by using another track', () => {
  let p = T.emptyProject();
  let r = T.addClip(p, {...vid, start: 0, duration: 100});
  assert.equal(r.clip.track, 'v1');
  r = T.addClip(r.project, {...vid, start: 50, duration: 100});
  assert.equal(r.clip.track, 'v2');
  r = T.addClip(r.project, {...vid, start: 60, duration: 10});
  assert.equal(r.project.tracks.filter((t) => t.kind === 'video').length, 3);
  assert.throws(() => T.addClip(r.project, {type: 'audio', src: 'x', track: 'v1', start: 500, duration: 5}), /cannot go on video/);
});

test('split keeps media continuous', () => {
  const {project, clip} = T.addClip(T.emptyProject(), {...vid, start: 10, duration: 100, trimBefore: 20});
  const s = T.splitClip(project, clip.id, 40);
  const [a, b] = s.ids.map((id) => s.project.clips.find((c) => c.id === id));
  assert.deepEqual([a.start, a.duration, b.start, b.duration, b.trimBefore], [10, 30, 40, 70, 50]);
});

test('left trim moves source in-point; cannot exceed source', () => {
  const {project, clip} = T.addClip(T.emptyProject(), {...vid, start: 10, duration: 100});
  const p = T.trimClip(project, clip.id, {start: 30});
  const c = p.clips[0];
  assert.deepEqual([c.start, c.duration, c.trimBefore], [30, 80, 20]);
  assert.throws(() => T.trimClip(project, clip.id, {start: 0}), /before the start/);
  assert.throws(() => T.trimClip(project, clip.id, {end: 400}), /longer than its source/);
});

test('ripple delete closes the gap', () => {
  let r = T.addClip(T.emptyProject(), {type: 'scene', scene: 'A', start: 0, duration: 30, track: 'v1'});
  const first = r.clip.id;
  r = T.addClip(r.project, {type: 'scene', scene: 'B', start: 30, duration: 30, track: 'v1'});
  const p = T.deleteClips(r.project, [first], {ripple: true});
  assert.equal(p.clips[0].start, 0);
});

test('update rejects overlap and unknown fields', () => {
  let r = T.addClip(T.emptyProject(), {type: 'scene', scene: 'A', start: 0, duration: 30, track: 'v1'});
  r = T.addClip(r.project, {type: 'scene', scene: 'B', start: 30, duration: 30, track: 'v1'});
  assert.throws(() => T.updateClip(r.project, r.clip.id, {start: 10}), /overlap/);
  assert.throws(() => T.updateClip(r.project, r.clip.id, {id: 'x'}), /Cannot edit/);
});

test('snap', () => {
  assert.equal(T.snap(103, [0, 100, 200], 5), 100);
  assert.equal(T.snap(150, [0, 100, 200], 5), 150);
});
