// A showy effect is a one-off (slop rule S-35).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lintTimeline} from '../core/slop.mjs';

const base = (clips) => ({fps: 30, width: 1080, height: 1920, tracks: [{id: 's', kind: 'video'}, {id: 'v1', kind: 'video'}], clips});
const shot = (i, extra = {}) => ({id: `c${i}`, type: 'video', track: 'v1', src: 'a.mp4', start: i * 60, duration: 60, ...extra});

test('the same transition, impact style or scene twice is flagged; a varied cut is not', () => {
  const twice = lintTimeline(base([shot(0), shot(1, {transitionIn: {type: 'glide', frames: 12}}), shot(2, {transitionIn: {type: 'glide', frames: 12}}),
    shot(3, {fx: [{type: 'impact', at: 5, frames: 3, style: 'tint'}, {type: 'impact', at: 30, frames: 3, style: 'tint'}]}),
    {id: 'g1', type: 'scene', track: 's', scene: 'Ring', start: 0, duration: 30}, {id: 'g2', type: 'scene', track: 's', scene: 'Ring', start: 90, duration: 30}])).filter((x) => x.rule === 'S-35').map((x) => x.detail);
  assert.equal(twice.length, 3);
  assert.ok(twice.some((d) => d.includes('glide')) && twice.some((d) => d.includes('tint')) && twice.some((d) => d.includes('Ring')));
  const varied = lintTimeline(base([shot(0), shot(1, {transitionIn: {type: 'glide', frames: 12}}), shot(2, {transitionIn: {type: 'melt', frames: 12}}),
    shot(3, {fx: [{type: 'impact', at: 5, frames: 3, style: 'tint'}, {type: 'impact', at: 30, frames: 8, style: 'punch'}, {type: 'impact', at: 45, frames: 8, style: 'punch'}]})]));
  assert.equal(varied.filter((x) => x.rule === 'S-35').length, 0);
});

test('an effect on a clip and on its cut-out twin counts once', () => {
  const fx = [{type: 'impact', at: 5, frames: 3, style: 'mono'}];
  const r = lintTimeline(base([shot(0, {fx}), {...shot(0, {fx}), id: 'm', track: 's', alpha: true, matteOf: 'c0'}]));
  assert.equal(r.filter((x) => x.rule === 'S-35').length, 0);
});
