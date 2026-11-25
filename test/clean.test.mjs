import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ff} from '../core/project.mjs';
import {cleanMetadata, metadataOf} from '../core/clean.mjs';

test('cleaning strips tags and encoder notes, and the file still plays', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-clean-'));
  const f = path.join(dir, 'v.mp4');
  await ff('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30:duration=1', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libx264', '-c:a', 'aac', '-metadata', 'title=Made with AI', '-metadata', 'comment=generated', f]);
  const before = await metadataOf(f);
  assert.equal(before.tags.title, 'Made with AI');
  assert.ok(before.notes.length);
  await cleanMetadata(f);
  const after = await metadataOf(f);
  assert.equal(after.tags.title, undefined);
  assert.equal(after.tags.comment, undefined);
  assert.equal(after.tags.encoder, undefined);
  assert.equal(after.tags['video.encoder'], undefined);
  assert.deepEqual(after.notes, []);
  await ff('ffmpeg', ['-v', 'error', '-i', f, '-f', 'null', '-']);
  fs.rmSync(dir, {recursive: true});
});
