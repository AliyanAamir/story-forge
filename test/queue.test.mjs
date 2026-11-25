import test from 'node:test';
import assert from 'node:assert/strict';
import {JobQueue} from '../core/queue.mjs';

const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

test('a lane runs its jobs in order, one at a time by default', async () => {
  const q = new JobQueue();
  const log = [];
  const job = (n) => q.add({lane: 'export', run: async () => (log.push(`start ${n}`), await later(10), log.push(`end ${n}`), n)});
  const r = await Promise.all([job(1), job(2), job(3)]);
  assert.deepEqual(r, [1, 2, 3]);
  assert.deepEqual(log, ['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
});

test('lanes run side by side and respect their own limits', async () => {
  const q = new JobQueue({import: 2});
  let peak = 0;
  let now = 0;
  const run = async () => (now++, (peak = Math.max(peak, now)), await later(15), now--);
  await Promise.all([q.add({lane: 'import', run}), q.add({lane: 'import', run}), q.add({lane: 'import', run}), q.add({lane: 'export', run})]);
  assert.equal(peak, 3); // two imports + one export
});

test('cancelling a queued job rejects it and the rest carry on', async () => {
  const q = new JobQueue();
  const a = q.add({run: () => later(20, 'a')});
  const b = q.add({run: () => later(5, 'b')});
  const c = q.add({run: () => later(5, 'c')});
  const id = q.list()[1].id;
  assert.equal(q.cancel(id), true);
  await assert.rejects(b, /Cancelled/);
  assert.equal(await a, 'a');
  assert.equal(await c, 'c');
  assert.equal(q.list().find((j) => j.id === id).status, 'cancelled');
});

test('cancelling a running job calls its cancel and marks it cancelled', async () => {
  const q = new JobQueue();
  let stop;
  const p = q.add({run: () => new Promise((_, reject) => (stop = () => reject(new Error('stopped')))), cancel: () => stop()});
  await later(1);
  q.cancel(q.list()[0].id);
  await assert.rejects(p, /stopped/);
  assert.equal(q.list()[0].status, 'cancelled');
});

test('failures are recorded and do not block the lane', async () => {
  const q = new JobQueue();
  const bad = q.add({run: async () => { throw new Error('boom'); }});
  const good = q.add({run: async () => 'ok'});
  await assert.rejects(bad, /boom/);
  assert.equal(await good, 'ok');
  assert.equal(q.list()[0].status, 'error');
  q.clearFinished();
  assert.equal(q.list().length, 0);
});
