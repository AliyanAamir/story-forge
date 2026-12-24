// The Story Architect: every video starts with a story plan, written before any scene, font or sound is chosen.
// It reads the brief and the footage (what is actually said and shown), looks up exemplar reels of the same kind in
// the Taste Base, and writes story.json: premise, archetype, ranked hooks, timed beats, open loops, the payoff,
// the emotional curve and the ending. The Director, Editor, typography, the Sound Pass, fit_music and the Critic all
// read it.
import {DIRECTION} from './agent.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {runAgent, MODELS} from './agent.mjs';
import {ARCHETYPES, HOOKS, BEATS, ENDINGS} from './taste.mjs';
import {assetImages} from './images.mjs';

const str = {type: 'string'};
const num = {type: 'number', minimum: 0};
export const STORY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['premise', 'archetype', 'length', 'hooks', 'beats', 'loops', 'payoff', 'emotion', 'ending', 'picks', 'shots', 'exemplars', 'notes'],
  properties: {
    premise: {type: 'string', description: 'The one idea the video sells, one line a viewer would repeat'},
    archetype: {type: 'string', enum: ARCHETYPES},
    length: {type: 'number', minimum: 3, maximum: 600, description: 'Target length in seconds'},
    hooks: {type: 'array', minItems: 1, maxItems: 3, description: 'Ranked, best first', items: {type: 'object', additionalProperties: false, required: ['type', 'line', 'visual', 'why'], properties: {type: {type: 'string', enum: HOOKS}, line: str, visual: str, why: str}}},
    beats: {type: 'array', minItems: 3, maxItems: 14, items: {type: 'object', additionalProperties: false, required: ['name', 'at', 'line', 'visual', 'intent', 'intensity'], properties: {name: {type: 'string', enum: BEATS}, at: num, line: {type: 'string', description: 'What is said or written at this beat'}, visual: {type: 'string', description: 'What is on screen'}, intent: {type: 'string', description: 'What it does to the viewer'}, intensity: {type: 'number', minimum: 0, maximum: 1}}}},
    loops: {type: 'array', maxItems: 5, items: {type: 'object', additionalProperties: false, required: ['question', 'opensAt', 'closesAt'], properties: {question: str, opensAt: num, closesAt: num}}},
    payoff: {type: 'object', additionalProperties: false, required: ['what', 'at'], properties: {what: str, at: num}},
    emotion: {type: 'array', maxItems: 12, items: {type: 'object', additionalProperties: false, required: ['at', 'intensity', 'feeling'], properties: {at: num, intensity: {type: 'number', minimum: 0, maximum: 1}, feeling: str}}},
    ending: {type: 'string', enum: ENDINGS},
    picks: {type: 'array', maxItems: 40, description: 'With footage: the moments to use, in story order (cut what does not serve the story)', items: {type: 'object', additionalProperties: false, required: ['src', 'from', 'to', 'beat', 'why'], properties: {src: str, from: num, to: num, beat: {type: 'string', enum: BEATS}, why: str}}},
    shots: {type: 'array', maxItems: 30, description: 'Without footage (or for gaps): the shot list or motion graphics to make', items: {type: 'object', additionalProperties: false, required: ['beat', 'at', 'seconds', 'what'], properties: {beat: {type: 'string', enum: BEATS}, at: num, seconds: num, what: str}}},
    exemplars: {type: 'array', maxItems: 5, description: 'Titles of the Taste Base reels this borrows from, with what is borrowed', items: str},
    notes: {type: 'string', description: 'Anything the Director must know: risks, what the footage cannot do'},
  },
};

const ARCHITECT = `You are the Story Architect of a short-form video studio. Before anything is designed or cut, you write the story plan the whole team follows. Story derives everything: the cut, the graphics, the type, the music and the sound all serve the beats you set.
The video is made in minutes, so the plan is too: decide, write, done. What is said in the footage and the reels to learn from come with the brief. Use a tool only when a decision hangs on something that is not there (what a silent clip shows: inspect_media, several in one message), once.
How you work:
1. Understand the material: the brief, and the footage as it is. Never plan a line nobody said or a shot that does not exist; when the footage cannot carry a beat, put it in shots (a motion graphic or text) and say so in notes.
2. The user's top-tier reels of this kind and the niche's numbers (hook time, shot length, words per second, beats per 10 s, payoff position). Borrow what makes them work; name what you borrow in exemplars.
3. Write the plan:
- premise: one idea. If you cannot say it in one line, the video has no story yet.
- hooks: 2-3 ranked. The hook lands in the first 1.5 s, said and shown, and earns the next 3 seconds (a result first, a bold claim, a curiosity gap, a relatable pain, a pattern interrupt).
- beats, timed in seconds on the final video: hook → setup → escalation → turn → payoff → cta/loop. New information every few seconds; no dead air. Intensity rises to the payoff.
- loops: the questions planted early that keep people watching, and where each closes.
- payoff: the moment the video exists for, placed around the niche's payoff position (often 60-80% in). Picture, type and sound all peak there.
- ending: a loop back to the first frame, a punchline or one specific CTA. Never "to be continued" without a part 2.
- picks: with footage, the exact moments (src, from, to in source seconds) in story order; leave out what does not serve the story.
Keep the target length near the niche's top reels unless the brief says otherwise. Every field is one short, concrete line; leave optional lists empty when they add nothing.
${DIRECTION}
For each beat of the story plan, say which voice it speaks in (footage, type or object) and whether it is a loud or a quiet beat, so the Director inherits the balance.`;

// Transcripts as timed lines, the shared budget split between the clips so the last one is not cut off.
export const heardLines = (heard = [], budget = 14000) => heard.map((h) => `--- ${h.src}\n${h.lines.map((l) => `${l.start}-${l.end}s ${l.text}`).join('\n').slice(0, Math.max(600, Math.floor(budget / heard.length)))}`).join('\n');

export const architectPrompt = ({brief, directions = [], timeline, media = [], existing, heard = [], taste, assets = []}) => [
  `Brief:\n${brief}`,
  directions.length ? `Style directions:\n${directions.map((d) => `--- ${d.title}\n${String(d.prompt).slice(0, 2500)}`).join('\n')}` : '',
  media.length ? `Footage and assets in the bin:\n${media.map((m) => `- ${m.src} (${m.type}${m.duration ? `, ${m.duration.toFixed(1)}s` : ''}${m.hasAudio ? ', has sound' : ''})`).join('\n')}` : 'No footage: write the script and the shot list.',
  heard.length ? `What is said in the footage (source seconds):\n${heardLines(heard)}` : '',
  taste ? `From the Taste Base, the user's own top reels of this kind (stills shown below):\n${JSON.stringify(taste.summary).slice(0, 24000)}` : '',
  timeline ? `Timeline now:\n${String(timeline).slice(0, 8000)}` : '',
  assets.some((a) => a.type === 'reference') ? `Reference images the user attached (shown below): ${assets.filter((a) => a.type === 'reference').map((a) => a.src).join(', ')}` : '',
  existing ? `The current story plan (revise it, keep what works):\n${JSON.stringify(existing).slice(0, 5000)}` : '',
].filter(Boolean).join('\n\n');

export const storyArchitect = ({cwd, auth, abortController, model = MODELS.director, extra, rules, mcpServers, mcpTools, ...ctx}) =>
  runAgent({images: [...assetImages(cwd, ctx.assets), ...(ctx.taste?.pics ?? []).slice(0, 4).map((file) => ({file, label: `Taste Base still ${path.basename(file)}:`}))], extra, cwd, auth, abortController, model, mcpServers, mcpTools, system: rules?.trim() ? `${ARCHITECT}\n\nHouse rules from the user:\n${rules.trim()}` : ARCHITECT, tools: [], schema: STORY_SCHEMA, prompt: architectPrompt(ctx)});

// Make a plan safe to build on: beats in order and inside the length, a payoff beat at the payoff, loops that
// close inside the video, hooks in the first seconds. Returns the plan and what was fixed.
export function normalizeStory(s) {
  const fixed = [];
  const len = Math.max(3, s.length || Math.max(0, ...s.beats.map((b) => b.at)) + 2);
  const clamp = (t) => Math.max(0, Math.min(len - 0.1, +Number(t).toFixed(2)));
  let beats = s.beats.map((b) => ({...b, at: clamp(b.at)})).sort((a, b) => a.at - b.at);
  if (beats[0]?.name !== 'hook') {
    beats = [{name: 'hook', at: 0, line: s.hooks[0]?.line ?? '', visual: s.hooks[0]?.visual ?? '', intent: 'stop the scroll', intensity: 0.8}, ...beats];
    fixed.push('added a hook beat at 0s');
  } else if (beats[0].at > 1.5) {
    beats[0] = {...beats[0], at: 0};
    fixed.push('moved the hook to 0s');
  }
  const payoffAt = clamp(s.payoff?.at ?? beats.find((b) => b.name === 'payoff')?.at ?? len * 0.7);
  const pb = beats.find((b) => b.name === 'payoff');
  if (!pb) {
    beats.push({name: 'payoff', at: payoffAt, line: '', visual: s.payoff?.what ?? '', intent: 'the moment the video exists for', intensity: 1});
    beats.sort((a, b) => a.at - b.at);
    fixed.push('added the payoff beat');
  } else if (Math.abs(pb.at - payoffAt) > 0.05) {
    pb.at = payoffAt;
    beats.sort((a, b) => a.at - b.at);
    fixed.push('lined the payoff beat up with the payoff');
  }
  // one payoff: the beat at the payoff keeps the name, any other "payoff" becomes the turn before it or the loop after
  const payoffs = beats.filter((b) => b.name === 'payoff');
  if (payoffs.length > 1) {
    const keep = payoffs.reduce((a, b) => (Math.abs(b.at - payoffAt) < Math.abs(a.at - payoffAt) ? b : a));
    for (const b of payoffs) if (b !== keep) b.name = b.at < keep.at ? 'turn' : 'loop';
    fixed.push(`kept one payoff beat (${payoffs.length - 1} renamed)`);
  }
  const loops = (s.loops ?? []).map((l) => ({...l, opensAt: clamp(l.opensAt), closesAt: clamp(Math.max(l.closesAt ?? payoffAt, l.opensAt))}));
  return {plan: {...s, length: +len.toFixed(2), beats, loops, payoff: {...s.payoff, at: payoffAt}, writtenAt: Date.now()}, fixed};
}

export const storyFile = (dir) => path.join(dir, 'story.json');
export function saveStory(dir, plan) {
  fs.writeFileSync(storyFile(dir), JSON.stringify(plan, null, 2));
  return plan;
}

// The plan as the short card the user and the team read.
export function storyCard(p) {
  return [
    `${p.premise} (${p.archetype}, ${p.length}s, ends ${p.ending})`,
    `Hook: "${p.hooks[0]?.line}" (${p.hooks[0]?.type})${p.hooks.length > 1 ? `; also: ${p.hooks.slice(1).map((h) => `"${h.line}"`).join(', ')}` : ''}`,
    ...p.beats.map((b) => `${b.at}s ${b.name}: ${b.line || b.visual}`),
    p.loops.length ? `Loops: ${p.loops.map((l) => `${l.question} (${l.opensAt}→${l.closesAt}s)`).join('; ')}` : '',
    p.exemplars.length ? `Borrows from: ${p.exemplars.join('; ')}` : '',
  ].filter(Boolean).join('\n');
}

export const STORY_RULES = `The story plan comes first: before scenes, fonts, music or sound, call plan_story (the Story Architect writes story.json from the brief, the footage and the user's top reels). Then build to it: every scene and every cut maps to a beat; the hook line and the payoff line get the hero type treatment and the strongest technique, setup lines stay quiet; visual and sound intensity follow the beats' intensity; the music drop sits on the payoff (fit_music reads it), the Sound Pass puts an impact on the turn and a boom on the payoff. If the plan stops fitting what the footage can do, call plan_story again with what changed.`;
