import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {libraryIndex, searchLibrary, copyScene, KINDS} from '../core/librarian.mjs';

// a fake projects root: one past project with a scene that uses a logo, and the current project
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-lib-'));
  const old = path.join(root, 'old');
  fs.mkdirSync(path.join(old, 'scenes'), {recursive: true});
  fs.mkdirSync(path.join(old, 'public', 'media'), {recursive: true});
  fs.writeFileSync(path.join(old, 'public', 'media', 'logo.png'), 'png');
  fs.writeFileSync(path.join(old, 'scenes', 'EndCard.html'), '<template><div id="root" data-composition-id="EndCard"><img src="public/media/logo.png"></div><script>sf.done(\'EndCard\', sf.timeline());</script></template>\n');
  fs.writeFileSync(path.join(old, 'project.json'), JSON.stringify({title: 'Old reel', fps: 30, width: 1080, height: 1920, clips: [{id: 'a', type: 'scene', scene: 'EndCard', brief: 'Logo end card on espresso black', duration: 60}]}));
  const cur = path.join(root, 'cur');
  fs.mkdirSync(path.join(cur, 'scenes'), {recursive: true});
  fs.writeFileSync(path.join(cur, 'project.json'), JSON.stringify({title: 'Now', clips: [{id: 'b', type: 'scene', scene: 'Hook', brief: 'hook', duration: 30}]}));
  fs.writeFileSync(path.join(cur, 'scenes', 'Hook.html'), 'x');
  return {root, cur};
}

test('the index covers every kind, and past scenes come from other projects only', () => {
  const {root, cur} = fixture();
  const ix = libraryIndex({root, currentDir: cur});
  for (const i of ix) assert.ok(KINDS.includes(i.kind), i.kind);
  const scenes = ix.filter((i) => i.kind === 'scene');
  assert.deepEqual(scenes.map((s) => s.scene), ['EndCard']);
  assert.ok(ix.some((i) => i.kind === 'skill') && ix.some((i) => i.kind === 'preset'));
});

test('search finds a past scene by what it shows', () => {
  const {root, cur} = fixture();
  const ix = libraryIndex({root, currentDir: cur});
  const hits = searchLibrary(ix, 'logo end card', {kinds: ['scene']});
  assert.equal(hits[0].id, 'scene:old/EndCard');
});

test('reusing a scene copies its code and the media it uses', () => {
  const {root, cur} = fixture();
  const item = libraryIndex({root, currentDir: cur}).find((i) => i.id === 'scene:old/EndCard');
  const r = copyScene(item, cur, 'OutroCard');
  assert.ok(fs.existsSync(path.join(cur, 'scenes', 'OutroCard.html')));
  const copied = fs.readFileSync(path.join(cur, 'scenes', 'OutroCard.html'), 'utf8');
  assert.ok(copied.includes('data-composition-id="OutroCard"') && copied.includes("sf.done('OutroCard'"));
  assert.deepEqual(r.media, ['media/logo.png']);
  assert.ok(fs.existsSync(path.join(cur, 'public', 'media', 'logo.png')));
  assert.throws(() => copyScene(item, cur, 'OutroCard'), /exists/);
});
