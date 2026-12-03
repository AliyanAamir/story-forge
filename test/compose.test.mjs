import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {composeProject, planTrack, projectFrames, themeCss} from '../core/compose.mjs';

const project = (clips, extra = {}) => ({fps: 30, width: 1080, height: 1920, tracks: [{id: 'v2', kind: 'video'}, {id: 'v1', kind: 'video'}, {id: 'a1', kind: 'audio'}], clips, ...extra});
const dir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-comp-'));
  fs.mkdirSync(path.join(d, 'scenes'));
  return d;
};

test('clips become timed HyperFrames clips with their trims, speed and sound', () => {
  const p = project([
    {id: 'v', type: 'video', track: 'v1', src: 'media/a.mp4', start: 30, duration: 60, trimBefore: 15, speed: 2, volume: 0.5, fadeIn: 6},
    {id: 'm', type: 'audio', track: 'a1', src: 'media/m.mp3', start: 0, duration: 90, volumeKeys: [[0, 1], [60, 0.2]]},
    {id: 'i', type: 'image', track: 'v2', src: 'media/b.png', start: 0, duration: 30},
  ]);
  const {html, frames} = composeProject(dir(), p);
  assert.equal(frames, 90);
  assert.ok(html.includes('data-duration="3"'), 'root length in seconds');
  const video = html.match(/<video[^>]*id="m-v-main"[^>]*>/)[0];
  for (const a of ['src="public/media/a.mp4"', 'data-start="1"', 'data-duration="2"', 'data-media-start="0.5"', 'data-playback-rate="2"', 'data-has-audio="true"', 'data-volume="0.5"', 'data-fade-in="0.2"']) assert.ok(video.includes(a), a);
  const audio = html.match(/<audio[^>]*>/)[0];
  assert.ok(audio.includes('data-automation=') && audio.includes('&quot;volume&quot;'));
  assert.ok(html.includes('<img id="m-i-main" class="clip" src="public/media/b.png" data-start="0" data-duration="1"'));
});

test('tracks paint top layer last, hidden tracks vanish and muted tracks are silent', () => {
  const p = project([
    {id: 'top', type: 'image', track: 'v2', src: 'media/t.png', start: 0, duration: 30},
    {id: 'low', type: 'video', track: 'v1', src: 'media/l.mp4', start: 0, duration: 30},
    {id: 'm', type: 'audio', track: 'a1', src: 'media/m.mp3', start: 0, duration: 30},
  ]);
  const html = composeProject(dir(), p).html;
  assert.ok(html.indexOf('data-track="v1"') < html.indexOf('data-track="v2"'));
  const hid = composeProject(dir(), {...p, tracks: p.tracks.map((t) => (t.id === 'v2' ? {...t, hidden: true} : t.id === 'v1' ? {...t, muted: true} : t))}).html;
  assert.ok(!hid.includes('m-top-main'));
  assert.ok(/<video[^>]*id="m-low-main"[^>]*muted/.test(hid));
});

test('a transition gives the outgoing clip a post-roll and the incoming one a pre-roll', () => {
  const a = {id: 'a', type: 'video', track: 'v1', src: 'media/a.mp4', start: 0, duration: 60, sourceDuration: 300};
  const b = {id: 'b', type: 'video', track: 'v1', src: 'media/b.mp4', start: 60, duration: 60, trimBefore: 30, transitionIn: {type: 'whip', frames: 10}};
  const plan = planTrack({kind: 'video'}, [a, b]);
  assert.deepEqual(plan.map((x) => [x.c.id, x.pre, x.post]), [['a', 0, 5], ['b', 5, 0]]);
  const {boxes} = composeProject(dir(), project([a, b]));
  assert.deepEqual(boxes.map((x) => [x.id, x.from, x.frames]), [['b-a-post', 60, 5], ['b-a-main', 0, 60], ['b-b-pre', 55, 5], ['b-b-main', 60, 60]]);
});

test('scenes mount by name once; a missing scene is a placeholder only in the preview', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'scenes', 'Hook.html'), '<template></template>');
  const p = project([{id: 's', type: 'scene', track: 'v2', scene: 'Hook', start: 0, duration: 60}, {id: 'x', type: 'scene', track: 'v2', scene: 'Later', start: 60, duration: 30}]);
  const render = composeProject(d, p).html;
  assert.ok(render.includes('id="Hook" data-composition-id="Hook" data-composition-src="scenes/Hook.html" data-start="0" data-duration="2"'));
  assert.ok(!render.includes('data-composition-id="Later"') && !render.includes('Building Later'));
  assert.ok(composeProject(d, p, {placeholders: true}).html.includes('Building Later'));
});

test('the root paints black on a child, never on #root (alpha formats clear the root)', () => {
  const {html} = composeProject(dir(), project([]));
  assert.ok(html.includes('<div id="sf-bg" style="position:absolute;inset:0;background:#000'));
  assert.ok(!/#root\{[^}]*background/.test(html));
  assert.equal(projectFrames(project([])), 1);
});

test('clip values that change often do not change the structure hash; timing does', () => {
  const c = {id: 'v', type: 'text', track: 'v1', text: 'Hi', start: 0, duration: 30};
  const a = composeProject(dir(), project([c])).structureHash;
  assert.equal(composeProject(dir(), project([{...c, x: 40, text: 'Hello', fontSize: 90}])).structureHash, a);
  assert.notEqual(composeProject(dir(), project([{...c, start: 10}])).structureHash, a);
});

test('theme becomes CSS variables with safe font names', () => {
  const css = themeCss({accent: '#E91F27', font: "Bebas Neue", body: 'DM "Sans'});
  assert.ok(css.includes('--sf-accent:#E91F27') && css.includes("--sf-display:'Bebas Neue'") && css.includes("--sf-sans:'DM Sans'"));
});
