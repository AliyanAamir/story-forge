import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Studio} from '../core/studio.mjs';

test('retry re-runs a failed agent job on the same card, earlier runs kept in its log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  const s = new Studio(dir, {mode: 'local'});
  const a = s.spawn('builder', 'Builder · X');
  let runs = 0;
  // the job spawns its agent again, like a real retry: it picks the same card back up
  s.retryable(a, async () => (s.spawn('builder', 'Builder · X'), ++runs));
  await assert.rejects(s.retry(a.id), /still running/);
  s.update(a, {type: 'error', text: 'boom'});
  s.markQueued(a.id, 'again');
  assert.equal(s.agents.get(a.id).queued, 'Run again');
  assert.equal(await s.retry(a.id), 1);
  const b = s.agents.get(a.id);
  assert.equal(s.agents.size, 1, 'no second card');
  assert.equal(b.status, 'running');
  assert.equal(b.queued, undefined);
  assert.ok(b.log.some((e) => e.text === 'boom'), 'the failed run stays in its history');
  assert.equal(b.log.at(-1).type, 'restart');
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

test('an agent can ask the user, wait for the answer and hear notes sent mid-run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  const s = new Studio(dir, {mode: 'local'});
  const a = s.spawn('orchestrator', 'Orchestrator');
  const [echo, ask] = s.withUser(a, [{name: 'echo', handler: async () => ({content: [{type: 'text', text: 'ok'}]})}]);
  assert.equal(ask.name, 'ask_user');
  const asked = [];
  s.on('ask', (q) => asked.push(q.question));
  const pending = ask.handler({question: 'Which take for line 8?', options: ['First', 'Second']});
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(asked, ['Which take for line 8?']);
  assert.deepEqual(a.question.options, ['First', 'Second']);
  s.message(a.id, 'Second'); // a message while a question is open answers it
  assert.match((await pending).content[0].text, /"answer":"Second"/);
  assert.equal(a.question, null);
  s.message(a.id, 'Make captions yellow');
  const r = await echo.handler({});
  assert.match(r.content.at(-1).text, /Make captions yellow/);
  assert.equal((await echo.handler({})).content.length, 1, 'a note is delivered once');
  const waiting = ask.handler({question: 'Still there?'});
  await new Promise((r) => setImmediate(r));
  s.stopAll();
  assert.match((await waiting).content[0].text, /stopped/);
  assert.throws(() => s.message(a.id, 'hi'), /finished/);
  fs.rmSync(dir, {recursive: true});
});

test('agent history survives reopening the project; interrupted runs show as stopped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  const s = new Studio(dir, {mode: 'local'});
  const done = s.spawn('editor', 'Editor');
  s.update(done, {type: 'text', text: 'Cut the intro'});
  s.update(done, {type: 'done', cost: 0.1});
  const live = s.spawn('builder', 'Builder · Hook');
  s.update(live, {type: 'tool', tool: 'Write', file: 'scenes/Hook.tsx'});
  s.close();
  s.update(live, {type: 'text', text: 'late event after close'}); // must not overwrite the saved file
  const t = new Studio(dir, {mode: 'local'});
  const cards = t.agentCards();
  assert.deepEqual(cards.map((a) => a.name), ['Builder · Hook', 'Editor']);
  assert.equal(t.agents.get(done.id).status, 'done');
  assert.equal(t.agentLog(done.id)[0].text, 'Cut the intro');
  const back = t.agents.get(live.id);
  assert.equal(back.status, 'error');
  assert.ok(!back.log.some((e) => e.text === 'late event after close'));
  t.clearFinished();
  assert.equal(new Studio(dir, {mode: 'local'}).agents.size, 0);
  fs.rmSync(dir, {recursive: true});
});

test('a stopped agent can be run again or continued after a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  const s = new Studio(dir, {mode: 'local'});
  const a = s.spawn('orchestrator', 'Orchestrator');
  s.retryable(a, async () => 'in-session', {kind: 'orchestrate', args: {goal: 'Cut a 20s reel', directions: [], assets: ['media/a.mp4']}});
  s.update(a, {type: 'text', text: 'Intro scenes are built.'});
  s.update(a, {type: 'tool', tool: 'mcp__studio__build_plan'});
  s.close(); // quitting mid-run: saved as running, shown as interrupted on reopen

  const t = new Studio(dir, {mode: 'local'});
  const b = t.agents.get(a.id);
  assert.equal(b.status, 'error');
  assert.equal(b.retryable, true);
  assert.equal(b.continuable, true);
  const calls = [];
  t.orchestrate = async (args) => (calls.push(args), t.update(t.spawn('orchestrator', 'Orchestrator'), {type: 'error', text: 'Stopped'}), 'ran');
  assert.equal(await t.retry(a.id, {mode: 'continue'}), 'ran');
  assert.match(calls[0].goal, /^CONTINUE AN UNFINISHED RUN/);
  assert.match(calls[0].goal, /Intro scenes are built/);
  assert.match(calls[0].goal, /build_plan/);
  assert.match(calls[0].goal, /Cut a 20s reel$/);
  assert.deepEqual(calls[0].assets, ['media/a.mp4']);
  assert.equal(t.agents.has(a.id), true, 'continue keeps the old card');
  assert.equal(await t.retry(a.id), 'ran');
  assert.equal(calls[1].goal, 'Cut a 20s reel');
  assert.equal(t.agents.size, 1, 'run again reuses the card');
  assert.equal(t.agents.get(a.id).log.filter((e) => e.type === 'restart').length, 2);
  t.close();
  fs.rmSync(dir, {recursive: true});
});

test('cards saved before jobs were stored can still be continued from their task', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  fs.mkdirSync(path.join(dir, '.cache'));
  const old = {id: 'orchestrator-old', role: 'orchestrator', name: 'Orchestrator', status: 'error', purpose: 'Convert this video into a preset.', log: [{type: 'text', text: 'Read the timeline.', at: 1}, {type: 'error', text: 'Stopped', at: 2}], startedAt: 0};
  fs.writeFileSync(path.join(dir, '.cache', 'agents.json'), JSON.stringify([old, {...old, id: 'builder-old', role: 'builder', name: 'Builder · X', purpose: undefined}]));
  const s = new Studio(dir, {mode: 'local'});
  assert.equal(s.agents.get('orchestrator-old').continuable, true);
  assert.equal(s.agents.get('builder-old').retryable, false);
  const calls = [];
  s.orchestrate = async (args) => (calls.push(args), 'ok');
  await s.retry('orchestrator-old', {mode: 'continue'});
  assert.match(calls[0].goal, /Read the timeline\.[\s\S]*Convert this video into a preset\.$/);
  s.removeAgent('builder-old');
  assert.equal(s.agents.has('builder-old'), false);
  s.close();
  fs.rmSync(dir, {recursive: true});
});

test('stopping one agent ends its run and its helpers, not the rest of the team', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  const s = new Studio(dir, {mode: 'local'});
  const boss = s.spawn('orchestrator', 'Orchestrator');
  const helper = s.spawn('editor', 'Editor', {parent: boss});
  const other = s.spawn('scout', 'Scout');
  const sig = (a) => s.common(a).abortController.signal;
  const [bossSig, helperSig, otherSig] = [sig(boss), sig(helper), sig(other)];
  assert.equal(s.stopAgent(boss.id), true);
  assert.equal(bossSig.aborted, true);
  assert.equal(helperSig.aborted, true, 'its helpers stop too');
  assert.equal(otherSig.aborted, false, 'other agents keep running');
  assert.equal(s.agents.get(boss.id).status, 'error');
  assert.equal(s.agents.get(other.id).status, 'running');
  assert.equal(s.stopAgent(boss.id), false);
  s.stopAll();
  assert.equal(otherSig.aborted, true, 'Stop all still reaches every agent');
  s.close();
  fs.rmSync(dir, {recursive: true});
});
