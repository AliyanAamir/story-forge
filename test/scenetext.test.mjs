import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sceneTexts, setSceneTexts, readable} from '../core/scenetext.mjs';

const SRC = `import React from 'react';
import {AbsoluteFill} from 'remotion';
import {KineticText} from '../src/kit';
const YELLOW = '#FFE600';
const NAME = 'ALI HAMZA';
const SRC_IMG = 'media/cut_0015.png';
const DOODLES = ['star', 'squig', 'x'];
const ITEMS = ['Login', 'Dashboard'];
const ease = {extrapolateLeft: 'clamp'};
export default function Scene() {
  const letters = ['F', 'A', 'A', 'H', '!'];
  return (
    <AbsoluteFill style={{color: YELLOW, transformOrigin: 'center center', fontFamily: 'Anton'}}>
      <KineticText text="WE NEED" preset="mask" />
      <div className="tag" label="DEV">SOFTWARE ENGINEER II</div>
      <span>{letters.map((l) => l)}</span>
      <p>Approves your PR.</p>
    </AbsoluteFill>
  );
}
`;

test('finds what a viewer reads and nothing else', () => {
  const v = sceneTexts(SRC).map((f) => f.value);
  for (const want of ['ALI HAMZA', 'Login', 'Dashboard', 'FAAH!', 'WE NEED', 'DEV', 'SOFTWARE ENGINEER II', 'Approves your PR.']) assert.ok(v.includes(want), `missing ${want}`);
  for (const not of ['#FFE600', 'media/cut_0015.png', 'star', 'clamp', 'center center', 'Anton', 'mask', 'tag', 'react']) assert.ok(!v.includes(not), `should skip ${not}`);
});

test('edits rewrite only that spot and keep the scene valid', () => {
  const fields = sceneTexts(SRC);
  const f = (value) => fields.find((x) => x.value === value);
  const {source, changed} = setSceneTexts(SRC, [
    {id: f('FAAH!').id, from: 'FAAH!', to: 'NOOO'},
    {id: f('WE NEED').id, from: 'WE NEED', to: `LET'S "GO"`},
    {id: f('Approves your PR.').id, from: 'Approves your PR.', to: 'Ships on {Friday}'},
    {from: 'ALI HAMZA', to: 'SARA KHAN'},
  ]);
  assert.equal(changed, 4);
  assert.ok(source.includes(`['N', 'O', 'O', 'O']`));
  assert.ok(source.includes('text={"LET\'S \\"GO\\""}'), source);
  assert.ok(source.includes(`{"Ships on {Friday}"}`));
  assert.ok(source.includes(`const NAME = 'SARA KHAN';`));
  assert.ok(source.includes(`const YELLOW = '#FFE600';`), 'everything else untouched');
  const again = sceneTexts(source).map((x) => x.value);
  assert.ok(again.includes('NOOO') && again.includes('SARA KHAN') && again.includes('Ships on {Friday}'));
});

test('a stale edit is refused instead of clobbering newer text', () => {
  assert.throws(() => setSceneTexts(SRC, [{from: 'NOT THERE', to: 'x'}]), /no longer/);
});

test('readable() skips colours, paths and CSS', () => {
  for (const s of ['#fff', 'rgba(0,0,0,.5)', 'media/a.mp4', '12px', 'translateY(-50%)', 'stroke-fill', '244,242,238', 'M 300 1416 C 1']) assert.equal(readable(s), false, s);
  for (const s of ['404', 'Page not found', 'TALK.', 'café']) assert.equal(readable(s), true, s);
});
