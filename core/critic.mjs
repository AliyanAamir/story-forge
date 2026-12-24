// The Critic: render the cut, measure it with the same analyser the Taste Base uses on reference reels, compare it
// with the niche's top reels and the story plan, and score it against a fixed SSS+ rubric. Story is scored first:
// a weak story fails the render however polished it looks. The verdict comes with concrete fix tasks per owner.
import fs from 'node:fs';
import path from 'node:path';
import {analyzeReference} from './breakdown.mjs';
import {transcribe} from './transcribe.mjs';
import {runAgent, MODELS} from './agent.mjs';
import {measuredOf, scriptOf, readCards, nicheTargets, lookup, BEATS} from './taste.mjs';
import {MAX_ITERATIONS} from './iterations.mjs';
import {EFFORT} from './models.mjs';
import {lintProject, SLOP_RULES} from './slop.mjs';

// the bar: story and overall must clear it; the other scores only add fix tasks
export const BAR = {story: 7, overall: 8};

// How far a render's numbers sit from the niche's top reels. Each gap names who fixes it and how.
// Pure, so the rules are tested without a render.
export function gapsAgainst(m, t) {
  if (!t || !t.reels) return [];
  const g = [];
  const add = (metric, value, target, verdict, owner, fix) => g.push({metric, value, target, verdict, owner, fix});
  if (t.hookFirstCut != null) {
    if (m.hookFirstCut == null) add('first cut', 'none', `${t.hookFirstCut}s`, 'static opening', 'editor', `Cut or move inside the first ${Math.max(0.5, t.hookFirstCut).toFixed(1)}s: top reels change the picture almost at once.`);
    else if (m.hookFirstCut > t.hookFirstCut * 1.6 + 0.3) add('first cut', `${m.hookFirstCut}s`, `${t.hookFirstCut}s`, 'slow open', 'editor', `Bring the first cut forward to about ${t.hookFirstCut}s.`);
  }
  if (t.avgShot != null && m.avgShot != null) {
    if (m.avgShot > t.avgShot * 1.6) add('average shot', `${m.avgShot}s`, `${t.avgShot}s`, 'too slow', 'editor', `Tighten: shots average ${m.avgShot}s against ${t.avgShot}s in top reels; cut dead air and split long takes with punch-ins or b-roll.`);
    else if (m.avgShot < t.avgShot * 0.5) add('average shot', `${m.avgShot}s`, `${t.avgShot}s`, 'too frantic', 'editor', 'Let shots breathe: hold the strong moments longer.');
  }
  if (t.onBeatPct != null && m.onBeatPct != null && m.onBeatPct < t.onBeatPct - 25) add('cuts on beat', `${m.onBeatPct}%`, `${t.onBeatPct}%`, 'off the music', 'editor', 'Snap cuts to the beat (beat_sync).');
  if (t.wordsPerSec != null && m.wordsPerSec > 0) {
    if (m.wordsPerSec < t.wordsPerSec * 0.6) add('words per second', m.wordsPerSec, t.wordsPerSec, 'slow talk', 'editor', 'Remove pauses and fillers (remove_silences, remove_fillers) so the talk runs at the niche pace.');
  }
  if (t.duration != null && m.duration > t.duration * 1.8 && m.duration - t.duration > 10) add('length', `${m.duration}s`, `${t.duration}s`, 'too long', 'director', `Top reels run about ${t.duration}s: cut the weakest beat.`);
  return g;
}

const n = {type: 'number', minimum: 0, maximum: 10};
const str = {type: 'string'};
export const CRITIC_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['scores', 'story', 'fixes', 'verdict'],
  properties: {
    scores: {
      type: 'object', additionalProperties: false,
      required: ['story', 'hook', 'typography', 'motion', 'color', 'soundSync', 'slop', 'overall'],
      description: '0-10 each, against the best exemplar reels (10 = as good as the best of them)',
      properties: {story: n, hook: n, typography: n, motion: n, color: n, soundSync: n, slop: {...n, description: '10 = no AI-slop tells'}, overall: n},
    },
    story: {
      type: 'object', additionalProperties: false,
      required: ['oneIdea', 'hookAt', 'hookLands', 'beats', 'loopsClosed', 'payoffAt', 'payoffPeaks', 'deadAir', 'rewatch'],
      properties: {
        oneIdea: {type: 'string', description: 'The one idea the video sells, as a viewer would say it (or "unclear")'},
        hookAt: {type: ['number', 'null']}, hookLands: {type: 'boolean'},
        beats: {type: 'array', items: {type: 'object', additionalProperties: false, required: ['name', 'at', 'present'], properties: {name: {type: 'string', enum: BEATS}, at: {type: ['number', 'null']}, present: {type: 'boolean'}}}},
        loopsClosed: {type: 'boolean'}, payoffAt: {type: ['number', 'null']}, payoffPeaks: {type: 'boolean', description: 'Picture and sound peak with the payoff'},
        deadAir: {type: 'array', items: {type: 'string'}, description: 'Stretches where nothing new happens, e.g. "4.2-6.0s"'},
        rewatch: {type: 'boolean', description: 'The ending invites a rewatch or a save'},
      },
    },
    fixes: {
      type: 'array', maxItems: 10,
      items: {type: 'object', additionalProperties: false, required: ['priority', 'owner', 'at', 'issue', 'fix'], properties: {
        priority: {type: 'integer', minimum: 1, maximum: 3}, owner: {type: 'string', enum: ['story', 'director', 'editor', 'builders', 'music', 'sound']},
        at: {type: ['number', 'null']}, issue: str, fix: {type: 'string', description: 'A concrete instruction an agent can carry out'},
      }},
    },
    verdict: {type: 'string', description: 'Two sentences: what holds it back from SSS+, the single most important fix'},
  },
};

const CRITIC = `You are the Critic of a short-form video studio: a ruthless senior creative director who has seen thousands of top reels. You judge one render against the user's own top-tier exemplar reels and the video's story plan.
Story first: does the hook land in the first 1.5 s, is there one clear idea, is every planned beat there and in order, do the open questions close, does the payoff land where planned with picture and sound peaking together, is there dead air, does the ending invite a rewatch. A weak story caps the overall score at 6 whatever the polish.
Then craft: typography (hierarchy, hero treatment only on hook and payoff), motion polish, colour, sound-to-picture sync, AI-slop tells (the house rulebook below).
Score honestly against the exemplars, not against average content. Every fix must be concrete and carried out by one owner: story (the plan itself), director, editor, builders (motion graphics), music, sound. At most six fixes, the ones that move the scores most, each small enough to be done in about a minute: a changed line, a trim, a move, one scene. Look at every frame and exemplar still before scoring.

House anti-slop rulebook (excerpt):
${SLOP_RULES.slice(0, 5000)}`;

export const criticPrompt = ({measured, script, frames, gaps, targets, story, exemplars, sound, lint, round}) => [
  `Render: ${measured.duration}s, ${measured.cuts} cuts (avg shot ${measured.avgShot}s, first cut ${measured.hookFirstCut ?? 'none'}s), ${measured.onBeatPct ?? '?'}% of cuts on a beat, ${measured.bpm ?? '?'} BPM, drops at ${measured.drops.join(', ') || 'none'}s, ${measured.wordsPerSec} words/s, first word at ${measured.firstWordAt ?? 'none'}s.${round ? ` This is fix round ${round}.` : ''}`,
  targets?.reels ? `Top reels in this niche (${targets.reels}): hook at ${targets.hookAt}s, first cut ${targets.hookFirstCut}s, avg shot ${targets.avgShot}s, ${targets.onBeatPct}% on beat, ${targets.wordsPerSec} words/s, ${targets.beatsPer10s} beats per 10s, payoff at ${targets.payoffPosition != null ? Math.round(targets.payoffPosition * 100) : '?'}% of the length.` : 'No Taste Base yet: judge against what top-tier reels of this kind do.',
  gaps.length ? `Measured gaps:\n${gaps.map((g) => `- ${g.metric}: ${g.value} vs ${g.target} (${g.verdict})`).join('\n')}` : '',
  story ? `The story plan (story.json):\n${JSON.stringify(story).slice(0, 4000)}` : 'No story plan was written: judge the story as it plays.',
  exemplars.length ? `Exemplar reels the user rates top tier:\n${exemplars.map((e) => `- ${e.title} [${e.tier}] ${e.story?.archetype}: hook "${e.story?.hook?.line ?? ''}" at ${e.story?.hook?.at}s; beats ${(e.story?.beats ?? []).join(' | ')}; why: ${e.whyItWorks}${e.frames?.length ? `; screenshots at ${e.frames.slice(0, 6).map((f) => `${f.at}s`).join(', ')}` : ''}`).join('\n')}`.slice(0, 7000) : '',
  sound ? `Sound (Earshot): ${JSON.stringify(sound).slice(0, 2500)}` : '',
  lint.length ? `Slop lint found:\n${lint.slice(0, 20).map((x) => `- ${x.rule} ${x.where}: ${x.detail}`).join('\n')}` : '',
  script.length ? `Script as heard:\n${script.map((l) => `${l.at}s ${l.text}`).join('\n').slice(0, 4000)}` : 'No speech.',
  `The ${frames.length} frames of the render follow in order, then the exemplar stills.`,
].filter(Boolean).join('\n\n');

// The frames travel with the prompt, so the Critic judges in one go instead of opening them file by file.
const FRAMES = 18;
// each motion graphic and title once it has settled: typography and motion cannot be judged from the frames around cuts
export const graphicMoments = (project) => (project?.clips ?? []).filter((c) => c.type === 'scene' || c.type === 'text').sort((a, b) => a.start - b.start)
  .map((c) => ({at: (c.start + c.duration * 0.6) / project.fps, why: c.type === 'scene' ? `motion graphic ${c.scene}` : `title "${String(c.text).slice(0, 40)}"`}));
export const criticImages = (frames, exemplars = []) => [
  ...frames.map((f, i) => ({file: f.file, label: `Render frame ${i + 1}, ${f.at}s${f.why ? ` (${f.why})` : ''}:`})),
  ...exemplars.flatMap((e) => {
    const stills = ['hook', 'payoff'].map((k) => e.frames?.find((f) => f.label?.startsWith(k))).filter(Boolean);
    return (stills.length ? stills.map((f) => ({file: f.file, label: `Exemplar "${e.title}", ${f.label} at ${f.at}s:`})) : e.thumb ? [{file: e.thumb, label: `Exemplar "${e.title}":`}] : []);
  }).slice(0, 6),
];

export const passes = (r) => r.scores.story >= BAR.story && r.scores.overall >= BAR.overall;

// Critique one rendered file. ctx: {dir, project, story, niche, query, earshot, auth, model, abortController, say}
export async function critique(file, {dir, project, story, niche, query, earshot, auth, model = MODELS.reviewer, abortController, say = () => {}, round = 0, drive, words: known} = {}) {
  const work = path.join(dir, '.cache', 'critic');
  fs.mkdirSync(path.join(work, 'public'), {recursive: true});
  const local = `render-${Date.now()}${path.extname(file)}`;
  fs.copyFileSync(file, path.join(work, 'public', local));
  try {
    say('Measuring the render');
    // the picture, the words and the mix are measured at the same time: nothing here needs the other
    const listen = earshot?.available ? earshot.call('critique', {path: file, video: file, fast: true}).catch(() => null) : null; // fast: loudness, dynamics, spectral balance, sync to cuts, no model passes
    // the words are already known when the caller cut them itself; only an unknown file is listened to again
    const hear = known ? Promise.resolve(known) : transcribe(work, local).then((r) => r.words ?? [], () => []);
    const meta = await analyzeReference(work, file, {say, max: FRAMES, must: graphicMoments(project)});
    const words = meta.hasAudio ? await hear : [];
    const measured = measuredOf(meta, words);
    const cards = readCards();
    const exemplars = cards.length ? lookup(cards, {query: query ?? project?.title ?? '', niche, archetype: story?.archetype, k: 4}) : [];
    const targets = cards.length ? nicheTargets(cards, niche ?? exemplars[0]?.niche) : null;
    const gaps = gapsAgainst(measured, targets);
    const sound = await listen;
    const lint = project ? lintProject(dir, project) : [];
    say(`Judging ${meta.frames.length} frames against ${exemplars.length} exemplar reels`);
    const stream = runAgent({cwd: work, auth, model, system: CRITIC, tools: [], extra: {effort: EFFORT.critic}, schema: CRITIC_SCHEMA, abortController, images: criticImages(meta.frames, exemplars), maxImages: FRAMES + 6, prompt: criticPrompt({measured, script: scriptOf(words), frames: meta.frames, gaps, targets, story, exemplars, sound, lint, round})});
    const r = (await (drive ?? drainDone)(stream)).output;
    if (!r?.scores) throw new Error('The Critic returned no scorecard');
    // the measured gaps become fix tasks too, so a number off target is never lost in the prose
    const fixes = [...r.fixes, ...gaps.filter((g) => !r.fixes.some((f) => f.issue.toLowerCase().includes(g.metric))).map((g) => ({priority: 2, owner: g.owner, at: null, issue: `${g.metric} ${g.value} vs ${g.target} in top reels`, fix: g.fix}))];
    const report = {at: Date.now(), round, file: path.basename(file), pass: passes(r), bar: BAR, ...r, fixes, measured, gaps, targets: targets && {niche: targets.niche, reels: targets.reels}, exemplars: exemplars.map((e) => e.title), sound: sound && {lufs: sound.lufs ?? sound.metrics?.lufs ?? null}};
    const notes = path.join(dir, 'notes');
    fs.mkdirSync(notes, {recursive: true});
    fs.writeFileSync(path.join(notes, `critic-${report.at}.json`), JSON.stringify(report, null, 2));
    return report;
  } finally {
    fs.rmSync(path.join(work, 'public', local), {force: true});
    fs.rmSync(path.join(work, '.cache', 'refs', path.basename(file).replace(/\W+/g, '_')), {recursive: true, force: true});
  }
}

async function drainDone(stream) {
  for await (const e of stream) {
    if (e.type === 'done') return e;
    if (e.type === 'error') throw new Error(e.text);
  }
  throw new Error('The Critic ended without a result');
}

// The report as text an agent acts on: fixes grouped by owner, most important first.
export function fixBrief(report) {
  const by = {};
  for (const f of [...report.fixes].sort((a, b) => a.priority - b.priority)) (by[f.owner] ??= []).push(`${f.at != null ? `${f.at}s: ` : ''}${f.issue} → ${f.fix}`);
  return [`Critic round ${report.round}: story ${report.scores.story}/10, overall ${report.scores.overall}/10 (bar: story ${BAR.story}, overall ${BAR.overall}). ${report.verdict}`, ...Object.entries(by).map(([o, l]) => `${o}:\n- ${l.join('\n- ')}`)].join('\n\n');
}

export const CRITIC_RULES = `Quality gate: when the cut is done (picture, graphics, music and sound in), call critique_render. It renders the cut, measures it against the user's top-tier reels and the story plan, and scores it story first. If it does not pass (story ${BAR.story}+ and overall ${BAR.overall}+), carry out its fixes (story fixes change the plan first, then hand the rest to their owners) and critique again. Each critique starts the next of the job's ${MAX_ITERATIONS} iterations; after the last one, report the last scorecard honestly.`;
