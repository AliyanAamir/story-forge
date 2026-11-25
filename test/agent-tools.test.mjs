import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

process.env.STORYFORGE_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-act-'));
const {review, shotsFrom} = await import('../core/analyze.mjs');
const {removeBackdrop, encodePng, palette} = await import('../core/cutout.mjs');
const {logAction, listActions, actionFacets} = await import('../core/activity.mjs');

const project = (clips, media = []) => ({fps: 30, width: 1080, height: 1920, tracks: [{id: 'v1', kind: 'video'}, {id: 'a1', kind: 'audio'}], clips, media});

test('review flags black gaps, flash frames, letterboxing, short text and silence', () => {
  const p = project([
    {id: 'a', track: 'v1', type: 'video', src: 'media/a.mp4', start: 0, duration: 60},
    {id: 'b', track: 'v1', type: 'video', src: 'media/a.mp4', start: 90, duration: 5},
    {id: 't', track: 'v1', type: 'text', text: 'one two three four five six seven', start: 95, duration: 20},
  ], [{src: 'media/a.mp4', type: 'video', width: 1920, height: 1080, duration: 10}]);
  const issues = review('/nowhere', p).join('\n');
  assert.match(issues, /Black\/empty picture from 2s to 3s/);
  assert.match(issues, /only 5 frames/);
  assert.match(issues, /black bars; set fit "cover"/);
  assert.match(issues, /7 words on screen/);
  assert.match(issues, /No sound anywhere/);
});

test('review is quiet for a clean cut that fills the frame', () => {
  const p = project([
    {id: 'a', track: 'v1', type: 'video', src: 'media/a.mp4', start: 0, duration: 45, fit: 'cover'},
    {id: 'b', track: 'v1', type: 'video', src: 'media/b.mp4', start: 45, duration: 40, fit: 'cover'},
    {id: 'm', track: 'a1', type: 'audio', src: 'media/m.mp3', start: 0, duration: 85},
  ], [{src: 'media/a.mp4', type: 'video', width: 1920, height: 1080, duration: 10}, {src: 'media/b.mp4', type: 'video', width: 1920, height: 1080, duration: 10}, {src: 'media/m.mp3', type: 'audio', duration: 30}]);
  assert.deepEqual(review('/nowhere', p), []);
});

test('shotsFrom finds hard changes and per-second motion without counting the cut', () => {
  const diffs = [0.01, 0.01, 0.01, 0.5, 0.01, 0.02, 0.01, 0.01, 0.01, 0.01];
  const {shots, motion} = shotsFrom({rate: 5, diffs}, 2);
  assert.deepEqual(shots, [{start: 0, end: 0.8}, {start: 0.8, end: 2}]);
  assert.equal(motion.length, 2);
  assert.ok(motion[0] < 5, 'the hard cut itself does not count as motion');
});

test('removeBackdrop lifts a product off a plain backdrop and crops to it', () => {
  const w = 40, h = 30;
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const inside = x >= 10 && x < 30 && y >= 8 && y < 22;
    px.set(inside ? [200, 30, 40, 255] : [250, 250, 248, 255], i);
  }
  const r = removeBackdrop(px, w, h);
  assert.ok(r.ok);
  assert.deepEqual(r.box, {x: 10, y: 8, w: 20, h: 14});
  assert.equal(r.px[3], 0); // corner is transparent
  assert.equal(r.px[(15 * w + 20) * 4 + 3], 255); // product stays solid
  assert.equal(palette(r.px)[0], '#c81e28');
});

test('removeBackdrop refuses busy backgrounds', () => {
  const w = 20, h = 20;
  const px = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([(i * 97) % 256, (i * 31) % 256, (i * 57) % 256, 255], i * 4);
  assert.equal(removeBackdrop(px, w, h).ok, false);
});

test('encodePng writes a valid PNG', () => {
  const png = encodePng(Buffer.alloc(4 * 3 * 2, 255), 3, 2);
  assert.deepEqual([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join(''), 'PNG');
  assert.equal(png.readUInt32BE(16), 3);
  assert.equal(png.readUInt32BE(20), 2);
  const idat = png.indexOf('IDAT');
  const len = png.readUInt32BE(idat - 4);
  assert.equal(zlib.inflateSync(png.subarray(idat + 4, idat + 4 + len)).length, (3 * 4 + 1) * 2);
});

test('action log keeps every step, newest first, filterable', () => {
  logAction({project: 'reel', agent: 'Editor', role: 'editor', kind: 'start', detail: 'Cut a reel'});
  logAction({project: 'reel', agent: 'Hook Finder', role: 'specialist', kind: 'tool', detail: 'WebSearch', parent: 'Orchestrator'});
  logAction({project: 'promo', agent: 'You', role: 'user', kind: 'edit', detail: 'split clip'});
  assert.equal(listActions()[0].detail, 'split clip');
  assert.deepEqual(listActions({project: 'reel'}).map((a) => a.agent), ['Hook Finder', 'Editor']);
  assert.equal(listActions({q: 'websearch'}).length, 1);
  assert.equal(listActions({kind: 'edit'}).length, 1);
  assert.deepEqual(actionFacets().projects, ['promo', 'reel']);
});

const {scriptLines, phrasesOf, matchScript, SPEECH_MODEL} = await import('../core/transcribe.mjs');

// a fake transcript in the cache, keyed to the media file the way transcribe() writes it
const fakeClip = (dir, src, said) => {
  const file = path.join(dir, 'public', src);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, src);
  const st = fs.statSync(file);
  let t = 0.5;
  const words = said.split(' ').map((w) => {
    if (w === '|') return (t += 0.8), null;
    const x = {word: w, start: +t.toFixed(2), end: +(t + 0.3).toFixed(2)};
    t += 0.35;
    return x;
  }).filter(Boolean);
  fs.mkdirSync(path.join(dir, '.cache', 'transcripts'), {recursive: true});
  fs.writeFileSync(path.join(dir, '.cache', 'transcripts', `${path.basename(src)}.json`), JSON.stringify({key: `${SPEECH_MODEL}:v4:${st.size}:${Math.round(st.mtimeMs)}`, words}));
  return {src, type: 'video', hasAudio: true, duration: t + 1};
};

test('scriptLines splits a script into sentences in order', () => {
  assert.deepEqual(scriptLines('Sounds expensive, right?\nBut here\'s what most founders don\'t realize. So how do you decide?'), ['Sounds expensive, right?', 'But here\'s what most founders don\'t realize.', 'So how do you decide?']);
});

test('phrasesOf groups words until a pause', () => {
  const p = phrasesOf([{word: 'So', start: 0, end: 0.2}, {word: 'how?', start: 0.25, end: 0.5}, {word: 'Start', start: 1.2, end: 1.5}]);
  assert.deepEqual(p.map((x) => x.text), ['So how?', 'Start']);
});

test('matchScript picks the clean take, cuts in the pauses and flags off-script clips', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-stt-'));
  const media = [
    fakeClip(dir, 'media/a.mp4', 'Sounds expensive, right?'),
    fakeClip(dir, 'media/b.mp4', 'And those issues can often be rebuilt | and those issues can often be fixed without rebuilding everything.'),
    fakeClip(dir, 'media/c.mp4', 'When a net force acts on a body'),
  ];
  const r = await matchScript(dir, media, 'Sounds expensive, right?\nAnd those issues can often be fixed without rebuilding everything.');
  assert.equal(r.lines[0].takes[0].src, 'media/a.mp4');
  assert.equal(r.lines[0].takes[0].score, 1);
  const best = r.lines[1].takes[0];
  assert.equal(best.said, 'and those issues can often be fixed without rebuilding everything.');
  assert.equal(best.score, 1);
  assert.ok(best.from > 2.5, 'starts after the flubbed first attempt');
  assert.deepEqual(r.offScript.map((x) => x.src), ['media/c.mp4']);
});

test('review flags a cut inside a word when the clip has a transcript', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-cut-'));
  const m = fakeClip(dir, 'media/a.mp4', 'Sounds expensive, right?');
  // "expensive," runs 0.85-1.15s; start the clip at 1.0s
  const p = project([{id: 'a', track: 'v1', type: 'video', src: 'media/a.mp4', start: 0, duration: 30, trimBefore: 30, fit: 'cover'}], [{...m, width: 1080, height: 1920}]);
  assert.match(review(dir, p).join('\n'), /starts inside the word "expensive,"/);
});

test('speechRegions finds the spoken stretches between pauses', async () => {
  const {speechRegions} = await import('../core/transcribe.mjs');
  const a = new Float32Array(16000 * 4);
  for (const [s, e] of [[0.5, 1.2], [1.4, 1.8], [3.0, 3.5]]) for (let i = s * 16000; i < e * 16000; i++) a[i] = 0.3 * Math.sin(i / 5);
  const r = speechRegions(a).map(([x, y]) => [+x.toFixed(1), +y.toFixed(1)]);
  assert.equal(r.length, 2, 'the 0.2s gap is bridged, the 1.2s pause splits');
  assert.ok(r[0][0] <= 0.5 && r[0][1] >= 1.8 && r[1][0] <= 3.0 && r[1][1] >= 3.5);
});

test('setCanvas turns a landscape project into a vertical reel', async () => {
  const T = await import('../core/timeline.mjs');
  const p = T.setCanvas(T.emptyProject(), {width: 1080, height: 1920});
  assert.equal(`${p.width}x${p.height}`, '1080x1920');
  assert.equal(T.setCanvas(p, {width: 1081}).width, 1082, 'kept even for the encoder');
  assert.throws(() => T.setCanvas(p, {width: 'wide'}));
});
