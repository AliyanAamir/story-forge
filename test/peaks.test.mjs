import test from 'node:test';
import assert from 'node:assert/strict';
import {peaks} from '../core/project.mjs';

test('peaks take the loudest sample per bucket, sqrt-scaled', () => {
  const s = new Int16Array([0, 100, -32768, 0, 8192, 0, 0]);
  assert.deepEqual(peaks(s, 3), [1, 0.5, 0]);
});
