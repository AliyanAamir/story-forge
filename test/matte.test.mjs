import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ff} from '../core/project.mjs';
import {matteClip} from '../core/matte.mjs';

// stand-in for rembg: keys out the blue background
const keyBlue = async (pairs) => {
  for (const [a, b] of pairs) await ff('ffmpeg', ['-v', 'error', '-y', '-i', a, '-vf', 'colorkey=0x0000FF:0.3:0.1,format=rgba', b]);
};

test('a video clip becomes a cut-out WebM with alpha, cached, frames cleaned up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-matte-'));
  fs.mkdirSync(path.join(dir, 'public', 'media'), {recursive: true});
  const src = path.join(dir, 'public', 'media', 'clip.mp4');
  await ff('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=30:d=3', '-vf', "drawbox=x='40+t*60':y=60:w=80:h=120:color=white:t=fill", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  const clip = {id: 'v', type: 'video', src: 'media/clip.mp4', start: 0, duration: 30, trimBefore: 15};
  const r = await matteClip(dir, clip, {fps: 30, segment: keyBlue});
  assert.equal(r.frames, 30);
  const {stdout} = await ff('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', r.file]);
  const s = JSON.parse(stdout).streams[0];
  assert.equal(s.codec_name, 'vp9');
  assert.equal(s.tags?.alpha_mode ?? s.tags?.ALPHA_MODE, '1');
  assert.equal(fs.existsSync(path.join(dir, '.cache', 'matte')) && fs.readdirSync(path.join(dir, '.cache', 'matte')).length, 0, 'frames removed');
  const again = await matteClip(dir, clip, {fps: 30, segment: async () => assert.fail('should be cached')});
  assert.equal(again.cached, true);
  fs.rmSync(dir, {recursive: true});
});

import * as T from '../core/timeline.mjs';
test('text behind subject stacks Subject > Behind > original, and the cut-out follows the clip', () => {
  const p = {fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video', name: 'V1'}, {id: 'a1', kind: 'audio', name: 'A1'}], clips: [{id: 'o', type: 'video', track: 'v1', src: 'media/a.mp4', start: 30, duration: 60, trimBefore: 0, sourceDuration: 300}]};
  const r = T.behindSubject(p, 'o', {src: 'media/a-subject.webm', sourceDuration: 60}, {text: 'BUILT'});
  const names = r.project.tracks.filter((t) => t.kind === 'video').map((t) => t.name);
  assert.deepEqual(names, ['Subject', 'Behind', 'V1']);
  assert.equal(r.subject.start, 30);
  assert.equal(r.subject.alpha, true);
  assert.equal(r.text.track, r.project.tracks[1].id);
  // move the original: the cut-out follows
  const moved = T.syncMattes({...r.project, clips: r.project.clips.map((c) => (c.id === 'o' ? {...c, start: 90, x: 40} : c))});
  const cut = moved.clips.find((c) => c.matteOf === 'o');
  assert.equal(cut.start, 90);
  assert.equal(cut.x, 40);
  // trim the original: the cut-out no longer matches and is removed
  const trimmed = T.syncMattes({...moved, clips: moved.clips.map((c) => (c.id === 'o' ? {...c, duration: 40} : c))});
  assert.equal(trimmed.clips.some((c) => c.matteOf), false);
  // doing it again reuses the tracks and replaces the old cut-out
  const again = T.behindSubject(r.project, 'o', {src: 'media/a-subject.webm', sourceDuration: 60});
  assert.equal(again.project.tracks.length, r.project.tracks.length);
  assert.equal(again.project.clips.filter((c) => c.matteOf === 'o').length, 1);
});

test('running text behind subject again replaces its own earlier text', () => {
  const p = {fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video', name: 'V1'}], clips: [{id: 'o', type: 'video', track: 'v1', src: 'media/a.mp4', start: 0, duration: 60, trimBefore: 0, sourceDuration: 300}]};
  const a = T.behindSubject(p, 'o', {src: 'media/s.webm', sourceDuration: 60}, {text: 'ONE'});
  const b = T.behindSubject(a.project, 'o', {src: 'media/s.webm', sourceDuration: 60}, {text: 'TWO'});
  assert.deepEqual(b.project.clips.filter((c) => c.type === 'text').map((c) => c.text), ['TWO']);
  assert.equal(b.project.tracks.length, 3);
});
