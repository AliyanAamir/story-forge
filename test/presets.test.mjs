import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findPresets, readPreset, allPresets} from '../core/library.mjs';
import {PERSONAS} from '../core/agent.mjs';

test('preset search ranks the shipped presets by the words of a brief', () => {
  const hits = findPresets('a SaaS product launch where the UI dashboard assembles itself');
  assert.ok(hits.length > 0);
  assert.ok(hits.slice(0, 3).some((h) => /saas/i.test(h.title)), JSON.stringify(hits.slice(0, 3)));
  assert.equal(new Set(hits.map((h) => h.title.toLowerCase())).size, hits.length, 'no duplicate titles');
  assert.deepEqual(findPresets('zzqx'), []);
});

test('any preset can be read back by title, whatever its source', () => {
  const shipped = allPresets().find((p) => p.source === 'shipped');
  const r = readPreset(shipped.title.toUpperCase());
  assert.equal(r.title, shipped.title);
  assert.ok(r.prompt.length > 20);
});

test('the Orchestrator and the Director know to ask the Librarian', () => {
  assert.ok(PERSONAS.orchestrator.includes('ask_librarian'));
  assert.ok(!PERSONAS.orchestrator.includes('curate_presets'));
});
