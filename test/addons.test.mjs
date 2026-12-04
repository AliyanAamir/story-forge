import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STORYFORGE_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-addons-'));
const TB = await import('../core/taste.mjs');
const AD = await import('../core/addons.mjs');

const card = (id, title, moves) => ({id, title, addedAt: 1, tier: 'S', niche: 'tech', summary: '', story: {beats: []}, craft: {techniques: []}, moves});
const moves = [
  {at: 1, kind: 'subject-effect', name: 'Silhouette of light', what: 'the speaker turns into a white glowing shape', how: 'cut-out filled white', build: 'blank_frames glow', gap: null, signature: true, strip: null},
  {at: 6, kind: 'infographic', name: 'Face tracking marks', what: 'yellow brackets and mono coordinates follow the face', how: 'tracked overlay', build: 'HUD brackets', gap: 'no face tracking: marks cannot follow the head', signature: true, strip: null},
  {at: 9, kind: 'type', name: 'Typed serif line', what: 'an italic serif line types on with a cursor', how: 'type-on', build: 'sf.typeOn', gap: null, signature: false, strip: null},
];

test('strips cover every cut and the whole reel', () => {
  const s = TB.stripMoments({duration: 20, cuts: [2, 7.5, 13]});
  assert.equal(s.filter((x) => x.why.startsWith('across the cut')).length, 3);
  assert.ok(s.some((x) => x.at === 0) && s.some((x) => x.at >= 18));
  assert.ok(s.every((x) => x.at >= 0 && x.at + x.span <= 20.01));
  assert.ok(TB.stripMoments({duration: 60, cuts: Array.from({length: 40}, (_, i) => i + 1)}).filter((x) => x.why.startsWith('across')).length <= 16);
});

test('moves are found by words and kind, gaps are kept apart', () => {
  const all = [card('a1', 'Meta Reveal', moves)];
  assert.equal(TB.lookupMoves(all, {query: 'glowing silhouette of the speaker'})[0].name, 'Silhouette of light');
  assert.deepEqual(TB.lookupMoves(all, {kind: 'type'}).map((m) => m.name), ['Typed serif line']);
  assert.ok(!TB.lookupMoves(all, {query: 'tracking brackets'}).some((m) => m.gap));
  assert.deepEqual(TB.gapsOf(all).map((g) => g.name), ['Face tracking marks']);
  assert.equal(TB.moveMix(all).type, 1);
});

test('an add-on closes its gap, is found by a brief, and reaches the Builder only when named', () => {
  const all = [card('a1', 'Meta Reveal', moves)];
  const gap = TB.gapsOf(all)[0];
  assert.equal(AD.openGaps(all, []).length, 1);
  const name = AD.addonName(gap.name, []);
  assert.equal(name, 'FaceTrackingMarks');
  assert.equal(AD.addonName('Word Flow', []), 'WordFlow2', 'a shipped block name is never reused');
  const dir = path.join(AD.addonsDir(), name);
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'block.html'), '<template></template>');
  fs.writeFileSync(path.join(dir, 'addon.json'), JSON.stringify({name, title: 'Face tracking marks', kind: 'infographic', what: 'Brackets lock on the face.', usage: 'For a tech beat.', needs: 'nothing', frames: 90, previews: [], from: {reel: gap.reel, at: gap.at, key: AD.gapKey(gap)}, createdAt: 2}));
  const addons = AD.readAddons();
  assert.equal(addons.length, 1);
  assert.equal(AD.openGaps(all, addons).length, 0);
  assert.equal(AD.lookupAddons(addons, {query: 'brackets on the face'})[0].name, name);
  assert.equal(AD.addonNotes('A calm title card', addons), '');
  assert.match(AD.addonNotes(`Use the FaceTrackingMarks add-on over the speaker`, addons), /block\.html/);
  assert.match(AD.addonGuide(addons), /FaceTrackingMarks/);
  AD.removeAddon(name);
  assert.equal(AD.readAddons().length, 0);
});

test('a guarded wait ends on time, on stop and on success', async () => {
  const {within} = await import('../core/studio.mjs');
  assert.equal(await within(Promise.resolve(7), 1000), 7);
  await assert.rejects(within(new Promise(() => {}), 60), /more than/);
  const c = new AbortController();
  setTimeout(() => c.abort(), 30);
  await assert.rejects(within(new Promise(() => {}), 60000, c.signal), /Stopped/);
  await assert.rejects(within(Promise.reject(new Error('boom')), 1000), /boom/);
});
