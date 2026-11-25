import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as C from '../core/canvas.mjs';

const g = () => ({
  title: 'Reel',
  nodes: [
    {id: 'b', type: 'brief', x: 0, y: 0, data: {text: 'A 20s reel', slot: true, label: 'Brief'}},
    {id: 'm', type: 'media', x: 0, y: 200, data: {srcs: ['media/a.mp4']}},
    {id: 'e', type: 'editor', x: 300, y: 100, data: {prompt: 'Cut it'}},
    {id: 't', type: 'tool', x: 600, y: 100, data: {tool: 'add_captions'}},
    {id: 'x', type: 'export', x: 900, y: 100, data: {}},
    {id: 'n', type: 'note', x: 0, y: 400, data: {text: 'hi'}},
  ],
  edges: [{from: 'b', to: 'e'}, {from: 'm', to: 'e'}, {from: 'e', to: 't'}, {from: 't', to: 'x'}],
});

test('validation rejects loops, bad wires and unknown steps', () => {
  assert.equal(C.validate(g()).edges.length, 4);
  assert.throws(() => C.validate({...g(), edges: [...g().edges, {from: 'x', to: 'e'}]}), /no output/);
  assert.throws(() => C.validate({...g(), edges: [...g().edges, {from: 't', to: 'e'}]}), /loop/);
  assert.throws(() => C.validate({...g(), edges: [{from: 'e', to: 'b'}]}), /takes no input/);
  assert.throws(() => C.validate({...g(), nodes: [...g().nodes, {id: 'z', type: 'rocket'}]}), /Unknown step/);
  assert.throws(() => C.validate({...g(), nodes: [...g().nodes, {id: 'z', type: 'tool', data: {tool: 'rm -rf'}}]}), /Unknown tool/);
});

test('steps run in wire order and each gets everything upstream produced', async () => {
  const seen = [];
  const states = {};
  const exec = {
    brief: async (n) => ({...C.emptyFlow(), texts: [{from: 'Brief', text: n.data.text}]}),
    media: async (n) => ({...C.emptyFlow(), assets: n.data.srcs}),
    editor: async (n, flow) => (seen.push(['editor', C.compose(n.data.prompt, flow), flow.assets]), {...flow, texts: [{from: 'Editor', text: 'cut done'}]}),
    tool: async (n, flow) => (seen.push(['tool', flow.texts.map((t) => t.text)]), flow),
    export: async () => (seen.push(['export']), C.emptyFlow()),
  };
  await C.run(C.validate(g()), {exec, report: (id, s) => (states[id] = s.status)});
  assert.deepEqual(seen.map((s) => s[0]), ['editor', 'tool', 'export']);
  assert.match(seen[0][1], /^Cut it\n\nContext from earlier steps:\n--- Brief:\nA 20s reel$/);
  assert.deepEqual(seen[0][2], ['media/a.mp4']);
  assert.deepEqual(seen[1][1], ['cut done']);
  assert.deepEqual(states, {b: 'done', m: 'done', e: 'done', t: 'done', x: 'done'});
});

test('a failed step skips what depends on it; run-from reuses earlier outputs', async () => {
  let fail = true;
  const exec = {brief: async () => C.emptyFlow(), media: async () => C.emptyFlow(), editor: async () => {
    if (fail) throw new Error('boom');
    return C.emptyFlow();
  }, tool: async (n, f) => f, export: async () => C.emptyFlow()};
  const states = {};
  const out = await C.run(C.validate(g()), {exec, report: (id, s) => (states[id] = s.status)});
  assert.deepEqual([states.e, states.t, states.x], ['error', 'skipped', 'skipped']);
  fail = false;
  const calls = [];
  const again = {...exec, brief: async () => (calls.push('brief'), C.emptyFlow())};
  await C.run(C.validate(g()), {exec: again, from: 'e', cache: out, report: (id, s) => (states[id] = s.status)});
  assert.deepEqual(calls, [], 'upstream is not run again');
  assert.deepEqual([states.b, states.e, states.t, states.x], ['cached', 'done', 'done', 'done']);
});

test('templates: slots are filled and drafts get a left-to-right layout', () => {
  assert.deepEqual(C.slots(g()), [{id: 'b', type: 'brief', label: 'Brief'}]);
  assert.equal(C.fill(g(), {b: 'New brief'}).nodes[0].data.text, 'New brief');
  const d = C.layout({title: 'T', nodes: [{id: '1', type: 'brief', label: 'Brief', text: 'x', slot: true}, {id: '2', type: 'director', label: 'Plan'}, {id: '3', type: 'build', label: 'Build'}], edges: [{from: '1', to: '2'}, {from: '2', to: '3'}, {from: '9', to: '3'}]});
  assert.deepEqual(d.nodes.map((n) => n.x), [80, 380, 680]);
  assert.equal(d.edges.length, 2, 'wires to missing steps are dropped');
  assert.equal(d.nodes[0].data.slot, true);
});

test('canvases and templates save and load from disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-cv-'));
  const saved = C.saveCanvas(dir, {...g(), id: '../evil'});
  assert.equal(saved.id, 'evil');
  assert.equal(C.listCanvases(dir)[0].steps, 5);
  assert.equal(C.readCanvas(dir, 'evil').title, 'Reel');
  C.saveTemplate(path.join(dir, 'tpl'), {...g(), id: 'mine'});
  assert.equal(C.listTemplates(path.join(dir, 'none.json'), path.join(dir, 'tpl'))[0].id, 'mine');
  fs.rmSync(dir, {recursive: true});
});

test('shipped templates are valid pipelines with fill-in slots and real moods', async () => {
  const {MOOD_NAMES} = await import('../core/sound.mjs');
  const list = JSON.parse(fs.readFileSync(new URL('../presets/pipelines.json', import.meta.url)));
  for (const t of list) {
    C.validate(t);
    assert.ok(C.slots(t).length, `${t.title} has slots`);
    for (const n of t.nodes) if (n.data?.options?.mood) assert.ok(MOOD_NAMES.includes(n.data.options.mood), `${t.title}: mood ${n.data.options.mood}`);
  }
});
