// Real renders with the HyperFrames producer. Skipped where the headless Chrome is not installed
// (run `node scripts/fetch-chrome.mjs` and `node scripts/fetch-ffprobe.mjs` once).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chromePath, ffmpegPath, ffprobePath} from '../core/engine-env.mjs';

const ready = !!chromePath() && fs.existsSync(ffprobePath());
const skip = ready ? false : 'no vendor/chrome (scripts/fetch-chrome.mjs)';

const SCENE = `<template>
  <style>#root { position: absolute; inset: 0; } #t-title { position: absolute; left: 80px; top: 120px; font-size: 120px; color: var(--sf-accent); }</style>
  <div id="root" data-composition-id="T" data-width="640" data-height="360"><h1 id="t-title" class="sf-display" data-sf-text="title">Frames</h1></div>
  <script>(function () { const tl = sf.timeline(); sf.kinetic(tl, '#t-title', {at: 0.1, by: 'char', preset: 'rise'}); sf.done('T', tl); })();</script>
</template>
`;

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-render-'));
  fs.mkdirSync(path.join(dir, 'scenes'));
  fs.mkdirSync(path.join(dir, 'public', 'media'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'scenes', 'T.html'), SCENE);
  execFileSync(ffmpegPath(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=1', '-f', 'lavfi', '-i', 'sine=f=440:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(dir, 'public', 'media', 'clip.mp4')]);
  const project = {title: 't', fps: 30, width: 640, height: 360, theme: {accent: '#FFD400'}, tracks: [{id: 'v2', kind: 'video'}, {id: 'v1', kind: 'video'}, {id: 'c', kind: 'video'}],
    clips: [
      {id: 'v', type: 'video', track: 'v1', src: 'media/clip.mp4', start: 0, duration: 30, motion: 'push-in'},
      {id: 's', type: 'scene', track: 'v2', scene: 'T', start: 0, duration: 30},
      {id: 'cap', type: 'captions', track: 'c', start: 0, duration: 30, words: [{text: 'hello', start: 2, end: 12}, {text: 'there', start: 12, end: 25}]},
    ]};
  return {dir, project};
}

test('a 1 s mp4 renders with picture and sound', {skip, timeout: 240000}, async () => {
  const {renderProject} = await import('../core/render.mjs');
  const {dir, project} = fixture();
  const out = await renderProject(dir, project, {format: 'mp4', quality: 'small'});
  const info = JSON.parse(execFileSync(ffprobePath(), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', out], {encoding: 'utf8'}));
  assert.ok(info.streams.some((s) => s.codec_name === 'h264' && s.width === 640));
  assert.ok(info.streams.some((s) => s.codec_type === 'audio'));
  assert.ok(Math.abs(Number(info.format.duration) - 1) < 0.15);
});

test('the cut for the Critic has the same picture and length, with every sound where it belongs', {skip, timeout: 240000}, async () => {
  const {renderProject} = await import('../core/render.mjs');
  const {dir, project} = fixture();
  // the footage is muted and a tone starts at half a second: nothing before it, the tone after it
  execFileSync(ffmpegPath(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=880:d=1', path.join(dir, 'public', 'media', 'tone.wav')]);
  project.clips[0].muted = true;
  project.tracks.push({id: 'a1', kind: 'audio'});
  project.clips.push({id: 'tone', type: 'audio', track: 'a1', src: 'media/tone.wav', start: 15, duration: 15});
  const out = await renderProject(dir, project, {quality: 'small', preview: true});
  const info = JSON.parse(execFileSync(ffprobePath(), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', out], {encoding: 'utf8'}));
  assert.ok(info.streams.some((s) => s.codec_name === 'h264' && s.width === 640 && s.r_frame_rate === '15/1'));
  assert.equal(info.streams.filter((s) => s.codec_type === 'audio').length, 1);
  assert.ok(Math.abs(Number(info.format.duration) - 1) < 0.15);
  const pcm = (from, to) => {
    const b = execFileSync(ffmpegPath(), ['-loglevel', 'error', '-ss', String(from), '-to', String(to), '-i', out, '-vn', '-ac', '1', '-f', 's16le', 'pipe:1']);
    let peak = 0;
    for (let i = 0; i + 1 < b.length; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i)));
    return peak;
  };
  assert.ok(pcm(0, 0.4) < 100, 'silent before the tone');
  assert.ok(pcm(0.6, 0.9) > 500, 'the tone is there');
  assert.ok(!fs.existsSync(path.join(dir, 'critic.html')), 'nothing left in the project');
});

test('the same frame renders to identical pixels every time', {skip, timeout: 240000}, async () => {
  const {exportStill} = await import('../core/render.mjs');
  const {dir, project} = fixture();
  const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const a = await exportStill(dir, project, 12, path.join(dir, 'a.png'));
  const b = await exportStill(dir, project, 12, path.join(dir, 'b.png'));
  assert.equal(hash(a), hash(b));
  const c = await exportStill(dir, project, 4, path.join(dir, 'c.png'));
  assert.notEqual(hash(a), hash(c), 'the scene moves between frames');
});
