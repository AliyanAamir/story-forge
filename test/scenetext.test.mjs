import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sceneTexts, setSceneTexts, readable} from '../core/scenetext.mjs';

const SRC = `<template>
  <style>
    #root { position: absolute; inset: 0; color: #FFE600; font-family: 'Anton'; }
    .tag::after { content: 'DEV'; }
  </style>
  <div id="root" data-composition-id="Card" data-width="1080" data-height="1920">
    <h1 id="card-name" class="sf-display" data-sf-text="name">ALI HAMZA</h1>
    <p id="card-role" data-sf-text="role">SOFTWARE ENGINEER II</p>
    <ul id="card-list"><li>Login</li><li>Dashboard</li></ul>
    <img src="public/media/cut_0015.png" alt="portrait">
    <p id="card-note">Approves your PR &amp; ships.</p>
    <span data-sf-icon="star"></span>
  </div>
  <script>
    (function () {
      const tl = sf.timeline();
      sf.kinetic(tl, '#card-name', {at: 0.2, preset: 'mask'});
      sf.done('Card', tl);
    })();
  </script>
</template>
`;

test('finds what a viewer reads and nothing else', () => {
  const v = sceneTexts(SRC).map((f) => f.value);
  for (const want of ['ALI HAMZA', 'SOFTWARE ENGINEER II', 'Login', 'Dashboard', 'Approves your PR & ships.']) assert.ok(v.includes(want), `missing ${want}`);
  for (const not of ['#FFE600', 'public/media/cut_0015.png', 'star', 'mask', 'Card', 'DEV', 'Anton', 'portrait']) assert.ok(!v.includes(not), `should skip ${not}`);
});

test('fields are labelled by their data-sf-text key or id', () => {
  const f = sceneTexts(SRC);
  assert.equal(f.find((x) => x.value === 'ALI HAMZA').label, 'name');
  assert.equal(f.find((x) => x.value === 'Approves your PR & ships.').label, 'card-note');
});

test('edits rewrite only that spot and keep the scene valid', () => {
  const f = sceneTexts(SRC);
  const name = f.find((x) => x.value === 'ALI HAMZA');
  const note = f.find((x) => x.value.startsWith('Approves'));
  const {source, changed} = setSceneTexts(SRC, [{id: name.id, from: 'ALI HAMZA', to: 'SARA <K>'}, {id: note.id, from: note.value, to: 'Ships fast'}]);
  assert.equal(changed, 2);
  assert.ok(source.includes('data-sf-text="name">SARA &lt;K&gt;</h1>'));
  assert.ok(source.includes('<p id="card-note">Ships fast</p>'));
  assert.equal(source.replace('SARA &lt;K&gt;', 'ALI HAMZA').replace('Ships fast', 'Approves your PR &amp; ships.'), SRC);
  assert.deepEqual(sceneTexts(source).map((x) => x.value).slice(0, 2), ['SARA <K>', 'SOFTWARE ENGINEER II']);
  assert.throws(() => setSceneTexts(source, [{id: name.id, from: 'ALI HAMZA', to: 'X'}]), /changed|no longer/);
});

test('readable skips colours, paths, CSS values and ids', () => {
  for (const no of ['#fff', 'media/a.png', '12px 4px', 'center', 'translateX(4px)', 'my-id', 'M 0 0 L 1 1']) assert.equal(readable(no), false, no);
  for (const yes of ['404', 'Ship it', 'GO!']) assert.equal(readable(yes), true, yes);
});
