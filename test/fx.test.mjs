import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../core/timeline.mjs';
import {PERSONAS, MODELS} from '../core/agent.mjs';
import {skillsFor} from '../core/skills.mjs';

const base = () => {
  let p = T.emptyProject({fps: 30, width: 1080, height: 1920});
  p = {...p, media: [{src: 'media/a.mp4', type: 'video', duration: 10}, {src: 'media/hero.png', type: 'image', duration: 0}]};
  const r = T.addClip(p, {type: 'video', src: 'media/a.mp4', start: 0, duration: 90, track: 'v1', sourceDuration: 300});
  return {p: r.project, id: r.clip.id};
};

test('impact fx is accepted on footage and validated', () => {
  const {p, id} = base();
  const n = T.updateClip(p, id, {fx: [{type: 'impact', at: 30, frames: 3, style: 'invert'}]});
  assert.equal(n.clips.find((c) => c.id === id).fx[0].type, 'impact');
  assert.throws(() => T.updateClip(p, id, {fx: [{type: 'impact', at: 30, frames: 20}]}), /1-8/);
  assert.throws(() => T.updateClip(p, id, {fx: [{type: 'boom', at: 0, frames: 2}]}), /fx type/);
  assert.throws(() => T.updateClip(p, id, {fx: [{type: 'impact', at: 0, frames: 2, color: 'red'}]}), /#rrggbb/);
});

test('aura and blank need a subject cut-out', () => {
  const {p, id} = base();
  assert.throws(() => T.updateClip(p, id, {fx: [{type: 'aura', at: 0, frames: 20}]}), /cut-out/);
  const n = T.updateClip(p, id, {alpha: true, fx: [{type: 'aura', at: 0, frames: 20, strength: 0.8}, {type: 'blank', at: 40, frames: 4}]});
  assert.equal(n.clips.find((c) => c.id === id).fx.length, 2);
});

test('fx keep their place in the picture when the clip is split or trimmed', () => {
  const {p, id} = base();
  const n = T.updateClip(p, id, {fx: [{type: 'impact', at: 10, frames: 3}, {type: 'impact', at: 60, frames: 3}]});
  const s = T.splitClip(n, id, 45);
  const [l, r] = s.ids.map((x) => s.project.clips.find((c) => c.id === x));
  assert.deepEqual(l.fx.map((f) => f.at), [10]);
  assert.deepEqual(r.fx.map((f) => f.at), [15]);
  const t = T.trimClip(n, id, {start: 20});
  assert.deepEqual(t.clips.find((c) => c.id === id).fx.map((f) => f.at), [40]);
});

test('new transitions, text fx and describe()', () => {
  for (const t of ['slide', 'slide-up', 'panel']) assert.ok(T.TRANSITIONS.includes(t));
  const {p, id} = base();
  const r = T.addClip(p, {type: 'text', text: 'WOW', start: 0, duration: 30, textFx: '3d-gold'});
  assert.throws(() => T.addClip(p, {type: 'text', text: 'x', start: 0, duration: 30, textFx: '3d-neon'}), /textFx/);
  const d = JSON.parse(T.describe(T.updateClip(r.project, id, {fx: [{type: 'impact', at: 5, frames: 2}]})));
  assert.ok(d.clips.some((c) => c.textFx === '3d-gold'));
  assert.ok(d.clips.some((c) => c.fx?.[0]?.type === 'impact'));
});

test('character lock is validated against the media bin', () => {
  const {p} = base();
  const n = T.setCharacters(p, [{name: 'Hero', description: 'red hoodie', refs: ['media/hero.png']}]);
  assert.equal(n.characters[0].name, 'Hero');
  assert.ok(JSON.parse(T.describe(n)).characters);
  assert.throws(() => T.setCharacters(p, [{name: 'Hero', refs: ['media/missing.png']}]), /No media/);
  assert.throws(() => T.setCharacters(p, [{name: 'A', refs: ['media/hero.png']}, {name: 'a', refs: ['media/hero.png']}]), /Two characters/);
});

test('the Visual Director exists, runs on Opus and gets routed skills', () => {
  assert.ok(PERSONAS.visual.includes('impact_frames'));
  assert.equal(MODELS.visual, 'claude-opus-5-6');
  assert.ok(skillsFor('visual').includes('motion-design'));
});

test('punch, streak and glow validate; streak and glow need a position', () => {
  let p = T.emptyProject({fps: 30, width: 1080, height: 1920});
  ({project: p} = T.addClip(p, {type: 'video', src: 'media/a.mp4', start: 0, duration: 60}));
  const id = p.clips[0].id;
  const ok = T.updateClip(p, id, {fx: [{type: 'impact', style: 'punch', at: 0, frames: 12, amount: 0.06}, {type: 'streak', at: 2, frames: 10, y: 1600}, {type: 'glow', at: 5, frames: 30, x: 540, y: 960, radius: 300}]});
  assert.equal((ok.project ?? ok).clips[0].fx.length, 3);
  assert.throws(() => T.updateClip(p, id, {fx: [{type: 'streak', at: 0, frames: 10}]}), /position/);
  assert.throws(() => T.updateClip(p, id, {fx: [{type: 'impact', style: 'mono', at: 0, frames: 12}]}), /1-8/);
  assert.throws(() => T.updateClip(p, id, {fx: [{type: 'impact', style: 'punch', at: 0, frames: 8, amount: 0.5}]}), /amount/);
});

test('the Visual Director can place flat text and text behind the subject', async () => {
  const {Studio} = await import('../core/studio.mjs');
  const names = Studio.prototype.visualTools.call({project: T.emptyProject({fps: 30, width: 1080, height: 1920}), behindTool: Studio.prototype.behindTool}, {name: 'Visual Director'}).map((t) => t.name);
  for (const n of ['title_text', 'text_behind_subject', 'title_3d']) assert.ok(names.includes(n), n);
  for (const n of ['title_text', 'text_behind_subject']) assert.ok(PERSONAS.visual.includes(n), n);
});

test('behind text takes a weight, a horizontal offset and a pop', () => {
  let p = T.emptyProject({fps: 30, width: 1080, height: 1920});
  ({project: p} = T.addClip(p, {type: 'video', src: 'media/a.mp4', start: 0, duration: 120}));
  const r = T.behindSubject(p, p.clips[0].id, {src: 'media/a-subject.webm', sourceDuration: 120}, {text: 'AI?', start: 105, duration: 15, font: 'Archivo', fontWeight: 800, x: 250, y: 300, fadeIn: 4, transition: 'zoom'});
  assert.deepEqual([r.text.font, r.text.fontWeight, r.text.x, r.text.y, r.text.fadeIn, r.text.transition, r.text.start], ['Archivo', 800, 250, 300, 4, 'zoom', 105]);
});
