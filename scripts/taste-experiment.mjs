// Experiment: make a video in the style of one Taste Base reel, end to end with real agents, headless.
//   STORYFORGE_PROJECTS=<workspace with library/taste> node scripts/taste-experiment.mjs <footage.mp4> <tasteCardId> [mode]
// Prints every agent step, exports the result and writes stills next to it for comparison with the card's frames.
import fs from 'node:fs';
import path from 'node:path';
import {openProject} from '../core/project.mjs';
import {Studio} from '../core/studio.mjs';
import {readCard, frameFile} from '../core/taste.mjs';
import {renderStills} from '../core/render.mjs';

const [footage, cardId, mode = 'local'] = process.argv.slice(2);
const card = readCard(cardId);
if (!card) throw new Error(`No Taste Base card ${cardId}`);
const name = `taste-${cardId}-${Date.now().toString(36)}`;
const dir = await openProject(name);
const studio = new Studio(dir, {mode});
const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`.padStart(5);
studio.on('agent', (a) => {
  const e = a.log[a.log.length - 1];
  if (e) console.log(`${stamp()} [${a.name} · ${a.model}] ${e.type === 'tool' ? `${e.tool} ${e.file ?? ''}` : e.type === 'done' ? 'DONE' : String(e.text ?? '').slice(0, 220).replace(/\n/g, ' ')}`);
});
// headless: nobody to answer agent questions, so take the first suggested answer (or a go-ahead)
studio.on('ask', () => setTimeout(() => {
  for (const a of studio.agents.values()) if (a.question) {
    const reply = a.question.options?.[0] ?? 'Yes, go ahead with what you think is best.';
    console.log(`${stamp()} auto-answer ${a.name}: ${reply}`);
    studio.answer(a.question.id, reply);
  }
}, 500));
studio.on('gesture', (g) => console.log(`${stamp()} cursor: ${g.name} ${g.kind} ${g.clipId}`));

await studio.apply((p) => ({...p, width: 1080, height: 1920}), 'Vertical');
const {clips: [clipId]} = await studio.importMedia([footage], {place: true, at: 0});
console.log(`${stamp()} footage on the timeline: ${clipId}`);

const goal = `Recreate the style of my Taste Base reel "${card.title}" (card ${card.id}, by ${card.creator}) on my own footage, which is already on the timeline: a person talking to camera (about 12 s).
Look the card up with taste_lookup first and follow it closely: its hook, beats, techniques and type treatments (${card.summary}).
Transcribe the footage and key every treatment to the words I actually say. Big red 3D kinetic words and key-word type that pops around me in time with my speech, a different text treatment on each key word, halftone or sliver wipes between beats, and one GPU shader transition where the reel resets. Keep my face clear. Captions are not needed: the kinetic type carries the words.
Use what the new engine can do (HyperFrames scenes, sf.text3d, sf.kinetic, shader transitions). Finish with the cut checked on watch_timeline.`;

console.log(`${stamp()} == Orchestrator`);
const r = await studio.orchestrate({goal});
console.log(`${stamp()} orchestrator finished: ${String(r?.text ?? '').slice(0, 600)}`);

console.log(`${stamp()} == Export`);
const out = await studio.export((x) => process.stdout.write(`\r${stamp()} render ${Math.round((x.progress ?? x) * 100)}%   `), {format: 'mp4', quality: 'standard'});
console.log(`\n${stamp()} exported ${out}`);

// stills at the same moments as the card's own frames, for a side-by-side
const frames = (card.frames ?? []).map((f) => f.at ?? f.t).filter((x) => typeof x === 'number');
const at = (frames.length ? frames : [0.3, 1.2, 2.5, 4.3, 7, 8.2, 9.2]).map((s) => Math.round(s * studio.project.fps));
const stills = await renderStills(dir, studio.project, at, {width: 360, sub: 'compare'});
const refDir = path.dirname(frameFile(card.id, 'x'));
console.log(JSON.stringify({project: dir, out, stills: stills.map((s) => s.file), reference: fs.existsSync(refDir) ? fs.readdirSync(refDir).map((f) => path.join(refDir, f)) : []}, null, 1));
process.exit(0);
