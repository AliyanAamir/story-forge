import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fitPlan, barGrid, scoreTrack} from '../core/musicfit.mjs';

// 120 BPM: a beat every 0.5 s, a bar every 2 s; drops at 16 s and 48 s
const track = {duration: 120, bpm: 120, drops: [16, 48], onsets: []};

test('the drop lands on the payoff', () => {
  const p = fitPlan(track, {seconds: 30, payoff: 10});
  assert.equal(p.start_second, 6);
  assert.equal(p.at_second, 0);
  assert.equal(p.dropOnTimeline, 10);
  assert.equal(p.seconds, 30);
});

test('a drop earlier than the payoff makes the music enter late, within limits', () => {
  const t = {...track, drops: [4]};
  const p = fitPlan(t, {seconds: 30, payoff: 8});
  assert.equal(p.start_second, 0);
  assert.equal(p.at_second, 4);
  assert.equal(p.dropOnTimeline, 8);
  const far = fitPlan({...track, drops: [1]}, {seconds: 20, payoff: 15});
  assert.equal(far.drop, null);
  assert.ok(far.notes.length);
});

test('a drop that would leave too little track falls back to an earlier one', () => {
  const p = fitPlan({...track, duration: 60}, {seconds: 30, payoff: 5});
  assert.equal(p.drop, 16); // 48 would need the track to run to 73 s
});

test('ending on a downbeat gives a short tail; otherwise fade from the last bar and offer a snap', () => {
  // start 6, 30 s → track time 36: a downbeat (anchor 16, bars every 2 s)
  const on = fitPlan(track, {seconds: 30, payoff: 10});
  assert.equal(on.endsOnBeat, true);
  assert.equal(on.fade_out, 0.25);
  // 30.7 s → track time 36.7: 0.7 s after a downbeat, nearest is 36 → trim 0.7 s
  const off = fitPlan(track, {seconds: 30.7, payoff: 10});
  assert.equal(off.endsOnBeat, false);
  assert.equal(off.endSnap, -0.7);
  assert.ok(Math.abs(off.fade_out - 0.7) < 1e-6 || off.fade_out === 0.7);
});

test('bar grid is phased on the drop', () => {
  const g = barGrid({bpm: 120, drops: [17], duration: 10});
  assert.deepEqual(g.downbeats.slice(0, 3), [1, 3, 5]);
});

test('scores prefer tracks that fit', () => {
  const good = scoreTrack(track, {seconds: 30, payoff: 10}, {bpmMin: 110, bpmMax: 130});
  const short = scoreTrack({...track, duration: 20, drops: []}, {seconds: 30, payoff: 10}, {bpmMin: 110, bpmMax: 130});
  assert.ok(good.score > short.score + 30);
  assert.ok(short.why.some((w) => w.includes('too short')));
});

test('a later drop with the music there from the start beats a long late entry', () => {
  const p = fitPlan({duration: 125, bpm: 107, drops: [25.92, 52.7], onsets: []}, {seconds: 71, payoff: 42.6});
  assert.equal(p.at_second, 0);
  assert.equal(p.drop, 52.7);
});
