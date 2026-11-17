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
  assert.ok(ids.includes('storyforge:remotion-scenes'));
  assert.ok(skillOptions().skills.includes('storyforge:video-editing'));
  assert.ok(!skillOptions(['storyforge:video-editing']).skills.includes('storyforge:video-editing'));
});

test('scene import check allows react, remotion and real Google Fonts only', async () => {
  const {badImports} = await import('../core/project.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-'));
  fs.mkdirSync(path.join(dir, 'scenes'));
  fs.writeFileSync(path.join(dir, 'scenes', 'A.tsx'), `import React from 'react';\nimport {AbsoluteFill} from 'remotion';\nimport {loadFont} from '@remotion/google-fonts/Montserrat';\nimport {loadFont as x} from '@remotion/google-fonts/NotAFont';\nimport gsap from 'gsap';\n`);
  assert.deepEqual(badImports(dir, 'A'), ['@remotion/google-fonts/NotAFont', 'gsap']);
});
