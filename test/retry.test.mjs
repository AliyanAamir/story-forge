import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Studio} from '../core/studio.mjs';

test('retry re-runs a failed agent job once and removes its card', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  const s = new Studio(dir, {mode: 'local'});
  const a = s.spawn('builder', 'Builder · X');
  let runs = 0;
  s.retryable(a, async () => ++runs);
  await assert.rejects(s.retry(a.id), /still running/);
  s.update(a, {type: 'error', text: 'boom'});
  assert.equal(await s.retry(a.id), 1);
  assert.equal(s.agents.has(a.id), false);
  await assert.rejects(s.retry(a.id), /no longer be retried/);
  fs.rmSync(dir, {recursive: true});
});

test('only media in the project bin can be handed to agents as assets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  const p = JSON.parse(fs.readFileSync(new URL('../template/project.json', import.meta.url)));
  p.media = [{src: 'media/remote.png', type: 'image', width: 1200, height: 800, duration: 0, thumb: '/x'}];
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(p));
  const s = new Studio(dir, {mode: 'local'});
  assert.deepEqual(s.resolveAssets(['media/remote.png', '../../etc/passwd', 'media/missing.mp4']), [{src: 'media/remote.png', type: 'image', width: 1200, height: 800, duration: 0}]);
  fs.rmSync(dir, {recursive: true});
});
