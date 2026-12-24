import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Iterations, MAX_ITERATIONS, ITERATION_MS, JOB_MS, PREP_MS, SETTLE_MS, GRACE_MS, FINAL_CHECK_MS, CRITIQUE_MS} from '../core/iterations.mjs';
import {Studio} from '../core/studio.mjs';
import {PERSONAS} from '../core/agent.mjs';
import {commit} from '../core/project.mjs';
import {inTurn, RENDERS_AT_ONCE} from '../core/render.mjs';
import {execFileSync} from 'node:child_process';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const studio = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-it-'));
  fs.copyFileSync(new URL('../template/project.json', import.meta.url), path.join(dir, 'project.json'));
  const s = new Studio(dir, {mode: 'local'});
  t.after(() => (s.close(), fs.rmSync(dir, {recursive: true, force: true})));
  return s;
};
const STORY = {premise: 'nobody checks', archetype: 'problem-agitate-solve', length: 30, hooks: [{line: 'Nobody checks', visual: '', type: 'bold-claim'}], beats: [{name: 'hook', at: 0, line: 'x', visual: '', intent: '', intensity: 1}], loops: [], payoff: {at: 20, what: 'the check'}, ending: 'cta', exemplars: []};
const never = async function* () { yield {type: 'text', text: 'working'}; await new Promise(() => {}); };

test('a whole video fits in ten minutes, however badly every step runs', () => {
  const worst = PREP_MS + ITERATION_MS.reduce((a, b) => a + b, 0) + SETTLE_MS * (MAX_ITERATIONS + 1) + GRACE_MS * 2 + FINAL_CHECK_MS;
  assert.ok(worst <= JOB_MS && JOB_MS <= 10 * 60 * 1000, `${worst / 1000} s`);
  assert.ok(MAX_ITERATIONS >= 2 && CRITIQUE_MS < ITERATION_MS[1], 'the second iteration always has room for a critique');
});

test('each iteration has its own limit, and time saved goes to the next one', (t) => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout', 'setInterval']}); // the test's own clock: a busy Mac cannot make it late, and every number is exact
  const it = new Iterations({ms: [1000, 500, 100], prep: 300});
  assert.equal(it.n, 0);
  assert.equal(it.remaining(), 300);
  assert.equal(it.ahead(), 1300);
  t.mock.timers.tick(40);
  assert.equal(it.remaining(), 260);
  it.next();
  assert.equal(it.remaining(), 1260);
  it.next(); it.next();
  assert.ok(it.last);
  assert.equal(it.remaining(), 1860, 'nothing saved is lost');
  assert.equal(it.ahead(), 0);
  it.close();
});

test('the app hears about the clock: start, pause, next', () => {
  const seen = [];
  const it = new Iterations({ms: 1000, onClock: (f) => seen.push([f.label, f.paused, f.endsAt === null])});
  it.pause(); it.resume(); it.next(); it.close();
  assert.deepEqual(seen, [['Iteration 1 of 3', false, false], ['Iteration 1 of 3', true, true], ['Iteration 1 of 3', false, false], ['Iteration 2 of 3', false, false]]);
});

test('iterations run one after another by themselves and then end', async () => {
  const seen = [];
  const it = new Iterations({max: 3, ms: 30, onStart: (n) => seen.push(`start ${n}`), onTimeUp: (n) => seen.push(`up ${n}`), onOver: () => seen.push('over')});
  for (let i = 0; i < 200 && !seen.includes('over'); i++) await wait(25); // a busy Mac fires the timers late
  assert.deepEqual(seen, ['up 1', 'start 2', 'up 2', 'start 3', 'up 3', 'over']);
  assert.equal(it.next(), false);
});

test('finishing early starts the next iteration with its own time and what was saved; waiting for the user does not count', (t) => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout', 'setInterval']});
  const it = new Iterations({max: 2, ms: 80});
  t.mock.timers.tick(50);
  assert.equal(it.next(), true);
  assert.equal(it.remaining(), 110);
  it.pause();
  t.mock.timers.tick(5000);
  assert.equal(it.over, false);
  assert.equal(it.remaining(), 110);
  it.resume();
  t.mock.timers.tick(109);
  assert.equal(it.over, false);
  t.mock.timers.tick(1);
  assert.equal(it.over, true);
  it.close();
});

test('time the computer slept does not count, whichever timer notices it first', async () => {
  for (const notice of ['beat', 'limit']) {
    const it = new Iterations({ms: [5000, 5000]});
    const faces = [];
    it.onClock = (f) => faces.push(f);
    // as after an hour with the lid closed: the clock last looked an hour ago, and this iteration is long past its limit
    it.since -= 3600e3 + 2000;
    it.seen -= 3600e3;
    assert.equal(it.remaining(), 0);
    if (notice === 'beat') await wait(1100);
    else assert.equal(it.look(), true);
    assert.equal(it.n, 1, 'the iteration goes on');
    assert.ok(it.remaining() > 1500 && it.remaining() <= 3000, `${it.remaining()} ms`);
    assert.equal(faces.length, 1, 'the app hears the corrected time');
    assert.equal(it.look(), false);
    it.close();
  }
});

test('a step that never returns is given up, and the next iteration starts', async (t) => {
  const s = studio(t);
  await s.iterated({max: 2, ms: 40, settle: 10, grace: 5000}, async () => {
    const lead = s.spawn('director', 'Director');
    const helper = s.spawn('editor', 'Editor', {parent: lead});
    const [stuck, quick] = s.withUser(lead, [
      {name: 'stuck', handler: () => new Promise(() => {})},
      {name: 'quick', handler: async () => ({content: [{type: 'text', text: 'ok'}]})},
    ]);
    const r = await stuck.handler({});
    assert.equal(r.isError, true);
    assert.match(r.content.at(-1).text, /Iteration 2 of 2.*new iteration has started/);
    assert.equal(helper.status, 'error');
    assert.match(helper.log.at(-1).text, /Iteration 1 ran out of time/);
    assert.equal(lead.status, 'running', 'who leads the job carries on');
    await wait(60);
    assert.match((await quick.handler({})).content[0].text, /All iterations are finished/);
  });
  assert.equal(s.iter, null);
});

test('a job whose agents hang still completes: the Director ends first, then the Orchestrator', async (t) => {
  const s = studio(t);
  let report;
  await s.iterated({max: 2, ms: 30, grace: 20, settle: 10, prep: true}, async () => {
    const top = s.spawn('orchestrator', 'Orchestrator');
    const lead = s.spawn('director', 'Director', {parent: top});
    s.common(top, ''); s.common(lead, '');
    const first = s.drive(lead, never()).then(() => assert.equal(top.status, 'running'));
    report = await s.drive(top, never());
    await first;
    assert.deepEqual([lead.status, top.status], ['done', 'done']);
  });
  assert.equal(report.text, 'working');
});

test('Stop still reads as stopped, not as finished', async (t) => {
  const s = studio(t);
  await assert.rejects(s.iterated({ms: 5000}, async () => {
    const a = s.spawn('editor', 'Editor');
    s.common(a, '');
    setTimeout(() => s.stopAll(), 10);
    await s.drive(a, (async function* () { await wait(40); throw new Error('aborted'); yield 0; })());
  }));
  assert.equal([...s.agents.values()][0].status, 'error');
  assert.equal(s.iter, null);
});

test('a build that runs out of time goes on with the missing scenes only, then reviews', async (t) => {
  const s = studio(t);
  const built = [];
  let reviewed = 0, slow = true;
  s.review = async () => void reviewed++;
  s.buildScene = async (shot) => {
    if (shot.name === 'B' && slow) return (slow = false), await wait(60), false;
    built.push(shot.name);
    return true;
  };
  const shot = (name) => ({name, brief: name, durationInFrames: 30});
  await s.iterated({ms: 40}, () => s.buildRun({plan: {title: 'T', style: '', shots: [shot('A'), shot('B')]}})).catch((e) => { if (!/git|commit/i.test(e.message)) throw e; });
  assert.deepEqual(built, ['A', 'B']);
  assert.equal(reviewed, 1);
});

test('a critique is the next iteration, however many Directors there were, and the last one is the last', async (t) => {
  const s = studio(t);
  s.sceneFootage = async () => { throw new Error('x'); };
  s.abort.abort(); // no render in this test: only the count matters
  await s.iterated({max: 2, ms: 10 * CRITIQUE_MS}, async () => {
    const run = (name) => s.criticTool(s.spawn('director', name)).handler({});
    await run('Director');
    assert.equal(s.iter.n, 2);
    const r = await run('Director');
    assert.match(r.content[0].text, /last iteration/);
  });
});

// The first run with real models: the plan needed 100 s, was cut at 90 s, written again from zero, and the Director
// never saw it.
test('a story plan that needs longer than the preparation goes on, and reaches the Director at work', async (t) => {
  const s = studio(t), tools = {};
  let plans = 0;
  const {withUser} = s;
  s.withUser = (a, list) => (tools[a.name] = withUser.call(s, a, list));
  const use = (who, name, args = {}) => tools[who].find((x) => x.name === name).handler(args, {});
  s.storyPlan = async () => {
    plans++;
    const a = s.spawn('director', 'Story Architect', {parent: 'o'});
    await wait(400);
    assert.equal(a.status, 'running', 'the end of the preparation does not stop it');
    s.update(a, {type: 'done'});
    return {plan: STORY, fixed: []};
  };
  s.directReelRun = async ({directions, parent}) => {
    assert.equal(directions.length, 0, 'the Director starts without waiting for it');
    const a = s.spawn('director', 'Director', {parent});
    s.withUser(a, [{name: 'look', handler: async () => ({content: [{type: 'text', text: 'ok'}]})}]);
    assert.doesNotMatch(JSON.stringify(await use('Director', 'look')), /finished the story plan/);
    await wait(500);
    assert.match(JSON.stringify(await use('Director', 'look')), /finished the story plan.*nobody checks/s);
    assert.doesNotMatch(JSON.stringify(await use('Director', 'look')), /finished the story plan/, 'told once');
    s.update(a, {type: 'done'});
    return {ok: true};
  };
  s.drive = async (a) => {
    const r = await use('Orchestrator', 'hand_to_director', {brief: 'a reel about checking the work'});
    assert.ok(!r.isError, r.content[0].text);
    s.update(a, {type: 'done'});
    return {type: 'done', text: 'done'};
  };
  await s.iterated({prep: 100, ms: 3000}, () => s.orchestrateRun({goal: 'a reel about checking the work'})).catch((e) => { if (!/git|commit/i.test(e.message)) throw e; });
  assert.equal(plans, 1, 'written once');
});

test('a story plan the clock stopped is not written again from zero', async (t) => {
  const s = studio(t);
  s.storyPlan = () => assert.fail('started over');
  await s.iterated({prep: 20, ms: 2000}, async () => {
    const tool = s.storyTool(s.spawn('orchestrator', 'Orchestrator'), () => {}, () => {}, () => [], wait(60).then(() => Promise.reject(new Error('stopped'))));
    const r = await tool.handler({brief: 'a reel about checking the work'}, {});
    assert.ok(r.isError);
    assert.match(r.content[0].text, /go on with the brief/);
  });
});

test('the leads know the rules', () => assert.match(PERSONAS.orchestrator, /at most 3 iterations/));

test('no critique starts that cannot finish', async (t) => {
  const s = studio(t);
  await s.iterated({max: 3, ms: CRITIQUE_MS / 3}, async () => {
    const r = await s.criticTool(s.spawn('director', 'Director')).handler({});
    assert.match(r.content[0].text, /No time is left for another critique/);
    assert.equal(s.iter.n, 1, 'the iteration goes on with the fixes');
  });
  // a busy Mac: the last critique took longer than usual, so the next one needs that much too
  await s.iterated({max: 3, ms: CRITIQUE_MS}, async () => {
    s.iter.critiqueMs = CRITIQUE_MS * 3;
    const r = await s.criticTool(s.spawn('director', 'Director')).handler({});
    assert.match(r.content[0].text, /No time is left for another critique/);
  });
});

test('a question nobody answers does not hold the video; the next one waits less, and silence is never a yes', async (t) => {
  const s = studio(t);
  await s.iterated({ms: 5000}, async () => {
    const a = s.spawn('director', 'Director');
    const answer = await s.ask(a, 'Install this?', ['Install', 'No'], {wait: 20});
    assert.match(answer, /No answer yet/);
    assert.doesNotMatch(answer.trim(), /^(install|yes|continue)/i);
    assert.equal(s.iter.away, true);
    assert.equal(s.iter.paused, 0, 'the clock runs again');
  });
});

test('steps that need nothing from each other are marked to run side by side; the ones that judge the cut are not', (t) => {
  const s = studio(t);
  const a = s.spawn('director', 'Director');
  const names = ['build_plan', 'edit_timeline', 'soundtrack', 'critique_render', 'watch_timeline', 'visual_direction'];
  const marked = s.withUser(a, names.map((name) => ({name, handler: async () => ({content: []})}))).filter((x) => x.annotations?.readOnlyHint).map((x) => x.name);
  assert.deepEqual(marked, ['build_plan', 'edit_timeline', 'soundtrack']);
});

test('two agents finishing at the same moment both get their commit', async (t) => {
  const s = studio(t);
  const git = (...args) => execFileSync('git', ['-C', s.dir, ...args], {encoding: 'utf8'});
  git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.com');
  await Promise.all([1, 2, 3, 4].map((n) => (fs.writeFileSync(path.join(s.dir, `f${n}.txt`), `${n}`), commit(s.dir, `step ${n}`))));
  assert.equal(git('status', '--short', 'f1.txt', 'f2.txt', 'f3.txt', 'f4.txt'), '');
});

test('five Builders looking at once: only a few renders run, the rest wait their turn, a stopped one leaves the line', async () => {
  let now = 0, most = 0;
  const stop = new AbortController();
  const job = (signal) => inTurn(async () => { most = Math.max(most, ++now); await wait(15); now--; }, signal);
  const all = Array.from({length: 10}, () => job());
  const dropped = job(stop.signal);
  stop.abort();
  await assert.rejects(dropped, /stopped/);
  await Promise.all(all);
  assert.equal(most, RENDERS_AT_ONCE);
  await job();
  assert.equal(now, 0);
});
