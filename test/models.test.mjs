import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MODEL_MAP, TASK_MODELS, AVAILABLE_MODELS, FABLE, OPUS, OPUS_55, SONNET, SONNET_55, HAIKU, EFFORT, MAP_VERSION, savedModels, upgradeModel} from '../core/models.mjs';
import {MODELS, MODEL_FALLBACK, PLAN_BLOCKED, runnableModel, setFablePlan} from '../core/agent.mjs';
import {ROLE_MODELS} from '../core/studio.mjs';

test('every role and task has a known model and a reason', () => {
  for (const [k, v] of Object.entries({...MODEL_MAP, ...TASK_MODELS})) {
    assert.ok(AVAILABLE_MODELS.includes(v.model), k);
    assert.ok(v.why.length > 10, k);
  }
  assert.deepEqual(Object.keys(ROLE_MODELS).sort(), Object.keys(MODEL_MAP).sort());
});

test('short jobs run on Haiku, the Librarian on Sonnet', () => {
  assert.equal(MODELS.check, HAIKU);
  assert.equal(MODELS.librarian, 'claude-sonnet-5-6');
});

test('Fable runs on Opus unless the plan includes it', () => {
  setFablePlan(false);
  assert.equal(runnableModel(FABLE), OPUS);
  setFablePlan(true);
  assert.equal(runnableModel(FABLE), FABLE);
  setFablePlan(false);
});

test('Opus is 5.6; an account without it falls back to 5.5, then Sonnet', () => {
  assert.equal(OPUS, 'claude-opus-5-6');
  assert.equal(MODEL_MAP.builder.model, OPUS);
  assert.deepEqual([MODEL_FALLBACK[FABLE], MODEL_FALLBACK[OPUS], MODEL_FALLBACK[OPUS_55]], [OPUS, OPUS_55, SONNET]);
  for (const m of [
    "There's an issue with the selected model (claude-opus-5-6). It may not exist or you may not have access to it.",
    'API Error: 400 This model requires 30-day data retention',
    'Fable requires usage credits',
  ]) assert.match(m, PLAN_BLOCKED);
  assert.doesNotMatch('API Error: 529 Overloaded', PLAN_BLOCKED);
});

test('choices saved for Opus 5.5 move to 5.6, every other choice stays, older maps start over', () => {
  assert.deepEqual(savedModels({modelMap: 2, models: {director: FABLE, editor: OPUS_55, scout: SONNET, music: 'gone'}}), {director: FABLE, editor: OPUS, scout: SONNET});
  assert.deepEqual(savedModels({modelMap: MAP_VERSION, models: {editor: OPUS_55}}), {editor: OPUS_55}, 'picked on purpose: kept');
  assert.deepEqual(savedModels({modelMap: 1, models: {editor: OPUS_55}}), {});
  assert.deepEqual(savedModels(), {});
  assert.equal(upgradeModel(OPUS_55, 2), OPUS);
});

test('Sonnet is 5.6 everywhere: saved 5.5 choices move to it, and 5.5 only steps in for an account without it', () => {
  for (const {model} of [...Object.values(MODEL_MAP), ...Object.values(TASK_MODELS)]) assert.notEqual(model, SONNET_55);
  assert.ok(!AVAILABLE_MODELS.includes(SONNET_55));
  for (const modelMap of [2, MAP_VERSION]) assert.deepEqual(savedModels({modelMap, models: {scout: SONNET_55}}), {scout: SONNET});
  assert.equal(upgradeModel(SONNET_55), SONNET, 'saved @agents too');
  assert.equal(MODEL_FALLBACK[SONNET], SONNET_55);
});

test('every role has an effort, none above medium', () => {
  for (const r of Object.keys(MODEL_MAP)) assert.ok(['low', 'medium'].includes(EFFORT[r]), r);
});
