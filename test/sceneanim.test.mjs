import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {sceneAnimations, setAnimationTimes, sceneLayers, sceneVariables} from '../core/sceneanim.mjs';

const SRC = `<template>
  <style>#root { position: absolute; inset: 0; }</style>
  <div id="root" data-composition-id="Hook" data-width="1080" data-height="1920" data-composition-variables='[{"id":"accent","type":"color","default":"#E91F27"},{"id":"tag","type":"string","default":"NEW"}]'>
    <div id="hook-cam">
      <h1 id="hook-title" data-sf-text="title">Still not using AI?</h1>
      <p id="hook-sub">Here is <span id="hook-why">why</span></p>
      <svg id="hook-svg"><defs><filter id="hook-glow"></filter></defs><path id="hook-line" d="M0 0"/></svg>
    </div>
  </div>
  <script>
    (function () {
      const F = 1 / 30;
      const SUB = '#hook-sub';
      const tl = sf.timeline();
      sf.kinetic(tl, '#hook-title', {at: 0.15, by: 'word'});
      sf.reveal(tl, SUB, {at: 27 * F, dur: 0.5});
      sf.scribble(tl, '#hook-why');
      tl.fromTo('#hook-line', {drawSVG: '0%'}, {drawSVG: '100%', duration: 0.8}, 1.2);
      sf.done('Hook', tl);
    })();
  </script>
</template>
`;

test('finds every kit call and tween with its target and times, constants and arithmetic included', () => {
  const a = sceneAnimations(SRC);
  const row = (target) => a.find((x) => x.target === target);
  assert.deepEqual([row('#hook-title').kind, row('#hook-title').at, row('#hook-title').dur], ['kinetic', 0.15, 0.72]);
  assert.deepEqual([row('#hook-sub').at, row('#hook-sub').dur], [0.9, 0.5]);
  assert.deepEqual([row('#hook-why').at, row('#hook-why').dur], [0, 0.46]);
  assert.deepEqual([row('#hook-line').kind, row('#hook-line').at, row('#hook-line').dur], ['tween fromTo', 1.2, 0.8]);
});

test('re-timing rewrites only those numbers, adding a missing one where needed', () => {
  const a = sceneAnimations(SRC);
  const id = (t) => a.find((x) => x.target === t).id;
  const out = setAnimationTimes(SRC, [{id: id('#hook-title'), field: 'at', value: 0.4}, {id: id('#hook-sub'), field: 'at', value: 1.25}, {id: id('#hook-why'), field: 'at', value: 2}, {id: id('#hook-line'), field: 'dur', value: 1.5}]);
  assert.ok(out.includes("sf.kinetic(tl, '#hook-title', {at: 0.4, by: 'word'})"));
  assert.ok(out.includes('sf.reveal(tl, SUB, {at: 1.25, dur: 0.5})'));
  assert.ok(out.includes("sf.scribble(tl, '#hook-why', {at: 2})"));
  assert.ok(out.includes("{drawSVG: '100%', duration: 1.5}, 1.2)"));
  const again = sceneAnimations(out);
  assert.equal(again.find((x) => x.target === '#hook-why').at, 2);
});

test('layers are the named elements as a tree, without svg plumbing, with their animation counts', () => {
  const l = sceneLayers(SRC);
  assert.deepEqual(l.map((x) => [x.id, x.depth]), [['hook-cam', 0], ['hook-title', 1], ['hook-sub', 1], ['hook-why', 2], ['hook-svg', 1], ['hook-line', 2]]);
  assert.equal(l.find((x) => x.id === 'hook-title').animations, 1);
  assert.equal(l.find((x) => x.id === 'hook-title').text, 'Still not using AI?');
});

test('scene variables come from the root declaration', () => {
  assert.deepEqual(sceneVariables(SRC).map((v) => [v.id, v.type, v.default]), [['accent', 'color', '#E91F27'], ['tag', 'string', 'NEW']]);
  assert.deepEqual(sceneVariables('<template><div id="root"></div></template>'), []);
});

test('the making-of graph has a lane per agent, readable steps and who started whom', async () => {
  const {makingOf} = await import('../core/makingof.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-mo-'));
  fs.mkdirSync(path.join(dir, '.cache'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'scenes'));
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({title: 'T', fps: 30, width: 1080, height: 1920, tracks: [], clips: [{id: 'c', type: 'scene', scene: 'Hook', brief: 'A hook', start: 0, duration: 30}]}));
  const t = 1_000_000;
  fs.writeFileSync(path.join(dir, '.cache', 'agents.json'), JSON.stringify([
    {id: 'o', name: 'Orchestrator', role: 'orchestrator', model: 'm', color: '#f00', status: 'done', startedAt: t, log: [{type: 'tool', tool: 'mcp__studio__taste_lookup', at: t + 1, input: {query: 'founder intro'}}, {type: 'text', text: 'Planning', at: t + 2}, {type: 'done', at: t + 900}]},
    {id: 'b', name: 'Builder · Hook', role: 'builder', model: 'm', color: '#0f0', status: 'done', startedAt: t + 100, log: [{type: 'think', text: 'Red 3D type over his head', at: t + 101}, {type: 'tool', tool: 'Write', file: path.join(dir, 'scenes', 'Hook.html'), at: t + 200}, {type: 'done', at: t + 300}]},
  ]));
  const g = makingOf(dir);
  assert.deepEqual(g.agents.map((a) => a.name), ['Orchestrator', 'Builder · Hook']);
  assert.equal(g.agents[1].parent, 'o');
  assert.deepEqual(g.agents[0].steps[0], {kind: 'act', at: t + 1, tool: 'taste_lookup', label: 'Looked up the Taste Base', file: '', image: null, detail: 'founder intro', input: {query: 'founder intro'}});
  assert.equal(g.agents[1].steps[0].kind, 'think');
  assert.deepEqual([g.agents[1].steps[1].kind, g.agents[1].steps[1].file], ['make', 'scenes/Hook.html']);
  assert.equal(g.scenes[0].name, 'Hook');
});
