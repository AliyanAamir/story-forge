import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MODEL_MAP, TASK_MODELS, AVAILABLE_MODELS, FABLE, OPUS, HAIKU} from '../core/models.mjs';
import {MODELS, runnableModel, setFablePlan} from '../core/agent.mjs';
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
  assert.equal(MODELS.librarian, 'claude-sonnet-5-5');
});

test('Fable runs on Opus unless the plan includes it', () => {
  setFablePlan(false);
  assert.equal(runnableModel(FABLE), OPUS);
  setFablePlan(true);
  assert.equal(runnableModel(FABLE), FABLE);
  setFablePlan(false);
});
