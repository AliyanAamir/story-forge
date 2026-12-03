import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {judge, parseReply, BANK, KIND_QUERY, Earshot} from '../core/earshot.mjs';
import {ROLE_SKILLS} from '../core/skills.mjs';

const good = {duration: 0.8, lufs: -16, clipped_samples: 0, noise_floor_dbfs: -70, attack_ms: 4, bandwidth_hz: 12000, bands_db: {sub: -6, low: -8, air: -30}};

test('gate passes a clean full-band file', () => {
  assert.deepEqual(judge({m: good, real: {p_real: 0.8}, fit: {z: 3.4, query: 'x'}, info: {kind: 'impact', sampleRate: 48000}}), {ok: true, why: []});
});

test('gate rejects low sample rate, clipping, noise and thin "miniature" sound', () => {
  const v = judge({m: {...good, clipped_samples: 400, noise_floor_dbfs: -30, bandwidth_hz: 1800, bands_db: {sub: -40, low: -30, air: -70}}, info: {kind: 'whoosh', sampleRate: 22050}});
  assert.equal(v.ok, false);
  for (const w of ['sample rate', 'clipped', 'noisy', 'thin']) assert.ok(v.why.some((x) => x.includes(w)), w);
});

test('gate wants weight on impacts and a fast attack on hits', () => {
  const v = judge({m: {...good, attack_ms: 120, bands_db: {sub: -40, low: -35, air: -20}}, info: {kind: 'impact'}});
  assert.ok(v.why.some((x) => x.includes('low end')));
  assert.ok(v.why.some((x) => x.includes('attack')));
});

test('gate rejects code-synth sound and wrong sound from outside, not Earshot takes', () => {
  const args = {m: good, real: {p_real: 0.05}, fit: {z: 1.2, query: 'a whoosh'}};
  assert.equal(judge({...args, info: {kind: 'whoosh', source: 'openverse'}}).why.length, 2);
  assert.equal(judge({...args, info: {kind: 'whoosh', source: 'earshot'}}).ok, true);
});

test('parseReply reads the compact JSON and throws on errors', () => {
  assert.deepEqual(parseReply({content: [{type: 'text', text: 'words\n\nJSON (compact): {"a":1}'}]}), {a: 1});
  assert.throws(() => parseReply({isError: true, content: [{type: 'text', text: 'Error executing tool x: boom'}]}), /boom/);
});

test('every bank kind has a gate query and audio agents get the earshot skills', () => {
  for (const k of Object.keys(BANK)) assert.ok(KIND_QUERY[k], k);
  assert.ok(ROLE_SKILLS.soundtrack.includes('earshot') && ROLE_SKILLS.soundtrack.includes('real-sound'));
  assert.ok(fs.existsSync(new URL('../skills-plugin/skills/earshot/SKILL.md', import.meta.url)));
});

test('pick walks members, then new seeds', async () => {
  const e = new Earshot({bin: null});
  e.bank = [{id: 'pro_impact/a', category: 'pro_impact'}, {id: 'cut_hit/b', category: 'cut_hit'}];
  assert.deepEqual(await e.pick('impact', 0), {sound: 'pro_impact/a', seed: undefined});
  assert.deepEqual(await e.pick('impact', 1), {sound: 'cut_hit/b', seed: undefined});
  assert.equal((await e.pick('impact', 2)).seed, 1002);
  assert.equal(await e.pick('nope'), null);
});

// against the real install, when there is one (skipped on machines without earshot)
const real = new Earshot({cacheFile: path.join(os.tmpdir(), `sf-gate-${process.pid}.json`)});
test('real earshot: render a bank whoosh with its peak placed, and gate it', {skip: !real.available, timeout: 120000}, async () => {
  const out = path.join(os.tmpdir(), `sf-es-${process.pid}.wav`);
  try {
    const pick = await real.pick('whoosh', 0);
    const r = await real.render(pick.sound, out, {apex: 0.3});
    assert.ok(fs.existsSync(r.file));
    assert.ok(Math.abs(r.peak - 0.3) < 0.03, `peak ${r.peak}`);
    const v = await real.gate(r.file, {kind: 'whoosh', source: 'earshot', listen: false});
    assert.equal(v.ok, true, v.why.join('; '));
  } finally {
    await real.close();
    fs.rmSync(out, {force: true});
  }
});
