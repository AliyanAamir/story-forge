import test from 'node:test';
import assert from 'node:assert/strict';
import {editCaptionWords} from '../core/captionedit.mjs';

const w = (t, s, e) => ({text: t, start: s, end: e});
const words = [w('Bro,', 0, 10), w('AHS', 12, 20), w('has', 21, 28), w('built', 29, 40), w('it.', 40, 50), w('Ask', 60, 70), w('the', 70, 72), w('Manager', 72, 90), w('at', 91, 95), w('Gen', 100, 108), w('Vis', 108, 120), w('we', 125, 126), w('Manager', 130, 150)];

test('edit_captions replaces words and phrases, keeping their timing', () => {
  const r = editCaptionWords(words, {replacements: [{find: 'ahs', replace: 'AI'}, {find: 'Gen Vis', replace: 'ZENVEUS'}, {find: 'manager', replace: 'MANAGERS', all: true}, {find: 'nothing here', replace: 'x'}]});
  const t = r.words.map((x) => x.text);
  assert.deepEqual(t.filter((x) => /AI|ZENVEUS|MANAGERS/.test(x)), ['AI', 'MANAGERS', 'ZENVEUS', 'MANAGERS']);
  const ai = r.words.find((x) => x.text === 'AI');
  assert.deepEqual([ai.start, ai.end], [12, 20]);
  const z = r.words.find((x) => x.text === 'ZENVEUS');
  assert.deepEqual([z.start, z.end], [100, 120], 'a merged phrase spans both words');
  assert.deepEqual(r.missing, ['nothing here']);
  assert.equal(r.words.length, words.length - 1);
});

test('near picks one hit; min frames stretch short words into the pause', () => {
  const r = editCaptionWords(words, {replacements: [{find: 'manager', replace: 'BOSS', near: 140}], minFrames: 6});
  assert.equal(r.words.filter((x) => x.text === 'BOSS').length, 1);
  assert.equal(r.words.at(-1).text, 'BOSS');
  const we = r.words.find((x) => x.text === 'we');
  assert.equal(we.end, 130 > 125 + 6 ? 131 : 130);
  const the = r.words.find((x) => x.text === 'the');
  assert.equal(the.end, 72, 'never overlaps the next word');
});
