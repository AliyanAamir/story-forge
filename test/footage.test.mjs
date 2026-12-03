// Footage layers inside scenes (core/footage.mjs): which footage a layer gets, how it is timed, and the checks.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {footageKinds, checkFootage, footageSpans, footageCut, subjectClip, missingSubjects, fillFootage, writeFilledScene, matteName} from '../core/footage.mjs';
import {composeProject} from '../core/compose.mjs';
import {checkScene} from '../core/project.mjs';

const scene = (body) => `<template><div id="root" data-composition-id="S" data-width="1080" data-height="1920">${body}</div><script>(function () { const tl = sf.timeline(); sf.done('S', tl); })();</script></template>`;
const project = (extra = []) => ({fps: 30, width: 1080, height: 1920, tracks: [{id: 'g', kind: 'video'}, {id: 'top', kind: 'video'}, {id: 'v1', kind: 'video'}], clips: [
  {id: 'a', type: 'video', track: 'v1', src: 'media/a.mp4', start: 0, duration: 100, trimBefore: 30, sourceDuration: 400},
  {id: 'b', type: 'video', track: 'v1', src: 'media/b.mp4', start: 100, duration: 100, trimBefore: 60, speed: 2, sourceDuration: 600},
  {id: 's', type: 'scene', track: 'g', scene: 'S', start: 80, duration: 40},
  ...extra,
]});
const tmp = (src) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-footage-'));
  fs.mkdirSync(path.join(dir, 'scenes'));
  fs.mkdirSync(path.join(dir, 'public', 'media'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'scenes', 'S.html'), src);
  return dir;
};

test('a scene names the layers it wants, and bad placeholders are reported with a fix', () => {
  assert.deepEqual(footageKinds(scene('<div id="s-a" data-sf-footage="under"></div><div id="s-b" data-sf-footage="subject"></div>')), ['under', 'subject']);
  assert.deepEqual(footageKinds(scene('<h1>Hi</h1>')), []);
  assert.deepEqual(checkFootage(scene('<div id="s-a" data-sf-footage="under"></div>')), []);
  assert.match(checkFootage(scene('<div id="s-a" data-sf-footage="behind"></div>'))[0], /not a footage layer/);
  assert.match(checkFootage(scene('<div id="s-a" data-sf-footage="under"><p>x</p></div>'))[0], /must be empty/);
  assert.match(checkFootage(scene('<div data-sf-footage="under"></div>'))[0], /needs an id/);
  assert.match(checkFootage(scene('<video id="s-v" data-sf-footage="under"></video>'))[0], /empty <div>/);
});

test('the footage under a scene is the top picture below it, split at cuts', () => {
  const p = project();
  const s = p.clips.find((c) => c.id === 's');
  assert.deepEqual(footageSpans(p, s).map((x) => [x.clip.id, x.from, x.to]), [['a', 80, 100], ['b', 100, 120]]);
  assert.deepEqual(footageCut(p, s) && [footageCut(p, s).frame, footageCut(p, s).out.id, footageCut(p, s).in.id], [100, 'a', 'b']);
  // a picture on a track between the scene and the main footage wins where it plays; cut-outs and hidden tracks never count
  const q = project([{id: 'o', type: 'image', track: 'top', src: 'media/o.png', start: 90, duration: 20}, {id: 'm', type: 'video', track: 'top', src: 'media/m.webm', start: 0, duration: 80, alpha: true, matteOf: 'a'}]);
  assert.deepEqual(footageSpans(q, s).map((x) => [x.clip.id, x.from, x.to]), [['a', 80, 90], ['o', 90, 110], ['b', 110, 120]]);
  // above the scene: not under it
  const r = {...p, tracks: [{id: 'v1', kind: 'video'}, {id: 'g', kind: 'video'}]};
  assert.deepEqual(footageSpans(r, s), []);
});

test('an under layer plays each shot from the source frame the timeline shows', () => {
  const dir = tmp(scene('<div id="s-room" data-sf-footage="under"></div>'));
  const p = project();
  const {html, missing} = fillFootage(dir, p, p.clips[2], fs.readFileSync(path.join(dir, 'scenes', 'S.html'), 'utf8'));
  assert.deepEqual(missing, []);
  const vids = [...html.matchAll(/<video[^>]*>/g)].map((m) => m[0]);
  assert.equal(vids.length, 2);
  // a: scene frame 0 = timeline 80 = source 30 + 80 = frame 110
  assert.match(vids[0], /src="public\/media\/a\.mp4" data-start="0" data-duration="0\.666667" data-media-start="3\.666667" muted playsinline/);
  // b: from the cut (scene frame 20), source 60 at double speed
  assert.match(vids[1], /src="public\/media\/b\.mp4" data-start="0\.666667" data-duration="0\.666667" data-media-start="2" data-playback-rate="2" muted/);
  assert.ok(html.includes('<div id="s-room" data-sf-footage="under"><video'), 'the placeholder keeps its tag and attributes');
});

test('a subject layer uses the cut-out of exactly the range under the scene, and says when it is missing', () => {
  const dir = tmp(scene('<div id="s-me" data-sf-footage="subject"></div>'));
  const p = {...project(), clips: project().clips.map((c) => (c.id === 's' ? {...c, start: 10, duration: 30} : c))};
  const s = p.clips.find((c) => c.id === 's');
  const src = fs.readFileSync(path.join(dir, 'scenes', 'S.html'), 'utf8');
  const need = missingSubjects(dir, p, s, src);
  assert.deepEqual(need.map((n) => n.clip), [{type: 'video', src: 'media/a.mp4', trimBefore: 40, duration: 30, speed: 1}]);
  assert.match(fillFootage(dir, p, s, src).missing[0], /no cut-out yet/);
  const name = matteName(subjectClip(footageSpans(p, s)[0]), 30).name;
  fs.writeFileSync(path.join(dir, 'public', 'media', name), '');
  assert.deepEqual(missingSubjects(dir, p, s, src), []);
  const r = fillFootage(dir, p, s, src);
  assert.deepEqual(r.missing, []);
  assert.ok(r.html.includes(`src="public/media/${name}" data-start="0" data-duration="1" data-media-start="0" muted`));
  // moving the scene together with its footage keeps the same cut-out; moving it along the footage needs a new one
  const moved = {...p, clips: p.clips.map((c) => (c.id === 'a' || c.id === 's' ? {...c, start: c.start + 300} : c.id === 'b' ? {...c, start: 500} : c))};
  assert.deepEqual(missingSubjects(dir, moved, moved.clips.find((c) => c.id === 's'), src), []);
  assert.equal(missingSubjects(dir, p, {...s, start: 20}, src).length, 1);
});

test('out and in hold both shots through a scene placed across a cut', () => {
  const dir = tmp(scene('<div id="s-a" data-sf-footage="out"></div><div id="s-b" data-sf-footage="in"></div>'));
  const p = project();
  const stills = [];
  const extract = (file, seconds, out) => (stills.push([path.basename(file), +seconds.toFixed(3)]), fs.writeFileSync(out, ''));
  const {html, missing} = fillFootage(dir, p, p.clips[2], fs.readFileSync(path.join(dir, 'scenes', 'S.html'), 'utf8'), {extract});
  assert.deepEqual(missing, []);
  // out: shot a from scene frame 0 (source 110), running on past its cut for the whole scene
  assert.match(html, /<div id="s-a" data-sf-footage="out"><video[^>]*src="public\/media\/a\.mp4" data-start="0" data-duration="1\.333333" data-media-start="3\.666667"/);
  // in: shot b already running: 20 frames before its cut at double speed = source 60 - 40 = 20
  assert.match(html, /<div id="s-b" data-sf-footage="in"><video[^>]*src="public\/media\/b\.mp4" data-start="0" data-duration="1\.333333" data-media-start="0\.666667" data-playback-rate="2"/);
  assert.deepEqual(stills, []);
  // a shot with nothing before its first frame shows a still of that frame until it can play
  const q = {...p, clips: p.clips.map((c) => (c.id === 'b' ? {...c, trimBefore: 20} : c))};
  const r = fillFootage(dir, q, q.clips[2], fs.readFileSync(path.join(dir, 'scenes', 'S.html'), 'utf8'), {extract});
  assert.match(r.html, /<div id="s-b" data-sf-footage="in"><img[^>]*data-start="0" data-duration="0\.333333"[^>]*><video[^>]*data-start="0\.333333" data-duration="1" data-media-start="0"/);
  assert.deepEqual(stills, [['b.mp4', 0]]);
  // no cut under the scene: reported, and the layer still shows the one shot
  const one = fillFootage(dir, p, {...p.clips[2], start: 10, duration: 30}, fs.readFileSync(path.join(dir, 'scenes', 'S.html'), 'utf8'), {extract});
  assert.equal(one.missing.length, 2);
  assert.match(one.missing[0], /does not sit on a cut/);
});

test('the composition mounts a filled copy only for scenes with footage layers, renamed when the timing changes', () => {
  const dir = tmp(scene('<div id="s-room" data-sf-footage="under"></div>'));
  const p = project();
  const a = composeProject(dir, p);
  const src = a.html.match(/data-composition-src="([^"]+)"/)[1];
  assert.match(src, /^kit\/filled\/S-[0-9a-f]{10}\.html$/);
  assert.ok(fs.readFileSync(path.join(dir, src), 'utf8').includes('media/a.mp4'));
  assert.ok(fs.readFileSync(path.join(dir, 'scenes', 'S.html'), 'utf8').includes('data-sf-footage="under"></div>'), 'the scene file itself is untouched');
  assert.equal(composeProject(dir, p).html, a.html, 'same timeline, same composition');
  const moved = {...p, clips: p.clips.map((c) => (c.id === 's' ? {...c, start: 20} : c))};
  const b = composeProject(dir, moved);
  assert.notEqual(b.html.match(/data-composition-src="([^"]+)"/)[1], src);
  assert.notEqual(b.structureHash, a.structureHash, 'the preview reloads');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'kit', 'filled')).length, 1, 'old copies are removed');
  fs.writeFileSync(path.join(dir, 'scenes', 'S.html'), scene('<h1 id="s-t">Hi</h1>'));
  assert.equal(writeFilledScene(dir, p, p.clips[2]), null);
  assert.match(composeProject(dir, p).html, /data-composition-src="scenes\/S\.html"/);
});

test('every shipped block passes the scene check', async () => {
  const blocks = path.resolve(import.meta.dirname, '..', 'skills-plugin', 'skills', 'storyforge-scenes', 'blocks');
  for (const name of fs.readdirSync(blocks).filter((n) => n.endsWith('.html')).map((n) => n.replace('.html', ''))) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-footage-'));
    fs.mkdirSync(path.join(dir, 'scenes'));
    fs.copyFileSync(path.join(blocks, `${name}.html`), path.join(dir, 'scenes', `${name}.html`));
    assert.deepEqual(await checkScene(dir, name), [], name);
  }
});
