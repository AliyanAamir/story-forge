import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {rankSkills, skillOptions, readSkillMeta, listSkills} from '../core/skills.mjs';
import {findCredits, balanceTool} from '../core/higgsfield.mjs';
import {runnableModel, blockedModels, sumUsage, MODELS} from '../core/agent.mjs';

const sk = (name, description) => ({id: `t:${name}`, name, description, builtin: true});

test('router offers only skills that match the job', () => {
  const skills = [sk('herk-cut-silences', 'Cut silences and dead air from talking head footage'), sk('openmontage-d3-viz', 'Charts and data visualisation'), sk('motion-design', 'Easing and timing')];
  assert.deepEqual(rankSkills(skills, 'Remove the silences from my talking head take').map((s) => s.name), ['herk-cut-silences']);
  assert.deepEqual(rankSkills(skills, 'make it nicer'), []);
});

test('a skill the user names always comes first', () => {
  const skills = [sk('herk-cut-silences', 'Cut silences'), sk('stickman-story-shorts', 'Stickman shorts')];
  assert.equal(rankSkills(skills, 'use stickman story shorts for this, and cut silences')[0].name, 'stickman-story-shorts');
});

test('connector skills are offered only while the connector is live', () => {
  const topic = 'Turn my script into a stickman story short';
  const on = skillOptions([], {role: 'director', topic, requires: {higgsfield: true}}).skills ?? [];
  const off = skillOptions([], {role: 'director', topic, requires: {higgsfield: false}}).skills ?? [];
  assert.ok(on.includes('storyforge:stickman-story-shorts'));
  assert.ok(!off.includes('storyforge:stickman-story-shorts'));
  assert.ok(on.length <= 2);
});

test('builders always get the scene skill, plus at most two routed ones', () => {
  const ids = skillOptions([], {role: 'builder', topic: 'A kinetic title card with a bar chart counting up'}).skills;
  assert.equal(ids[0], 'storyforge:remotion-scenes');
  assert.ok(ids.length <= 3);
});

test('YAML block-scalar descriptions are read in full', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-'));
  const f = path.join(dir, 'SKILL.md');
  fs.writeFileSync(f, '---\nname: x\ndescription: |\n  First line of the description.\n  Second line.\nversion: 1\n---\n# body');
  assert.equal(readSkillMeta(f).description, 'First line of the description. Second line.');
  assert.ok(listSkills().every((s) => s.description.length > 3), 'every shipped skill has a readable description');
});

test('credits are found in common account shapes', () => {
  assert.equal(findCredits({user: {email: 'a@b.c'}, credits: 120}), 120);
  assert.equal(findCredits({account: {balance: '42.5'}}), 42.5);
  assert.equal(findCredits('Plan: pro, 1,250 credits left'), 1250);
  assert.equal(findCredits(JSON.stringify({data: {credit_balance: 0}})), 0);
  assert.equal(findCredits({nothing: 'here'}), null);
});

test('the balance tool is one that needs no arguments', () => {
  const tools = [{name: 'generate_image', inputSchema: {required: ['prompt']}}, {name: 'get_balance', inputSchema: {type: 'object'}}];
  assert.equal(balanceTool(tools).name, 'get_balance');
});

test('no role defaults to Fable, and a blocked model falls back', () => {
  assert.ok(Object.values(MODELS).every((m) => !m.includes('fable')));
  blockedModels.add('claude-fable-5-2');
  assert.equal(runnableModel('claude-fable-5-2'), 'claude-opus-5-5');
  blockedModels.clear();
  assert.equal(runnableModel('claude-fable-5-2'), 'claude-fable-5-2');
});

test('usage sums every model a run called', () => {
  assert.deepEqual(sumUsage({a: {inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 20}, b: {inputTokens: 1, outputTokens: 1}}), {input: 11, output: 6, cacheRead: 100, cacheWrite: 20});
});
