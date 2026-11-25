import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {allowed, needsCredit, shapeResult, searchMusic, downloadMusic, addCredit} from '../core/music.mjs';
import {dropsIn} from '../core/smart.mjs';
import {PEAKS_PER_SEC} from '../core/silence.mjs';

test('only licenses that allow use in a video pass', () => {
  for (const l of ['cc0', 'pdm', 'by', 'by-sa']) assert.ok(allowed(l));
  for (const l of ['by-nc', 'by-nd', 'by-nc-nd', 'by-nc-sa', 'sampling+']) assert.ok(!allowed(l));
  assert.ok(allowed('by-nc', {commercial: false}));
  assert.ok(!allowed('by-nd', {commercial: false}));
  assert.ok(!needsCredit('cc0') && needsCredit('by'));
});

test('results are shaped and filtered, and ids are checked before any download', async () => {
  const r = {id: 'a', title: 'T', creator: 'C', source: 'jamendo', license: 'by', duration: 95000, genres: ['pop'], tags: [{name: 'vocal'}, {name: 'happy'}], foreign_landing_url: 'u', attribution: 'x', url: 'f'};
  assert.equal(shapeResult(r).seconds, 95);
  assert.equal(shapeResult(r).instrumental, false);
  const fake = async () => ({ok: true, json: async () => ({results: [r, {...r, id: 'b', license: 'by-nc'}, {...r, id: 'c', duration: 5000}]})});
  const out = await searchMusic('pop', {fetch: fake, minSeconds: 10});
  assert.deepEqual(out.map((x) => x.id), ['a']);
  await assert.rejects(downloadMusic('../../etc', os.tmpdir(), {fetch: fake}), /Not a track id/);
});

test('credits are appended to notes/credits.md', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  addCredit(dir, {title: 'Song', creator: 'Ann', license: 'by', page: 'p', attribution: '"Song" by Ann is licensed under CC BY', credit: true}, 'media/song.mp3');
  addCredit(dir, {title: 'Two', creator: 'Bo', license: 'cc0', page: 'q', attribution: 'CC0', credit: false}, 'media/two.mp3');
  const md = fs.readFileSync(path.join(dir, 'notes', 'credits.md'), 'utf8');
  assert.match(md, /# Music credits/);
  assert.equal(md.match(/# Music credits/g).length, 1);
  assert.match(md, /no credit required/);
});

test('drops are found where the level jumps', () => {
  const peaks = [...new Array(PEAKS_PER_SEC * 8).fill(0.1), ...new Array(PEAKS_PER_SEC * 6).fill(0.7)];
  const d = dropsIn(peaks, 0, 14);
  assert.ok(d.length >= 1 && Math.abs(d[0] - 8) <= 0.5, `drop at ${d}`);
});
