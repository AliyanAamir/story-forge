import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gapsAgainst, passes, fixBrief, criticPrompt, CRITIC_SCHEMA, BAR} from '../core/critic.mjs';

const targets = {reels: 12, hookFirstCut: 0.6, avgShot: 1.4, onBeatPct: 70, wordsPerSec: 2.8, duration: 22};
const good = {duration: 24, hookFirstCut: 0.7, avgShot: 1.5, onBeatPct: 65, wordsPerSec: 2.6};

test('a render close to the top reels has no gaps', () => {
  assert.deepEqual(gapsAgainst(good, targets), []);
  assert.deepEqual(gapsAgainst(good, {reels: 0}), []);
});

test('slow opens, long shots, off-beat cuts, slow talk and long videos become owned fixes', () => {
  const g = gapsAgainst({duration: 60, hookFirstCut: 3, avgShot: 4, onBeatPct: 20, wordsPerSec: 1.2}, targets);
  const by = Object.fromEntries(g.map((x) => [x.metric, x]));
  for (const k of ['first cut', 'average shot', 'cuts on beat', 'words per second', 'length']) assert.ok(by[k], k);
  assert.equal(by.length.owner, 'director');
  assert.equal(by['first cut'].owner, 'editor');
  assert.equal(gapsAgainst({...good, hookFirstCut: null}, targets)[0].verdict, 'static opening');
});

test('story and overall both have to clear the bar', () => {
  assert.equal(passes({scores: {story: BAR.story, overall: BAR.overall}}), true);
  assert.equal(passes({scores: {story: BAR.story - 1, overall: 10}}), false);
  assert.equal(passes({scores: {story: 10, overall: BAR.overall - 0.5}}), false);
});

test('the fix brief groups by owner, most important first', () => {
  const b = fixBrief({round: 1, scores: {story: 5, overall: 6}, verdict: 'The hook is buried.', fixes: [{priority: 2, owner: 'editor', at: 3, issue: 'dead air', fix: 'cut 3-4.5s'}, {priority: 1, owner: 'story', at: null, issue: 'no hook', fix: 'open on the result'}]});
  assert.ok(b.indexOf('story:') < b.indexOf('editor:'));
  assert.ok(b.includes('3s: dead air → cut 3-4.5s'));
});

test('the prompt carries numbers, plan, exemplars and frames; schema scores story', () => {
  const p = criticPrompt({measured: {duration: 20, cuts: 9, avgShot: 2, hookFirstCut: 0.5, onBeatPct: 50, bpm: 120, drops: [8], wordsPerSec: 2, firstWordAt: 0.2}, script: [{at: 0.2, text: 'hi'}], frames: [{file: '/f/1.jpg', at: 0}], gaps: [], targets, story: {archetype: 'reveal'}, exemplars: [{title: 'X', tier: 'S', story: {archetype: 'reveal', hook: {line: 'wait', at: 0.3}, beats: []}, whyItWorks: 'w', thumb: '/t.jpg'}], sound: null, lint: [], round: 1});
  for (const s of ['/f/1.jpg', '/t.jpg', 'reveal', 'fix round 1', '0.2s hi']) assert.ok(p.includes(s), s);
  assert.ok(CRITIC_SCHEMA.properties.scores.required.includes('story'));
});
