import test from 'node:test';
import assert from 'node:assert/strict';
import {skillOptions, skillsFor, listSkills, ROLE_SKILLS} from '../core/skills.mjs';

test('each agent is offered only the skills for its job', () => {
  const builtin = listSkills().filter((k) => k.builtin).map((k) => k.name);
  for (const [role, names] of Object.entries(ROLE_SKILLS)) {
    for (const n of names) assert.ok(builtin.includes(n), `${role} lists missing skill ${n}`);
    const ids = skillOptions([], {role}).skills ?? [];
    assert.ok(ids.length <= 15, `${role} gets ${ids.length} skills`);
  }
  assert.ok((skillOptions([], {role: 'music'}).skills ?? []).every((id) => /music|beats|real-sound|storyforge:openmontage-music/.test(id)));
  assert.deepEqual(skillsFor('specialist', []), []);
  assert.ok(skillsFor('specialist', ['timeline']).includes('video-editing'));
  // disabled skills stay off
  const id = skillOptions([], {role: 'editor'}).skills[0];
  assert.ok(!(skillOptions([id], {role: 'editor'}).skills ?? []).includes(id));
});
