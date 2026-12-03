import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeStory, storyCard, STORY_SCHEMA, architectPrompt} from '../core/story.mjs';
import {spotCandidates} from '../core/soundpass.mjs';

const raw = {
  premise: 'He loves leaving work', archetype: 'reveal', length: 10, ending: 'loop-back',
  hooks: [{type: 'question', line: 'Favourite part of the job?', visual: 'POV header', why: 'relatable'}, {type: 'bold-claim', line: 'Best job ever', visual: '', why: ''}],
  beats: [{name: 'turn', at: 4, line: '', visual: 'he looks up', intent: '', intensity: 0.7}, {name: 'hook', at: 2.5, line: 'Favourite part?', visual: '', intent: '', intensity: 0.8}, {name: 'payoff', at: 30, line: 'Leaving.', visual: '', intent: '', intensity: 1}],
  loops: [{question: 'what will he say', opensAt: 0.5, closesAt: 40}],
  payoff: {what: 'Leaving.', at: 5}, emotion: [], picks: [], shots: [], exemplars: ['Gym reveal'], notes: '',
};

test('normalize puts the hook at 0, lines the payoff up and keeps everything inside the length', () => {
  const {plan, fixed} = normalizeStory(raw);
  assert.equal(plan.beats[0].name, 'hook');
  assert.equal(plan.beats[0].at, 0);
  const payoff = plan.beats.find((b) => b.name === 'payoff');
  assert.equal(payoff.at, 5);
  assert.ok(plan.beats.every((b, i, a) => b.at < 10 && (i === 0 || a[i - 1].at <= b.at)));
  assert.equal(plan.loops[0].closesAt, 9.9);
  assert.ok(fixed.length >= 2);
});

test('a plan without hook or payoff beats gets them', () => {
  const {plan} = normalizeStory({...raw, beats: [{name: 'setup', at: 2, line: '', visual: '', intent: '', intensity: 0.4}, {name: 'turn', at: 4, line: '', visual: '', intent: '', intensity: 0.6}]});
  assert.deepEqual(plan.beats.map((b) => b.name), ['hook', 'setup', 'turn', 'payoff']);
});

test('the card and the Sound Pass read the plan', () => {
  const {plan} = normalizeStory(raw);
  const card = storyCard(plan);
  assert.ok(card.includes('He loves leaving work') && card.includes('"Favourite part of the job?"') && card.includes('Gym reveal'));
  const spots = spotCandidates({fps: 30, tracks: [], clips: []}, {story: plan});
  assert.ok(spots.some((s) => s.kind === 'boom' && s.frame === 150));
  assert.ok(spots.some((s) => s.kind === 'impact' && s.why.includes('turn')));
});

test('schema and prompt', () => {
  assert.ok(STORY_SCHEMA.required.includes('payoff') && STORY_SCHEMA.required.includes('hooks'));
  assert.ok(architectPrompt({brief: 'b', media: []}).includes('No footage'));
  assert.ok(architectPrompt({brief: 'b', media: [{src: 'media/a.mp4', type: 'video', duration: 8, hasAudio: true}]}).includes('media/a.mp4 (video, 8.0s, has sound)'));
});

test('two payoff beats become one payoff and a loop', () => {
  const {plan} = normalizeStory({...raw, payoff: {what: 'x', at: 5.07}, beats: [{name: 'hook', at: 0, line: '', visual: '', intent: '', intensity: 0.8}, {name: 'payoff', at: 5.07, line: '', visual: '', intent: '', intensity: 1}, {name: 'payoff', at: 5.97, line: '', visual: '', intent: '', intensity: 0.9}]});
  assert.deepEqual(plan.beats.map((b) => b.name), ['hook', 'payoff', 'loop']);
});
