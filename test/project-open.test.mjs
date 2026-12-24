import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-open-'));
process.env.STORYFORGE_PROJECTS = root;
const P = await import('../core/project.mjs');
test.after(() => fs.rmSync(root, {recursive: true, force: true}));

// Quitting while a project was being created left it with an empty history, and it could never be opened again.
test('a project whose creation was cut off before its first version still opens', async () => {
  const dir = path.join(root, 'cut-off');
  fs.cpSync(new URL('../template', import.meta.url), dir, {recursive: true});
  execFileSync('git', ['init', '-q'], {cwd: dir});
  await P.openProject('cut-off');
  assert.deepEqual((await P.history(dir)).map((v) => v.message), ['Create project']);
});

test('opening a project again adds no version', async () => {
  const dir = await P.openProject('fresh');
  await P.openProject('fresh');
  assert.equal((await P.history(dir)).length, 1);
});
