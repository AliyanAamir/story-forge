// End-to-end check with real agents: node scripts/e2e.mjs [local|token|apiKey] [secret]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {openProject, projectsRoot} from '../core/project.mjs';
import {Studio} from '../core/studio.mjs';

const [mode = 'local', secret] = process.argv.slice(2);
const name = `e2e-${Date.now().toString(36)}`;
const dir = await openProject(name);
const studio = new Studio(dir, {mode, secret});
studio.on('agent', (a) => {
  const e = a.log[a.log.length - 1];
  if (e) console.log(`[${a.name} · ${a.model}] ${e.type === 'tool' ? `${e.tool} ${e.file ?? ''}` : e.type === 'done' ? 'DONE' : e.text?.slice(0, 160)}`);
});

// 6s of test footage with audio
const clip = path.join(projectsRoot, `${name}-footage.mp4`);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
const {clips: [footageId]} = await studio.importMedia([clip], {place: true, at: 0});
fs.rmSync(clip);
assert.ok(footageId, 'footage placed');

console.log('\n== Editor (Opus): edit footage + request a motion graphic');
await studio.edit({instruction: 'Trim the footage so it starts 1 second in, add a centered "TEST CARD" title text over the first 2 seconds of the footage, and add a lower-third motion graphic named LowerThird saying "Storyforge · e2e" from 2s to 5s on a track above the footage with a transparent background.', selection: [footageId]});
let p = studio.project;
const footage = p.clips.find((c) => c.id === footageId);
assert.equal(footage.trimBefore, 30, 'editor trimmed 1s off the start');
assert.ok(p.clips.some((c) => c.type === 'text'), 'editor added a text clip');
assert.ok(p.clips.some((c) => c.type === 'scene' && c.scene === 'LowerThird'), 'editor requested the motion graphic');
assert.ok(fs.existsSync(path.join(dir, 'scenes/LowerThird.html')), 'builder wrote LowerThird');

console.log('\n== Director (Fable) plan -> Builders (Opus) -> Reviewer (Fable)');
const plan = await studio.plan({brief: 'A 4 second ending: two shots, a big "Thanks for watching" kinetic title and a minimal logo end card.', directions: [{title: 'Elegant serif title card', prompt: 'Slow elegant serif reveal on warm cream background.'}]});
console.log(JSON.stringify(plan, null, 1).slice(0, 800));
assert.ok(plan.shots.length >= 1 && plan.style, 'director returned a plan');
await studio.build({plan});
p = studio.project;
for (const s of plan.shots) assert.ok(fs.existsSync(path.join(dir, `scenes/${s.name}.html`)), `built ${s.name}`);

console.log('\n== Export');
const out = await studio.export((x) => process.stdout.write(`\rrender ${(x * 100) | 0}%`));
assert.ok(fs.statSync(out).size > 50_000, 'video exported');
console.log(`\nOK ${out}\nproject: ${dir}`);
