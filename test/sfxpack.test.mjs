import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pack, take, KIND_NAMES} from '../core/sfxlib.mjs';
import {FONTS, FONT_GROUPS} from '../core/fonts.mjs';

test('the sound pack has recorded takes for every kind, each file present with a hit time', () => {
  const m = pack();
  for (const k of KIND_NAMES) {
    assert.ok(m[k]?.length >= 2, `${k} has takes`);
    for (const t of m[k]) {
      assert.ok(fs.existsSync(take(k, m[k].indexOf(t)).path), t.file);
      assert.ok(t.peak >= 0 && t.peak <= t.dur, `${t.file} peak inside`);
      assert.match(t.license, /CC0/);
    }
  }
  assert.notEqual(take('whoosh', 0).file, take('whoosh', 1).file, 'repeat uses rotate');
});

test('fonts: every grouped font has a loader and the list is wide', () => {
  const ts = fs.readFileSync(new URL('../template/src/kit/fonts.ts', import.meta.url), 'utf8');
  for (const f of FONTS) assert.ok(ts.includes(`'${f}':`), f);
  assert.ok(FONTS.length >= 80);
  assert.equal(new Set(FONTS).size, FONTS.length, 'no font listed twice');
  assert.ok(Object.keys(FONT_GROUPS).length >= 8);
});
