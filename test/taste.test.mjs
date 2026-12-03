import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.STORYFORGE_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-taste-'));
const TB = await import('../core/taste.mjs');

test('reel links are found in an Instagram export, HTML and plain text', () => {
  const json = JSON.stringify({saved_saved_media: [{string_map_data: {'Saved on': {href: 'https://www.instagram.com/reel/AbC123/'}}}, {string_map_data: {'Saved on': {href: 'https:\\/\\/www.instagram.com\\/p\\/XyZ9\\/'}}}]});
  const links = TB.parseLinks(`${json} <a href="https://instagram.com/someone/reels/QQQ">x</a> https://www.tiktok.com/@a.b/video/123 https://youtube.com/shorts/k1 https://instagram.com/reel/AbC123`);
  assert.ok(links.includes('https://www.instagram.com/reel/AbC123'));
  assert.ok(links.some((l) => l.endsWith('/p/XyZ9')));
  assert.ok(links.includes('https://www.instagram.com/reel/QQQ'));
  assert.equal(links.filter((l) => l.endsWith('AbC123')).length, 1);
  assert.equal(links.filter((l) => l.includes('tiktok') || l.includes('shorts')).length, 2);
  assert.equal(TB.idOf('https://instagram.com/reel/A/?igsh=1'), TB.idOf('https://instagram.com/reel/A'));
});

test('measured craft and script come from the analysis', () => {
  const meta = {duration: 20, cuts: [0.8, 2, 3.5], avgShot: 5, onBeat: {count: 2, of: 3}, audio: {bpm: 120, drops: [6]}, flashes: [1], width: 1080, height: 1920};
  const words = [{text: 'Stop', start: 0.2, end: 0.5}, {text: 'scrolling.', start: 0.5, end: 0.9}, {text: 'Here', start: 2, end: 2.2}];
  const m = TB.measuredOf(meta, words);
  assert.equal(m.onBeatPct, 67);
  assert.equal(m.hookFirstCut, 0.8);
  assert.equal(m.aspect, '9:16');
  assert.deepEqual(TB.scriptOf([...words, {text: ' ', start: 3, end: 3.1}]).map((l) => l.text), ['Stop scrolling.', 'Here']);
});

const card = (id, o) => ({id, url: `https://instagram.com/reel/${id}`, title: id, niche: 'fitness', summary: '', story: {archetype: 'transformation', hook: {type: 'result-first', at: 0.4, line: 'x'}, beats: [{name: 'hook', at: 0}, {name: 'payoff', at: 12}], payoff: {at: 12}, ending: 'loop-back'}, craft: {techniques: ['speed-ramp']}, measured: {duration: 20, avgShot: 1, hookFirstCut: 0.6, onBeatPct: 80, wordsPerSec: 2.5}, tierGuess: 'A', ...o});

test('cards are saved, tiered, looked up and turned into niche targets', () => {
  TB.saveCard(card(TB.idOf('https://www.instagram.com/reel/aaa'), {title: 'aaa', summary: 'gym transformation with speed ramps', tier: 'S'}));
  TB.saveCard(card('bbb', {niche: 'food', summary: 'recipe asmr', story: {archetype: 'tutorial', hook: {type: 'question', at: 1}, beats: [], payoff: {at: 15}, ending: 'cta'}, measured: {duration: 30, avgShot: 3, hookFirstCut: 2, onBeatPct: 20, wordsPerSec: 1}}));
  assert.equal(TB.readCards().length, 2);
  assert.equal(TB.setTier('bbb', 'B').tier, 'B');
  assert.throws(() => TB.setTier('bbb', 'Z'));
  const hits = TB.lookup(TB.readCards(), {query: 'gym transformation reel', k: 2});
  assert.equal(hits[0].title, 'aaa');
  assert.ok(hits[0].story.beats[0].includes('hook'));
  const t = TB.nicheTargets(TB.readCards(), 'fitness');
  assert.equal(t.reels, 1);
  assert.equal(t.payoffPosition, 0.6);
  assert.equal(t.hookFirstCut, 0.6);
  // S counts three times against B once
  const all = TB.nicheTargets(TB.readCards());
  assert.equal(all.avgShot, 1);
  TB.removeCard('bbb');
  assert.equal(TB.readCards().length, 1);
});

test('ingest skips studied reels and keeps failures with the reason', async () => {
  const seen = [];
  const r = await TB.ingest(['https://www.instagram.com/reel/aaa', 'https://www.instagram.com/reel/new1', 'https://www.instagram.com/reel/bad'], {
    study: async ({url}) => {
      if (url.endsWith('bad')) throw new Error('login required');
      return TB.saveCard(card(TB.idOf(url), {}));
    },
    onEvent: (e) => seen.push(e.type),
  });
  assert.equal(r.studied.length, 1);
  assert.equal(r.skipped, 1);
  assert.equal(r.failed[0].error, 'login required');
  assert.ok(seen.includes('error') && seen.includes('done'));
});

test('the card schema keeps the story vocabularies', () => {
  const s = TB.CARD_SCHEMA.properties.story.properties;
  assert.deepEqual(s.archetype.enum, TB.ARCHETYPES);
  assert.ok(TB.CARD_SCHEMA.properties.craft.properties.techniques.items.enum.includes('3d-extrude-text'));
});

test('words from the transcriber (named "word") count', () => {
  const words = [{word: 'Stop', start: 0.2, end: 0.5}, {word: 'scrolling.', start: 0.5, end: 0.9}];
  assert.equal(TB.measuredOf({duration: 2, cuts: [], avgShot: 2, onBeat: {count: 0, of: 0}, audio: {bpm: null, drops: []}, flashes: []}, words).wordsPerSec, 1);
  assert.deepEqual(TB.scriptOf(words).map((l) => l.text), ['Stop scrolling.']);
});

test('style references stay out of reel numbers and reel lookup, and are found by look', async () => {
  const img = {id: 'img-1', type: 'image', kind: 'text-effect', title: 'Chrome headline', summary: 'chrome metallic type', tags: ['chrome', 'metallic'], fonts: [{role: 'headline', looksLike: 'heavy condensed', closest: ['Anton']}], treatment: 'gradient', effect: 'none', palette: ['#ffffff'], recipe: ['a', 'b'], useFor: 'hook', avoid: 'x', tier: 'S', addedAt: 1};
  const before = TB.nicheTargets(TB.readCards());
  TB.saveCard(img);
  assert.deepEqual(TB.nicheTargets(TB.readCards()), before);
  assert.ok(!TB.lookup(TB.readCards(), {query: 'chrome headline'}).some((c) => c.id === 'img-1'));
  assert.equal(TB.lookupStyles(TB.readCards(), {query: 'chrome type'})[0].id, 'img-1');
  assert.equal(TB.lookupStyles(TB.readCards(), {query: 'zzzz'}).length, 0);
  assert.equal(TB.setTier('img-1', 'A').tier, 'A');
  const r = await TB.ingestImages([{file: '/x.png', name: 'x'}, {file: '/y.png', name: 'y'}], {study: async ({name}) => {
    if (name === 'y') throw new Error('unreadable');
    return {id: 'z', title: 't'};
  }});
  assert.deepEqual([r.studied.length, r.failed[0].error], [1, 'unreadable']);
});

test('screenshots land on the hook, beats, payoff and drops, spaced and capped', () => {
  const card = {story: {hook: {at: 0, line: 'Stop'}, beats: [{name: 'hook', at: 0.1, line: 'x'}, {name: 'turn', at: 5, line: 'wait'}, {name: 'cta', at: 40, line: 'late'}], payoff: {at: 8, what: 'reveal'}}, links: [{beat: 'turn', at: 5.2, technique: 'zoom'}]};
  const m = TB.frameMoments(card, {duration: 10, drops: [8.1, 3]});
  assert.deepEqual(m.map((x) => x.label.split(':')[0]), ['hook', 'music drop', 'turn', 'payoff']);
  assert.ok(m.every((x) => x.at < 10));
  const many = TB.frameMoments({story: {beats: Array.from({length: 30}, (_, i) => ({name: 'setup', at: i, line: ''}))}}, {duration: 60});
  assert.equal(many.length, 12);
});

test('a Builder gets frames of the reels the story plan names, closest to its brief first', async () => {
  const {refsFor, readCards} = await import('../core/taste.mjs');
  const cards = readCards();
  if (cards.length < 2 || !cards.some((c) => (c.frames ?? []).length)) return; // needs the user's Taste Base on this Mac
  const c = cards.find((x) => (x.frames ?? []).length >= 3);
  const refs = refsFor(cards, {brief: `A checklist card ticks beside the speaker, like ${c.title}.`, exemplars: [`${c.title}: its widgets`]});
  assert.ok(refs.length >= 1 && refs.length <= 3);
  for (const r of refs) assert.ok(r.file.includes(c.id) && r.label.includes(c.title));
  assert.deepEqual(refsFor(cards, {brief: '', exemplars: []}), []);
  assert.ok(refsFor(cards, {brief: 'x', exemplars: cards.map((x) => x.title), k: 3}).length <= 3);
});
