import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseRepo, readSkillMeta, listSkills, skillOptions} from '../core/skills.mjs';

test('parses GitHub skill links, including /tree/branch/folder', () => {
  assert.deepEqual(parseRepo('https://github.com/Leonxlnx/cinetic'), {owner: 'Leonxlnx', repo: 'cinetic', branch: undefined, sub: ''});
  assert.deepEqual(parseRepo('https://github.com/MengTo/Skills/tree/main/agent-skills/web-design/html-demo'), {owner: 'MengTo', repo: 'Skills', branch: 'main', sub: 'agent-skills/web-design/html-demo'});
  assert.throws(() => parseRepo('https://evil.example/x/y'), /GitHub link/);
  assert.throws(() => parseRepo('git@github.com:a/b.git'), /GitHub link/);
});

test('reads SKILL.md frontmatter', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sk-')), 'SKILL.md');
  fs.writeFileSync(f, '---\nname: "cut-to-beat"\ndescription: Cuts on the beat.\n---\nBody');
  assert.deepEqual(readSkillMeta(f), {name: 'cut-to-beat', description: 'Cuts on the beat.'});
});

test('bundled skills are listed and enabled unless switched off', () => {
  const ids = listSkills().filter((s) => s.builtin).map((s) => s.id);
  assert.ok(ids.includes('storyforge:storyforge-scenes'));
  assert.ok(!ids.some((id) => /storyforge:remotion-/.test(id)), 'no Remotion skills ship');
  assert.ok(skillOptions().skills.includes('storyforge:video-editing'));
  assert.ok(!skillOptions(['storyforge:video-editing']).skills.includes('storyforge:video-editing'));
});

const GOOD = `<template>
  <style>#root { position: absolute; inset: 0; }</style>
  <div id="root" data-composition-id="A" data-width="1080" data-height="1920"><h1 id="a-title" data-sf-text="title">Hi</h1></div>
  <script>(function () { const tl = sf.timeline(); sf.reveal(tl, '#a-title', {at: 0.2}); sf.done('A', tl); })();</script>
</template>
`;

test('scene check passes a clean scene and names every broken rule with its fix', async () => {
  const {checkScene} = await import('../core/project.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-'));
  fs.mkdirSync(path.join(dir, 'scenes'));
  fs.writeFileSync(path.join(dir, 'scenes', 'A.html'), GOOD);
  assert.deepEqual(await checkScene(dir, 'A'), []);
  fs.writeFileSync(path.join(dir, 'scenes', 'B.html'), '<div id="root"><script src="https://cdn.example/gsap.js"></script><script>setTimeout(() => {}, 1); Math.random(); tl.to(x, {repeat: -1})</script></div>');
  const bad = (await checkScene(dir, 'B')).join('\n');
  for (const want of ['<template>', 'data-composition-id="B"', "sf.done('B', tl)", 'Remove <script src', 'No network files', 'sf.rand', 'No timers', 'repeat: -1']) assert.ok(bad.includes(want), want);
});

test('no shipped skill sends HyperFrames a usage note', () => {
  const root = new URL('../skills-plugin/skills/', import.meta.url);
  const hits = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, {withFileTypes: true})) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(md|mjs|js|sh)$/.test(e.name) && /hyperframes events|events --skill|hyperframes feedback --rating/.test(fs.readFileSync(f, 'utf8'))) hits.push(f);
    }
  };
  walk(root.pathname);
  assert.deepEqual(hits, []);
});
