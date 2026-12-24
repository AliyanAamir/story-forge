// Visual Mode's data: who started whom, the shared clock, the pictures and the story, from run logs as they are on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {makingOf, clockOf, CLOCK} from '../core/makingof.mjs';

const T = 1_700_000_000_000;
const s = (n) => T + n * 1000;
const say = (n, text = 'x') => ({type: 'text', text, at: s(n)});
const tool = (n, name, more = {}) => ({type: 'tool', tool: name, at: s(n), ...more});
const card = (id, role, from, log, more = {}) => ({id, role, name: more.name ?? role, model: 'claude-opus-5-6', color: '#fff', status: 'done', startedAt: s(from), log, ...more});

function folder(t, {agents, project, story, files = []} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-making-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.mkdirSync(path.join(dir, '.cache', 'frames'), {recursive: true});
  if (agents) fs.writeFileSync(path.join(dir, '.cache', 'agents.json'), JSON.stringify(agents));
  if (project) fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project));
  if (story) fs.writeFileSync(path.join(dir, 'story.json'), JSON.stringify(story));
  for (const f of files) fs.writeFileSync(path.join(dir, f), 'x');
  return dir;
}
const bossOf = (m, id) => m.agents.find((a) => a.id === id).parent;

test('the hook comes from the ranked hooks of the story plan', (t) => {
  const m = makingOf(folder(t, {project: {title: 'T', fps: 30, clips: []}, story: {premise: 'p', hooks: [{line: 'We found 58 problems', visual: 'v', why: 'w'}, {line: 'second'}], beats: [{name: 'hook', at: 0}], exemplars: ['Reel A']}}));
  assert.equal(m.story.hook.line, 'We found 58 problems');
  assert.equal(m.story.hooks.length, 2);
  // plans from before ranked hooks, and plans with holes in them
  assert.equal(makingOf(folder(t, {story: {hook: {line: 'old'}}})).story.hook.line, 'old');
  assert.deepEqual(makingOf(folder(t, {story: {premise: 'p'}})).story.beats, []);
});

test('pictures that are gone and file patterns are not offered as images', (t) => {
  const outside = path.join(folder(t, {files: ['still.jpg']}), 'still.jpg');
  const dir = folder(t, {files: ['.cache/frames/Hook-1.png']});
  const read = (n, file) => tool(n, 'Read', {file});
  fs.writeFileSync(path.join(dir, '.cache', 'agents.json'), JSON.stringify([card('r', 'reviewer', 0, [read(1, path.join(dir, '.cache/frames/Hook-1.png')), read(2, path.join(dir, '.cache/critic/m00.jpg')), tool(3, 'Glob', {file: '.cache/frames/Hook-*.png'}), read(4, outside), read(5, `${dir}-2/other.png`)])]));
  const steps = makingOf(dir).agents[0].steps;
  assert.deepEqual(steps.map((x) => x.image), ['.cache/frames/Hook-1.png', null, null, outside, null]);
  assert.deepEqual(steps.map((x) => x.kind), ['look', 'look', 'act', 'look', 'look']);
  assert.equal(steps[4].file, `${dir}-2/other.png`, 'a folder that only starts with the same name is not this project');
});

test('agents without a parent go to the agent that asked, else the Director before the Orchestrator', (t) => {
  const m = makingOf(folder(t, {agents: [
    card('o', 'orchestrator', 0, [say(1), say(900)]),
    card('a', 'director', 5, [say(6), say(30)], {name: 'Story Architect', parent: 'o'}),
    card('d', 'director', 40, [say(41), say(800)], {name: 'Director', parent: 'gone', parentName: 'Orchestrator'}),
    card('early', 'builder', 20, [say(21)]),
    card('b', 'builder', 100, [say(101), say(150)]),
    card('e', 'editor', 200, [say(201), tool(210, 'mcp__timeline__revise_motion_graphic'), say(300)], {parent: 'd'}),
    card('b2', 'builder', 211, [say(212), say(250)]),
    card('late', 'slop', 1000, [say(1001)]),
  ]}));
  assert.equal(bossOf(m, 'b'), 'd');
  assert.equal(bossOf(m, 'd'), 'o', 'a parent whose card was removed is replaced by the lead at work');
  assert.equal(bossOf(m, 'early'), 'o', 'the Story Architect never leads');
  assert.equal(bossOf(m, 'b2'), 'e', 'the Editor had just asked for it');
  assert.equal(bossOf(m, 'late'), null);
  assert.deepEqual(m.agents.map((a) => [a.id, a.depth]), [['o', 0], ['a', 1], ['early', 1], ['d', 1], ['b', 2], ['e', 2], ['b2', 3], ['late', 0]]);
});

test('a loop of parents still shows every agent once', (t) => {
  const m = makingOf(folder(t, {agents: [card('x', 'editor', 0, [say(1)], {parent: 'y'}), card('y', 'editor', 2, [say(3)], {parent: 'x'})]}));
  assert.deepEqual(m.agents.map((a) => a.id).sort(), ['x', 'y']);
});

test('one clock: quiet stretches are drawn short and marked, steps never sit on each other', (t) => {
  const burst = Array.from({length: 40}, (_, i) => say(10 + i * 0.01));
  const m = makingOf(folder(t, {agents: [card('d', 'director', 0, [...burst, say(12), say(12 + 5 * 3600)]), card('b', 'builder', 11, [say(11.5), say(12 + 5 * 3600 + 1)])]}));
  for (const a of m.agents) {
    assert.equal(a.xs.length, a.steps.length);
    for (let i = 1; i < a.xs.length; i++) assert.ok(a.xs[i] - a.xs[i - 1] >= CLOCK.node - 1e-6, `${a.id} step ${i}`);
    assert.ok(a.spans[0].x0 <= a.xs[0] && a.spans.at(-1).x1 <= m.clock.width);
  }
  assert.equal(m.clock.gaps.length, 1);
  assert.equal(Math.round(m.clock.gaps[0].ms / 3600000), 5);
  assert.ok(m.clock.gaps[0].x1 - m.clock.gaps[0].x0 <= CLOCK.longest);
  // the clock never runs backwards, whichever lane you read it from
  const all = m.agents.flatMap((a) => a.steps.map((x, i) => [x.at, a.xs[i]])).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  for (let i = 1; i < all.length; i++) assert.ok(all[i][1] >= all[i - 1][1]);
  for (let i = 1; i < m.clock.points.length; i++) assert.ok(m.clock.points[i][0] > m.clock.points[i - 1][0] && m.clock.points[i][1] >= m.clock.points[i - 1][1]);
  assert.deepEqual(clockOf([]), {width: 0, gaps: [], points: []});
});

test('what is already drawn does not move when a running job adds steps', (t) => {
  const log = [say(1), say(5), say(60)];
  const xs = (l, now) => makingOf(folder(t, {agents: [card('d', 'director', 0, l, {status: 'running'})]}), {now: s(now)}).agents[0];
  const before = xs(log, 70), after = xs([...log, say(90), say(95)], 100);
  assert.deepEqual(after.xs.slice(0, 3), before.xs);
  assert.equal(before.endedAt, s(70), 'a running agent is at work until now');
});

test('a card that was run again keeps both runs on the clock', (t) => {
  const m = makingOf(folder(t, {agents: [card('e', 'editor', 4000, [say(1), say(20), {type: 'restart', text: 'Run again from the start', at: s(4000)}, say(4010)])]}));
  const a = m.agents[0];
  assert.equal(a.startedAt, s(1));
  assert.equal(a.spans.length, 2);
  assert.ok(a.spans[0].x1 < a.spans[1].x0);
  assert.ok(a.steps.some((x) => x.kind === 'restart') && Math.min(...a.xs) >= 0);
});

test('cards with holes, a folder without project.json and a project without agents all open', (t) => {
  const bare = makingOf(folder(t, {agents: [{id: 'q', startedAt: s(0)}, {id: 'r', role: 'builder', name: 'B', log: [{type: 'text', text: 'no time'}]}, null]}));
  assert.deepEqual(bare.agents.map((a) => [a.model, a.status]), [['', 'done'], ['', 'done']]);
  assert.ok(bare.agents.every((a) => a.xs.every(Number.isFinite)));
  assert.match(bare.title, /^sf-making-/);
  assert.deepEqual(bare.scenes, []);
  const quiet = makingOf(folder(t, {agents: [], project: {title: 'Q', fps: 30, clips: [{id: 'c', type: 'scene', scene: 'Hook', brief: 'A hook', start: 0, duration: 30}]}, story: {hooks: [{line: 'h'}], beats: []}, files: ['.cache/frames/Hook-1.png', '.cache/frames/Hook-2.png', '.cache/frames/Hookv2-1.png']}));
  assert.equal(quiet.agents.length, 0);
  assert.deepEqual(quiet.scenes[0].frames, ['.cache/frames/Hook-1.png', '.cache/frames/Hook-2.png']);
  assert.ok(quiet.scenes[0].rev > 0);
  assert.equal(quiet.story.hook.line, 'h');
});
