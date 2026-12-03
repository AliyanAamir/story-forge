import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import * as M from '../core/migrate.mjs';
import {editElement, handOffsets} from '../core/sceneedit.mjs';

// a project as the Remotion version left it
function oldProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-mig-'));
  fs.mkdirSync(path.join(dir, 'scenes'));
  fs.mkdirSync(path.join(dir, 'src', 'kit'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'src', 'Timeline.tsx'), 'x');
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), '{}');
  fs.writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div>');
  fs.writeFileSync(path.join(dir, 'scenes', 'Hook.tsx'), "export default () => <h1>{'HELLO'}</h1>;");
  fs.writeFileSync(path.join(dir, 'scenes', 'Unused.tsx'), 'export default () => null;');
  fs.writeFileSync(path.join(dir, 'scenes', 'index.ts'), "export {default as Hook} from './Hook';");
  fs.symlinkSync(os.tmpdir(), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({title: 'old', fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video'}], clips: [{id: 'c', type: 'scene', scene: 'Hook', track: 'v1', start: 0, duration: 60, brief: 'Big hello'}]}));
  const g = (...a) => execFileSync('git', a, {cwd: dir, stdio: 'ignore'});
  g('init', '-q');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'old');
  return dir;
}

test('opening an old project keeps its scenes in legacy/ and clears the old renderer', async () => {
  const dir = oldProject();
  assert.ok(M.needsMigration(dir));
  assert.equal(await M.prepare(dir), true);
  assert.ok(fs.existsSync(path.join(dir, 'legacy', 'scenes', 'Hook.tsx')));
  for (const gone of ['src', 'tsconfig.json', 'node_modules', path.join('scenes', 'Hook.tsx'), path.join('scenes', 'index.ts')]) assert.ok(!fs.existsSync(path.join(dir, gone)), gone);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')).version, 2);
  assert.ok(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').includes('index.html'));
  const log = execFileSync('git', ['log', '--format=%s'], {cwd: dir, encoding: 'utf8'});
  // the old state is a commit to go back to (a 'Before' commit only when it had unsaved changes)
  assert.deepEqual(log.trim().split('\n'), ['Move to HyperFrames: old scenes kept in legacy/scenes', 'old']);
  assert.equal(M.needsMigration(dir), false);
  assert.equal(await M.prepare(dir), false, 'only once');
});

test('only scenes on the timeline wait for conversion, and a converted one stops waiting', async () => {
  const dir = oldProject();
  await M.prepare(dir);
  const p = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
  assert.deepEqual(M.pending(dir, p).map((x) => x.name), ['Hook']);
  assert.ok(M.conversionNotes('Hook', 'SRC').includes('scenes/Hook.html') && M.conversionNotes('Hook', 'SRC').includes('SRC'));
  fs.writeFileSync(path.join(dir, 'scenes', 'Hook.html'), '<template></template>');
  assert.deepEqual(M.pending(dir, p), []);
});

test('hand edits inside a scene: HyperFrames position edits, size, safe styles and text', () => {
  const src = '<template><div id="root"><h1 id="s-title" class="sf-display" style="color: red">Hi</h1><p id="s-sub">Sub</p></div></template>';
  let out = editElement(src, 's-title', {x: 40, y: -12});
  assert.ok(out.includes('data-x="40" data-y="-12" data-hf-edit-base-x="0" data-hf-edit-base-y="0"'));
  assert.deepEqual(handOffsets(out, 's-title'), {x: 40, y: -12, scale: 1, fontSize: null});
  out = editElement(out, 's-title', {fontSize: 120, style: {color: '#00ff00', 'font-weight': '800', background: 'url(x)'}});
  assert.ok(out.includes('style="color: #00ff00; font-size: 120px; font-weight: 800"'));
  out = editElement(out, 's-sub', {text: 'New <sub>'});
  assert.ok(out.includes('<p id="s-sub">New &lt;sub&gt;</p>'));
  out = editElement(out, 's-title', {x: 0, y: 0});
  assert.ok(!out.includes('data-x'));
  assert.throws(() => editElement(src, 'nope', {x: 1}), /No element/);
  assert.throws(() => editElement('<div id="a"><b>x</b></div>', 'a', {text: 'y'}), /other elements/);
});
