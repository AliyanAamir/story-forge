import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as T from '../core/timeline.mjs';
import {compose, sfx, SFX_NAMES} from '../core/sound.mjs';
import {duckKeys, smoothCuts} from '../core/mix.mjs';
import {FONTS} from '../core/fonts.mjs';
import {ICON_NAMES} from '../core/agent.mjs';

const proj = (clips) => ({fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video'}, {id: 'a1', kind: 'audio'}], clips, media: []});

test('transitions, camera moves and captions are validated on the clip', () => {
  let p = T.emptyProject();
  p = T.addClip(p, {type: 'video', src: 'a.mp4', track: 'v1', start: 0, duration: 30}).project;
  const {project, clip} = T.addClip(p, {type: 'video', src: 'b.mp4', track: 'v1', start: 30, duration: 30, transitionIn: {type: 'whip', frames: 10}, motion: 'push-in'});
  assert.equal(T.transitionPartner(project, clip).src, 'a.mp4');
  assert.throws(() => T.updateClip(project, clip.id, {transitionIn: {type: 'star-wipe', frames: 10}}), /transitionIn.type/);
  assert.throws(() => T.updateClip(project, clip.id, {motion: 'spin'}), /motion/);
  assert.throws(() => T.addClip(project, {type: 'captions', track: 'v2', start: 0, duration: 30, words: [{text: 'hi'}]}), /captions need words/);
  assert.equal(T.setLook(project, {grade: 'warm', grain: 3}).look.grain, 1);
  assert.throws(() => T.setTheme(project, {accent: 'red'}), /#rrggbb/);
});

test('smoothCuts puts transitions on take changes and punch-ins on jump cuts', () => {
  const p = proj([
    {id: 'a', track: 'v1', type: 'video', src: 'x.mp4', start: 0, duration: 90, trimBefore: 0},
    {id: 'b', track: 'v1', type: 'video', src: 'x.mp4', start: 90, duration: 40, trimBefore: 100},
    {id: 'c', track: 'v1', type: 'video', src: 'y.mp4', start: 130, duration: 40, trimBefore: 0},
  ]);
  const {project, cuts} = smoothCuts(p, {style: 'energetic'});
  const by = Object.fromEntries(project.clips.map((c) => [c.id, c]));
  assert.equal(by.b.motion, 'punch');
  assert.equal(by.c.transitionIn.type, 'whip');
  assert.equal(by.a.motion, 'push-in');
  assert.deepEqual(cuts.map((c) => c.type), ['punch', 'whip']);
});

test('music ducks under speech and comes back in long gaps', () => {
  const p = proj([]);
  const keys = duckKeys(p, {start: 0, duration: 600}, [[30, 120], [400, 450]], 0.3);
  const at = (f) => keys.filter((k) => k[0] <= f).pop()[1];
  assert.equal(at(60), 0.3);
  assert.equal(at(300), 1);
  assert.equal(at(420), 0.3);
  assert.ok(keys.every((k, i) => i === 0 || k[0] > keys[i - 1][0]), 'keys move forward in time');
});

test('the composer and sound effects make clean, exact-length audio', () => {
  const r = compose({mood: 'driving', seconds: 6, drops: [2]});
  assert.equal(r.L.length, 6 * 44100);
  let peak = 0;
  for (const v of r.L) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak > 0.2 && peak <= 1, `peak ${peak}`);
  assert.ok(r.beats.length >= 12 && r.drops.length === 1);
  for (const k of SFX_NAMES) assert.ok(!sfx(k).L.some(Number.isNaN), k);
});

test('fonts and icons the agents are told about exist in the kit', () => {
  const fonts = fs.readFileSync(new URL('../template/src/kit/fonts.ts', import.meta.url), 'utf8');
  for (const f of FONTS) assert.ok(fonts.includes(`'${f}':`), f);
  const icons = fs.readFileSync(new URL('../template/src/kit/icons.ts', import.meta.url), 'utf8');
  for (const i of ICON_NAMES) assert.ok(new RegExp(`(^|\\s)'?${i}'?: \\[`, 'm').test(icons), i);
});

test('split audio: the video is muted and an audio clip with the same timing appears', async () => {
  const T = await import('../core/timeline.mjs');
  let p = T.emptyProject({fps: 30});
  const v = T.addClip(p, {type: 'video', src: 'media/a.mp4', start: 30, duration: 90, trimBefore: 15, sourceDuration: 300, volume: 0.8});
  const r = T.detachAudio(v.project, v.clip.id);
  const video = r.project.clips.find((c) => c.id === v.clip.id);
  assert.equal(video.volume, 0);
  assert.equal(r.clip.type, 'audio');
  assert.deepEqual([r.clip.start, r.clip.duration, r.clip.trimBefore, r.clip.volume, r.clip.src], [30, 90, 15, 0.8, 'media/a.mp4']);
  assert.equal(r.project.tracks.find((t) => t.id === r.clip.track).kind, 'audio');
  assert.throws(() => T.detachAudio(r.project, v.clip.id), /already muted/);
});

test('agents can save presets and notes files safely', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const {noteName, writeNote} = await import('../core/saves.mjs');
  assert.equal(noteName('../../etc/passwd'), 'passwd.md');
  assert.equal(noteName('Intro format'), 'Intro format.md');
  assert.equal(noteName('cues.srt'), 'cues.srt');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-notes-'));
  const a = writeNote(root, 'spec', '# Spec');
  const b = writeNote(root, 'spec', '# Spec 2');
  assert.equal(path.basename(a), 'spec.md');
  assert.equal(path.basename(b), 'spec-2.md');
  assert.equal(path.dirname(a), path.join(root, 'notes'));
  writeNote(root, 'spec', '# Replaced', {overwrite: true});
  assert.equal(fs.readFileSync(a, 'utf8'), '# Replaced');
  assert.throws(() => writeNote(root, 'x', '   '), /empty/);
});
