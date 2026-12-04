// The Taste Base: what an SSS+ reel is, learned from the reels the user collects.
// Every reel becomes a card: measured craft (cuts, pacing, beat sync, drops, words per second), its script, and a
// story card (archetype, hook, timed beats, open loops, payoff, emotional curve, ending) with a fixed vocabulary, so
// cards compare across reels and niches. The Director looks up exemplars and the niche's target numbers before it
// plans, and the Critic measures renders against the same numbers.
// Cards live in ~/Storyforge/library/taste/cards/<id>.json (the source of truth); the downloads are deleted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as P from './project.mjs';
import {analyzeReference} from './breakdown.mjs';
import {transcribe} from './transcribe.mjs';
import {runAgent, MODELS} from './agent.mjs';
import {FONT_GUIDE} from './fonts.mjs';
import {toJpeg, IMAGE_EXT} from './images.mjs';
import {TRANSITIONS} from './timeline.mjs';

export const tasteDir = () => path.join(P.projectsRoot, 'library', 'taste');
const cardsDir = () => path.join(tasteDir(), 'cards');
const thumbsDir = () => path.join(tasteDir(), 'thumbs');

export const ARCHETYPES = ['before-after', 'problem-agitate-solve', 'myth-bust', 'listicle', 'day-in-life', 'transformation', 'reveal', 'tutorial', 'story-time', 'hot-take', 'pov', 'challenge', 'behind-the-scenes', 'comparison', 'showcase', 'other'];
export const HOOKS = ['bold-claim', 'question', 'visual-shock', 'pattern-interrupt', 'result-first', 'relatable-pain', 'curiosity-gap', 'none'];
export const BEATS = ['hook', 'setup', 'escalation', 'turn', 'payoff', 'cta', 'loop'];
export const ENDINGS = ['hard-cut', 'loop-back', 'cta', 'punchline', 'fade', 'cliffhanger'];
// techniques the studio can execute (or wants to learn): the gap between what top reels use and this list is the
// build list
export const TECHNIQUES = ['whip-pan', 'speed-ramp', 'zoom-punch', 'match-cut', 'jump-cut', 'j-cut', 'l-cut', 'beat-flash', 'glitch', 'light-leak', 'film-burn', 'mask-reveal', 'parallax-photo', 'split-screen', 'freeze-frame', 'text-behind-subject', 'kinetic-word-pop', '3d-extrude-text', 'big-caption', 'karaoke-caption', 'lower-third', 'emoji-sticker', 'screen-record', 'product-macro', 'b-roll-montage', 'talking-head', 'pov-handheld', 'drone', 'slow-motion', 'time-lapse', 'reverse', 'color-shift', 'black-and-white', 'vignette', 'grain', 'chromatic-aberration', 'shake', 'riser-into-drop', 'bass-hit-on-cut', 'silence-before-drop', 'whoosh-on-transition', 'meme-insert', 'counter-number', 'progress-bar', 'arrow-callout', 'circle-highlight'];
const TIER_WEIGHT = {S: 3, A: 2, B: 1};

export const idOf = (url) => crypto.createHash('sha1').update(String(url).trim().replace(/[?#].*$/, '').replace(/\/$/, '')).digest('hex').slice(0, 12);

// Reel links in anything: a pasted list, Instagram's "Download your information" JSON or HTML, a text file.
export function parseLinks(text) {
  const out = new Set();
  const re = /https?:\/\/(?:www\.)?(?:instagram\.com\/(?:[\w.]+\/)?(?:reel|reels|p|tv)\/[\w-]+|tiktok\.com\/@[\w.-]+\/video\/\d+|(?:youtube\.com\/shorts\/|youtu\.be\/)[\w-]+)/gi;
  for (const m of String(text).replace(/\\+\//g, '/').matchAll(re)) {
    // one spelling per Instagram post: www, no username, reels → reel
    const ig = m[0].match(/instagram\.com\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]+)/i);
    out.add(ig ? `https://www.instagram.com/${ig[1].replace(/^reels$/i, 'reel').toLowerCase()}/${ig[2]}` : m[0].replace(/^http:/, 'https:'));
  }
  return [...out];
}

export function readCards() {
  if (!fs.existsSync(cardsDir())) return [];
  return fs.readdirSync(cardsDir()).filter((f) => f.endsWith('.json') && !f.startsWith('_')).map((f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(cardsDir(), f), 'utf8'));
    } catch {
      return null;
    }
  }).filter(Boolean);
}
export const readCard = (id) => readCards().find((c) => c.id === id) ?? null;
export function saveCard(card) {
  fs.mkdirSync(cardsDir(), {recursive: true});
  fs.writeFileSync(path.join(cardsDir(), `${card.id}.json`), JSON.stringify(card, null, 2));
  return card;
}
export function setTier(id, tier) {
  const c = readCard(id);
  if (!c) throw new Error(`No reel ${id} in the Taste Base`);
  if (tier != null && !TIER_WEIGHT[tier]) throw new Error('Tier is S, A or B');
  return saveCard({...c, tier: tier ?? null});
}
export function removeCard(id) {
  fs.rmSync(path.join(thumbsDir(), path.basename(id)), {recursive: true, force: true});
  fs.rmSync(path.join(cardsDir(), `${id}.json`), {force: true});
  fs.rmSync(path.join(thumbsDir(), `${id}.jpg`), {force: true});
}

// ---- measured craft (no model) ----
// the transcriber names a word "word"; older callers used "text"
const wordText = (w) => String(w?.text ?? w?.word ?? '');
export const asWords = (words = []) => words.map((w) => ({...w, text: wordText(w)})).filter((w) => w.text.trim());

export function measuredOf(meta, all = []) {
  const words = asWords(all);
  const dur = meta.duration;
  const spoken = words.filter((w) => w.text?.trim());
  return {
    duration: +dur.toFixed(2),
    cuts: meta.cuts.length,
    avgShot: meta.avgShot,
    cutsPerSec: +(meta.cuts.length / Math.max(1, dur)).toFixed(2),
    hookFirstCut: meta.cuts[0] ?? null,
    onBeatPct: meta.onBeat.of ? Math.round((meta.onBeat.count / meta.onBeat.of) * 100) : null,
    bpm: meta.audio.bpm,
    drops: meta.audio.drops,
    flashes: meta.flashes.length,
    wordsPerSec: spoken.length ? +(spoken.length / Math.max(1, dur)).toFixed(2) : 0,
    firstWordAt: spoken[0]?.start ?? null,
    aspect: meta.width && meta.height ? (meta.height > meta.width ? '9:16' : meta.height === meta.width ? '1:1' : '16:9') : null,
  };
}

// the script with timings, compact: one line per sentence-ish
export function scriptOf(all = []) {
  const words = asWords(all);
  const lines = [];
  let cur = [];
  for (const [i, w] of words.entries()) {
    cur.push(w);
    const next = words[i + 1];
    if (!next || cur.length >= 12 || /[.!?]$/.test(w.text) || next.start - w.end > 0.6) (lines.push({at: +cur[0].start.toFixed(2), text: cur.map((x) => x.text).join(' ').trim()}), (cur = []));
  }
  return lines;
}

// ---- the story + craft card, by a model looking at the frames, the script and the numbers ----
const ANALYST = `You are a senior short-form editor and story analyst. You study one reel the user saved as an example of top-tier (SSS+) work and write its card for a knowledge base the studio's Director plans from.
Be concrete and measurable: times in seconds, the exact hook line, what is on screen at each beat. Use only the given vocabularies for archetype, hook type, beat names, ending and techniques. Read every frame file before writing.
Story is the spine: say what the one idea is, how the hook earns the next 3 seconds, which questions keep people watching (open loops) and where they close, where the payoff lands and whether picture and sound peak with it.
Craft serves the story: link each technique, text treatment and sound to the beat it serves.`;

const str = {type: 'string'};
const num = {type: 'number'};
export const CARD_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'niche', 'summary', 'story', 'craft', 'links', 'whyItWorks', 'tierGuess'],
  properties: {
    title: {type: 'string', description: 'Short name, 2-6 words'},
    niche: {type: 'string', description: 'One or two words: fitness, tech, food, finance, fashion, real-estate, motivation, education, travel, comedy, beauty, gaming, business, music, other'},
    summary: {type: 'string', description: 'One sentence: what it is and how it feels'},
    story: {
      type: 'object', additionalProperties: false,
      required: ['archetype', 'premise', 'hook', 'beats', 'loops', 'payoff', 'emotion', 'ending', 'density'],
      properties: {
        archetype: {type: 'string', enum: ARCHETYPES},
        premise: {type: 'string', description: 'The one idea the reel sells, one line'},
        hook: {type: 'object', additionalProperties: false, required: ['type', 'line', 'at', 'mode', 'visual'], properties: {type: {type: 'string', enum: HOOKS}, line: str, at: num, mode: {type: 'string', enum: ['said', 'shown', 'both', 'visual-only']}, visual: str}},
        beats: {type: 'array', maxItems: 12, items: {type: 'object', additionalProperties: false, required: ['name', 'at', 'line', 'visual', 'intent'], properties: {name: {type: 'string', enum: BEATS}, at: num, line: str, visual: str, intent: str}}},
        loops: {type: 'array', maxItems: 6, items: {type: 'object', additionalProperties: false, required: ['question', 'opensAt', 'closesAt'], properties: {question: str, opensAt: num, closesAt: {type: ['number', 'null']}}}},
        payoff: {type: 'object', additionalProperties: false, required: ['what', 'at', 'pictureAndSoundPeak'], properties: {what: str, at: num, pictureAndSoundPeak: {type: 'boolean'}}},
        emotion: {type: 'array', maxItems: 12, description: 'The emotional curve, a point every few seconds', items: {type: 'object', additionalProperties: false, required: ['at', 'intensity', 'feeling'], properties: {at: num, intensity: {type: 'number', minimum: 0, maximum: 1}, feeling: str}}},
        ending: {type: 'string', enum: ENDINGS},
        density: {type: 'string', description: 'New information per few seconds, dead air, in a few words'},
      },
    },
    craft: {
      type: 'object', additionalProperties: false,
      required: ['techniques', 'typography', 'motion', 'color', 'palette', 'sound'],
      properties: {
        techniques: {type: 'array', maxItems: 14, items: {type: 'string', enum: TECHNIQUES}},
        typography: str, motion: str, color: str,
        palette: {type: 'array', maxItems: 6, items: {type: 'string', pattern: '^#[0-9A-Fa-f]{6}$'}},
        sound: {type: 'object', additionalProperties: false, required: ['music', 'sfx', 'voice'], properties: {music: str, sfx: str, voice: str}},
      },
    },
    links: {type: 'array', maxItems: 12, description: 'Which craft sits on which story beat', items: {type: 'object', additionalProperties: false, required: ['beat', 'at', 'technique', 'sound'], properties: {beat: {type: 'string', enum: BEATS}, at: num, technique: str, sound: str}}},
    whyItWorks: {type: 'string', description: '2-3 sentences: the device that makes people stay and save it'},
    tierGuess: {type: 'string', enum: ['S', 'A', 'B']},
  },
};

export const analystPrompt = ({url, meta, measured, script, frames, note}) => [
  `Reel: ${url ?? 'a video file'}. ${meta.width}x${meta.height}, ${measured.duration}s.`,
  `Measured: ${measured.cuts} cuts (avg shot ${measured.avgShot}s, first cut at ${measured.hookFirstCut ?? 'none'}s), cuts at ${meta.cuts.slice(0, 40).join(', ') || 'none'}; ${measured.onBeatPct ?? '?'}% of cuts on a beat; ${measured.bpm ?? '?'} BPM; drops at ${measured.drops.join(', ') || 'none'}s; ${measured.flashes} flashes; ${measured.wordsPerSec} words/s, first word at ${measured.firstWordAt ?? 'none'}s.`,
  meta.post ? `What the post says: ${JSON.stringify(meta.post).slice(0, 1500)}` : '',
  script.length ? `Script (spoken, with start times):\n${script.map((l) => `${l.at}s ${l.text}`).join('\n').slice(0, 6000)}` : 'No speech.',
  `Frames, in order (Read every one; on-screen text counts as script):\n${frames.map((f, i) => `${i + 1}. ${f.file} (at ${f.at}s${f.why ? `, ${f.why}` : ''})`).join('\n')}`,
  note ? `The user's note on this reel: ${note}` : '',
].filter(Boolean).join('\n\n');

// One reel → one card. Steps report through say(). The download and frames are removed afterwards.
export async function studyReel({url, file, tier = null, note, auth, model = MODELS.reviewer, say = () => {}, abortController, drive, cookiesFrom}) {
  const id = idOf(url ?? file);
  const work = path.join(tasteDir(), 'work');
  fs.mkdirSync(path.join(work, 'public'), {recursive: true});
  say(url ? `Downloading ${url}` : `Reading ${path.basename(file)}`);
  const src = file ?? (await P.fetchReference(work, url, {cookiesFrom}));
  const local = `ref-${id}${path.extname(src) || '.mp4'}`;
  const pub = path.join(work, 'public', local);
  fs.copyFileSync(src, pub);
  try {
    const meta = await analyzeReference(work, src, {say});
    let words = [];
    if (meta.hasAudio) {
      say('Transcribing');
      words = (await transcribe(work, local).catch(() => ({words: []}))).words ?? [];
    }
    const measured = measuredOf(meta, words);
    const script = scriptOf(words);
    say(`Reading the story from ${meta.frames.length} frames`);
    const stream = runAgent({cwd: work, auth, model, system: ANALYST, tools: ['Read'], schema: CARD_SCHEMA, abortController, prompt: analystPrompt({url, meta, measured, script, frames: meta.frames, note})});
    const r = await (drive ?? drainDone)(stream);
    const o = r.output;
    if (!o?.story) throw new Error('The analyst returned no card');
    fs.mkdirSync(thumbsDir(), {recursive: true});
    const mid = meta.frames[Math.min(meta.frames.length - 1, Math.floor(meta.frames.length / 3))].file;
    fs.copyFileSync(mid, path.join(thumbsDir(), `${id}.jpg`));
    say('Saving the screenshots at each beat');
    const frames = await saveFrames(src, id, frameMoments(o, measured));
    // the craft pass must not cost the card: a reel whose moves could not be read still gets its story
    const craft = await studyCraft({video: src, id, card: o, meta, measured, script, auth, model, say, abortController, drive}).catch((err) => (say(`The craft pass failed: ${String(err.message).slice(0, 120)}`), null));
    return saveCard({id, url: url ?? null, file: file ? path.basename(file) : null, addedAt: Date.now(), tier: tier ?? null, note: note ?? null, creator: meta.post?.uploader ?? null, ...o, ...(craft ?? {}), measured, frames, script: script.slice(0, 80)});
  } finally {
    if (!file) P.dropReference(work, src);
    fs.rmSync(pub, {force: true});
    fs.rmSync(path.join(work, '.cache', 'refs', path.basename(src).replace(/\W+/g, '_')), {recursive: true, force: true});
  }
}

// The moments worth a screenshot: the hook, every story beat, the payoff, the craft links and the music drops,
// at least 0.4 s apart (story moments win over drops), at most 12. Pure, so it is tested without video.
export function frameMoments(card, measured = {}) {
  const dur = measured.duration ?? Infinity;
  const want = [];
  if (card.story?.hook) want.push({at: card.story.hook.at ?? 0, label: `hook: ${card.story.hook.line ?? ''}`, rank: 0});
  for (const b of card.story?.beats ?? []) want.push({at: b.at, label: `${b.name}: ${b.line || b.visual || ''}`, rank: 1});
  if (card.story?.payoff) want.push({at: card.story.payoff.at, label: `payoff: ${card.story.payoff.what ?? ''}`, rank: 0});
  for (const l of card.links ?? []) want.push({at: l.at, label: `${l.beat}: ${l.technique}`, rank: 2});
  for (const d of measured.drops ?? []) want.push({at: d + 0.1, label: 'music drop', rank: 3});
  const out = [];
  for (const m of want.filter((x) => Number.isFinite(x.at) && x.at >= 0 && x.at < dur).sort((a, b) => a.rank - b.rank || a.at - b.at)) {
    if (out.length >= 12) break;
    if (out.some((x) => Math.abs(x.at - m.at) < 0.4)) continue;
    out.push({at: +Math.min(m.at + 0.05, Math.max(0, dur - 0.1)).toFixed(2), label: m.label.slice(0, 120)});
  }
  return out.sort((a, b) => a.at - b.at);
}

// one 720px screenshot per moment, in thumbs/<id>/; returns the moments that produced a file
async function saveFrames(video, id, moments) {
  const dir = path.join(thumbsDir(), id);
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  const out = [];
  for (const [i, m] of moments.entries()) {
    const name = `${String(i).padStart(2, '0')}-${m.at.toFixed(2)}s.jpg`;
    await P.ff('ffmpeg', ['-v', 'error', '-y', '-ss', m.at.toFixed(3), '-i', video, '-frames:v', '1', '-vf', 'scale=720:-2', '-q:v', '3', path.join(dir, name)]).catch(() => {});
    if (fs.existsSync(path.join(dir, name))) out.push({...m, file: name});
  }
  return out;
}
export const frameFile = (id, name) => path.join(thumbsDir(), path.basename(id), path.basename(name));

async function drainDone(stream) {
  for await (const e of stream) {
    if (e.type === 'done') return e;
    if (e.type === 'error') throw new Error(e.text);
  }
  throw new Error('The analyst ended without a result');
}

// Many reels, one at a time (downloads are rate limited by the platforms). Already-studied links are skipped;
// failures are kept in _failed.json with the reason so a retry can pick them up.
export async function ingest(urls, {tier, note, auth, model, onEvent = () => {}, abortController, cookiesFrom, force = false, study = studyReel} = {}) {
  const signal = abortController?.signal;
  const have = new Set(readCards().map((c) => c.id));
  const failedFile = path.join(cardsDir(), '_failed.json');
  const failed = (() => {
    try {
      return JSON.parse(fs.readFileSync(failedFile, 'utf8'));
    } catch {
      return {};
    }
  })();
  const todo = [...new Set(urls)].filter((u) => force || !have.has(idOf(u)));
  const done = [];
  for (const [i, url] of todo.entries()) {
    if (signal?.aborted) break;
    onEvent({type: 'start', url, index: i, total: todo.length});
    try {
      // a re-study keeps the user's own rating and note
      const old = readCard(idOf(url));
      const card = await study({url, tier: old?.tier ?? tier, note: old?.note ?? note, auth, model, abortController, cookiesFrom, say: (text) => onEvent({type: 'step', url, text})});
      delete failed[idOf(url)];
      done.push(card.id);
      onEvent({type: 'done', url, id: card.id, title: card.title});
    } catch (err) {
      failed[idOf(url)] = {url, error: String(err.message).slice(0, 300), at: Date.now()};
      onEvent({type: 'error', url, text: err.message});
    }
    fs.mkdirSync(cardsDir(), {recursive: true});
    fs.writeFileSync(failedFile, JSON.stringify(failed, null, 2));
  }
  return {studied: done, skipped: urls.length - todo.length, failed: Object.values(failed)};
}

// ---- the craft pass: every move in the reel, at the level a builder can copy ----
// The story card says what the reel is. This pass says how it is made, move by move: each transition, each piece of
// type and how it behaves, each effect on the person or the picture, each object and infographic, each camera move.
// It reads strips (six frames across a fraction of a second, side by side), because a move only shows over time.
// Every move is matched to what the studio can already build, or marked as a gap: the list of gaps across the base
// is what the studio still has to learn.
export const MOVE_KINDS = ['transition', 'type', 'text-effect', 'caption', 'subject-effect', 'picture-effect', 'camera', 'object', 'infographic', 'media-play', 'layout', 'background', 'color', 'sound-sync'];
export const CAPABILITIES = `What the studio can build today (name these exactly in "build"):
- Transitions between clips: ${TRANSITIONS.filter((t) => !t.startsWith('shader:')).join(', ')}; shader transitions: ${TRANSITIONS.filter((t) => t.startsWith('shader:')).map((t) => t.slice(7)).join(', ')}; a designed one-off transition scene (block ShapeTransition: iris, tear, shape wipe, card flip built from the two real pictures).
- The person (a cut-out of the speaker made on demand): type or a 3D word behind them (text behind subject, block Word3D), words orbiting them (SubjectRing), a glowing outline with rays (main_character_aura), the speaker as a silhouette of pure glowing light in the real room, or as flat ink on a designed plate (blank_frames with glow / room keep), a matte studio backdrop or a canvas of glowing grid lines behind them (matte_background: seamless, flat, spot, room, grid), impact frames on the room while they stay natural (impact_frames: mono, invert, tint, punch), blank frames, a light streak, a glow ring.
- Camera on footage: keyframes (zoom, slide, turn, blur, opacity with easing), punch-in, speed ramps, slow_pan (real slow motion with a steady camera slide across the shot), follow_subject (the camera tracks the person through the shot, optionally in eased slow motion), gaze_camera (the camera follows where the speaker looks), shake.
- Type in scenes: masked line reveals, word-by-word and letter pops with wobble (sf.pop, PopWords), sticker outline type, solid 3D extruded type (sf.extrude, Text3D chrome/gold/candy/ice), footage inside huge letters (FootageInType), words that flow along a curve past the speaker with depth blur (sf.flow, WordFlow), type that racks into focus (sf.focus), lit type with a bloom (sf.glow, GlowType), type-on with a cursor (sf.typeOn), counters, highlights, strike-through, any font from the font list with italic serif accents.
- Captions: pop, karaoke, boxed, stack, minimal, editorial (small clean sans with the key word in italic serif), keyword (small light connector words above one heavy key word); glow, focus-in, colour, position, font.
- Objects and infographics (HTML scenes): cards, notifications, buttons pressed by a pointer, switches, chat bubbles, search fields, meters, a detailed product screen sharing the frame with the speaker (ScreenInfo), bar charts, stats, checklists, split screens, lower thirds, phone and browser frames, icons, drawn arrows and circles, HUD brackets and mono read-outs, timelines.
- Picture: fifteen colour grades with exposure, warmth, tint, fade and split-toning, per video or per clip; grain, vignette; picture-in-picture, split and tiled frames; generated images and b-roll.
- Sound: music placed with drops on given seconds, sound effects on cuts and hits, ducking.`;

const CRAFT_ANALYST = `You are a senior motion designer and editor taking a reel apart so another designer can rebuild every move in it. The user saved this reel as top-tier work; they care about the intricacies: the small, specific things that make it feel made by hand.
You are given strips: each strip is six frames, left to right, across a fraction of a second, so you can see how things move. Read every strip file before writing.
List every distinct move you can see, not a summary. A move is one specific thing: one transition, one way a word arrives, one effect on the person, one object that appears and is used, one camera move, one layout. For each:
- what: exactly what is on screen and what changes across the strip, frame by frame, as a designer would brief it (positions in the frame, sizes relative to the frame, colours, what is in front of and behind the person).
- how: how it is made: the layers, the timing in seconds or frames, the easing feel (snaps, glides, overshoots, holds), what it is synced to.
- For type: the face class (neutral grotesque, condensed caps, high-contrast italic serif, mono, script, chunky display), weight, case, size relative to the frame width, where it sits, its colour, and how it changes from word to word. Name the closest font from the font list.
- build: how to rebuild it in the studio, naming the transitions, effects, helpers, blocks and tools from the capability list. If the studio cannot do it or cannot do it well, set gap to what is missing in one line; otherwise gap is null.
- signature: true for the few moves that make this reel memorable, the ones worth stealing first.
Do not skip small things: a cursor blink, a word in a different face, tracking marks on a face, a silhouette, a line that draws, a shadow, a sticker tilt, a number that counts, a frame inside a frame.
Then describe the type system of the whole reel, and how playful it is and where the playfulness comes from.`;

export const CRAFT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['moves', 'type', 'playfulness'],
  properties: {
    moves: {type: 'array', maxItems: 40, items: {type: 'object', additionalProperties: false, required: ['at', 'kind', 'name', 'what', 'how', 'build', 'gap', 'signature', 'strip'], properties: {
      at: num, dur: num, kind: {type: 'string', enum: MOVE_KINDS}, name: {type: 'string', description: '2-5 words a designer would call it'},
      what: str, how: str, build: str, gap: {type: ['string', 'null']}, signature: {type: 'boolean'},
      strip: {type: 'number', description: 'The number of the strip that shows it best'},
    }}},
    type: {type: 'object', additionalProperties: false, required: ['faces', 'rules'], properties: {
      faces: {type: 'array', maxItems: 6, items: {type: 'object', additionalProperties: false, required: ['role', 'look', 'closest'], properties: {role: {type: 'string', description: 'captions, key word, hook, label, title, quote…'}, look: str, closest: {type: 'string', description: 'The closest font from the font list'}}}},
      rules: {type: 'string', description: 'How type is sized, placed, coloured and changed from word to word in this reel'},
    }},
    playfulness: {type: 'string', description: 'How playful it is and what carries it, in two sentences'},
  },
};

// Which strips to cut from the reel: one across every cut (to see the transition), then the whole reel in steps (to
// see type, objects and effects arrive). Each strip is six frames over `span` seconds. Pure, so it is tested.
export function stripMoments({duration = 0, cuts = []} = {}, {maxCuts = 16, maxSteps = 30} = {}) {
  const out = [];
  const pick = cuts.length <= maxCuts ? cuts : Array.from({length: maxCuts}, (_, i) => cuts[Math.round(i * (cuts.length - 1) / (maxCuts - 1))]);
  for (const c of [...new Set(pick)]) {
    const at = Math.max(0, c - 0.25);
    if (at + 0.5 <= duration) out.push({at: +at.toFixed(2), span: 0.5, why: `across the cut at ${c}s`});
  }
  const step = Math.max(1, duration / maxSteps);
  for (let t = 0; t + 0.4 < duration; t += step) out.push({at: +t.toFixed(2), span: +Math.min(step, 1.5, duration - t).toFixed(2), why: `${t.toFixed(1)}s to ${(t + Math.min(step, 1.5)).toFixed(1)}s`});
  return out.sort((a, b) => a.at - b.at);
}

async function saveStrips(video, id, moments) {
  const dir = path.join(thumbsDir(), id, 'strips');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  const out = [];
  for (const [i, m] of moments.entries()) {
    const name = `${String(i + 1).padStart(2, '0')}-${m.at.toFixed(2)}s.jpg`;
    await P.ff('ffmpeg', ['-v', 'error', '-y', '-ss', m.at.toFixed(3), '-t', (m.span + 0.05).toFixed(3), '-i', video, '-vf', `fps=${(6 / m.span).toFixed(3)},scale=216:-2,tile=6x1`, '-frames:v', '1', '-q:v', '4', path.join(dir, name)]).catch(() => {});
    if (fs.existsSync(path.join(dir, name))) out.push({...m, file: name});
  }
  return out;
}
export const stripFile = (id, name) => path.join(thumbsDir(), path.basename(id), 'strips', path.basename(name));

export const craftPrompt = ({card, measured, script, strips, dir}) => [
  `Reel "${card.title}": ${card.summary} ${measured.duration}s, ${measured.cuts} cuts.`,
  CAPABILITIES,
  FONT_GUIDE,
  script.length ? `Spoken, with start times:\n${script.map((l) => `${l.at}s ${l.text}`).join('\n').slice(0, 3000)}` : 'No speech.',
  `Strips, in order (Read every one; each is six frames left to right):\n${strips.map((f, i) => `${i + 1}. ${path.join(dir, f.file)} (from ${f.at}s over ${f.span}s, ${f.why})`).join('\n')}`,
].join('\n\n');

// The craft pass on one reel whose video is still on disk. Returns {moves, type, playfulness, strips}.
export async function studyCraft({video, id, card, meta, measured, script, auth, model = MODELS.reviewer, say = () => {}, abortController, drive}) {
  say('Cutting strips across every cut and through the reel');
  const strips = await saveStrips(video, id, stripMoments({duration: measured.duration, cuts: meta.cuts ?? []}));
  if (!strips.length) return null;
  say(`Taking the craft apart, move by move, from ${strips.length} strips`);
  const dir = path.join(thumbsDir(), id, 'strips');
  const stream = runAgent({cwd: dir, auth, model, system: CRAFT_ANALYST, tools: ['Read'], schema: CRAFT_SCHEMA, abortController, prompt: craftPrompt({card, measured, script, strips, dir})});
  const o = (await (drive ?? drainDone)(stream)).output;
  if (!o?.moves) return null;
  const moves = o.moves.map((m) => ({...m, strip: strips[Math.round(m.strip) - 1]?.file ?? null})).sort((a, b) => a.at - b.at);
  // keep only the strips a move points at: the rest were for reading
  const keep = new Set(moves.map((m) => m.strip).filter(Boolean));
  for (const f of strips) if (!keep.has(f.file)) fs.rmSync(path.join(dir, f.file), {force: true});
  return {moves, type: o.type, playfulness: o.playfulness};
}

// ---- reading the moves back ----
const moveText = (m) => [m.kind, m.name, m.what, m.how, m.build].join(' ');
// the moves across the base that match a brief (and a kind), signature moves and higher tiers first
export function lookupMoves(all, {query = '', kind, k = 8, gapsToo = false} = {}) {
  const q = toks(query);
  const out = [];
  for (const c of reelsOf(all)) for (const m of c.moves ?? []) {
    if (kind && m.kind !== kind) continue;
    if (m.gap && !gapsToo) continue;
    const t = toks(moveText(m));
    let s = 0;
    for (const w of q) if (t.has(w)) s += 1;
    if (q.size && !s) continue;
    out.push({s: (s + (m.signature ? 1.5 : 0) + 0.5) * weightOf(c), m, c});
  }
  out.sort((a, b) => b.s - a.s);
  const per = new Map();
  return out.filter(({c}) => (per.set(c.id, (per.get(c.id) ?? 0) + 1), per.get(c.id) <= 3)).slice(0, k).map(({m, c}) => compactMove(m, c));
}
export const compactMove = (m, c) => {
  const file = m.strip ? stripFile(c.id, m.strip) : null;
  return {reel: c.title, at: m.at, kind: m.kind, name: m.name, what: m.what, how: m.how, build: m.build, ...(m.gap && {gap: m.gap}), ...(m.signature && {signature: true}), strip: file && fs.existsSync(file) ? file : null};
};
// what the saved reels do that the studio cannot build yet, most wanted first
export function gapsOf(all) {
  const out = [];
  for (const c of reelsOf(all)) for (const m of c.moves ?? []) if (m.gap) out.push({reel: c.title, at: m.at, kind: m.kind, name: m.name, gap: m.gap, what: m.what, weight: weightOf(c) + (m.signature ? 1 : 0)});
  return out.sort((a, b) => b.weight - a.weight);
}
// the type of the whole base: which faces the saved reels use for which job, and their rules. This is what the
// font choice of a new video starts from, and it changes as reels are added.
export function typeProfile(all) {
  const faces = new Map();
  const rules = [];
  for (const c of reelsOf(all)) {
    for (const f of c.type?.faces ?? []) {
      const key = `${String(f.role).toLowerCase()}: ${f.closest}`;
      faces.set(key, (faces.get(key) ?? 0) + weightOf(c));
    }
    if (c.type?.rules) rules.push({reel: c.title, rules: c.type.rules, w: weightOf(c)});
  }
  return {faces: [...faces].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${k} (${n})`), rules: rules.sort((a, b) => b.w - a.w).slice(0, 5).map((r) => `${r.reel}: ${r.rules}`)};
}
// how often each kind of move appears per reel: the mix a new video should aim for
export function moveMix(all) {
  const reels = reelsOf(all).filter((c) => c.moves?.length);
  if (!reels.length) return null;
  const mix = {};
  for (const c of reels) for (const m of c.moves) mix[m.kind] = (mix[m.kind] ?? 0) + 1;
  return Object.fromEntries(Object.entries(mix).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, +(n / reels.length).toFixed(1)]));
}

// ---- what top reels in a niche measure: the numbers the Director aims for and the Critic checks ----
const median = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return +(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2).toFixed(2);
};
const weightOf = (c) => TIER_WEIGHT[c.tier ?? c.tierGuess] ?? 1;

export const reelsOf = (cards) => cards.filter((c) => c.type !== 'image');
export const stylesOf = (cards) => cards.filter((c) => c.type === 'image');

export function nicheTargets(all, niche) {
  const cards = reelsOf(all);
  const pool = niche ? cards.filter((c) => (c.niche ?? '').toLowerCase() === niche.toLowerCase()) : cards;
  // tier-weighted: an S reel counts three times
  const w = pool.flatMap((c) => Array(weightOf(c)).fill(c));
  const count = (f) => {
    const m = new Map();
    for (const c of w) for (const k of [f(c)].flat().filter(Boolean)) m.set(k, (m.get(k) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => ({[k]: Math.round((n / Math.max(1, w.length)) * 100)}));
  };
  const payPos = (c) => (c.story?.payoff?.at != null && c.measured?.duration ? c.story.payoff.at / c.measured.duration : null);
  return {
    niche: niche ?? 'all',
    reels: pool.length,
    duration: median(w.map((c) => c.measured?.duration)),
    avgShot: median(w.map((c) => c.measured?.avgShot)),
    hookFirstCut: median(w.map((c) => c.measured?.hookFirstCut)),
    hookAt: median(w.map((c) => c.story?.hook?.at)),
    onBeatPct: median(w.map((c) => c.measured?.onBeatPct)),
    wordsPerSec: median(w.map((c) => c.measured?.wordsPerSec)),
    beatsPer10s: median(w.map((c) => (c.story?.beats?.length && c.measured?.duration ? (c.story.beats.length / c.measured.duration) * 10 : null))),
    payoffPosition: median(w.map(payPos)),
    archetypes: count((c) => c.story?.archetype),
    hooks: count((c) => c.story?.hook?.type),
    endings: count((c) => c.story?.ending),
    techniques: count((c) => c.craft?.techniques ?? []),
  };
}

// ---- lookup: exemplars for a brief (keywords now; embeddings can replace the scorer without changing callers) ----
const toks = (s) => new Set((String(s ?? '').toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? []));
const cardText = (c) => [c.title, c.niche, c.summary, c.note, c.story?.archetype, c.story?.premise, c.story?.hook?.type, c.story?.hook?.line, c.whyItWorks, c.craft?.typography, c.craft?.motion, c.craft?.color, c.craft?.sound?.music, ...(c.craft?.techniques ?? []), ...(c.script ?? []).slice(0, 12).map((l) => l.text)].join(' ');

export function lookup(all, {query, niche, archetype, k = 5} = {}) {
  const cards = reelsOf(all);
  const q = toks(query);
  const scored = cards.map((c) => {
    const t = toks(cardText(c));
    let s = 0;
    for (const w of q) if (t.has(w)) s += 1;
    if (niche && (c.niche ?? '').toLowerCase() === niche.toLowerCase()) s += 3;
    if (archetype && c.story?.archetype === archetype) s += 3;
    return {c, s: (s + 0.5) * weightOf(c)};
  }).filter((x) => x.s > 0.5 * weightOf(x.c) || !q.size);
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, k).map(({c}) => compact(c));
}

// what travels into an agent's context: the story spine and the numbers, not the whole card
export const compact = (c) => ({
  id: c.id, title: c.title, url: c.url, tier: c.tier ?? `${c.tierGuess}?`, niche: c.niche, summary: c.summary,
  story: c.story && {archetype: c.story.archetype, premise: c.story.premise, hook: c.story.hook, beats: c.story.beats?.map((b) => `${b.at}s ${b.name}: ${b.line || b.visual}`), loops: c.story.loops?.map((l) => `${l.question} (${l.opensAt}s→${l.closesAt ?? 'open'}s)`), payoff: c.story.payoff, ending: c.story.ending},
  craft: c.craft && {techniques: c.craft.techniques, typography: c.craft.typography, motion: c.craft.motion, sound: c.craft.sound},
  links: c.links?.map((l) => `${l.beat}@${l.at}s: ${l.technique}${l.sound ? ` + ${l.sound}` : ''}`),
  measured: c.measured && {duration: c.measured.duration, avgShot: c.measured.avgShot, hookFirstCut: c.measured.hookFirstCut, onBeatPct: c.measured.onBeatPct, wordsPerSec: c.measured.wordsPerSec},
  whyItWorks: c.whyItWorks,
  moves: (c.moves ?? []).filter((m) => m.signature && !m.gap).slice(0, 6).map((m) => `${m.at}s ${m.kind} "${m.name}": ${m.what} Build: ${m.build}`.slice(0, 420)),
  type: c.type?.rules,
  thumb: fs.existsSync(path.join(thumbsDir(), `${c.id}.jpg`)) ? path.join(thumbsDir(), `${c.id}.jpg`) : null,
  frames: (c.frames ?? []).map((f) => ({at: f.at, label: f.label, file: frameFile(c.id, f.file)})).filter((f) => fs.existsSync(f.file)),
});

// ---- reference images for the Builder of one scene ----
// Builders write the scenes but never call taste_lookup, so the frames come to them here. In order: any Taste Base
// image a brief names by path, one matching style reference, then the frames (closest to this brief) of the reels
// the story plan borrows from, or of the reels that match the brief when the plan names none. Pure: files are
// checked by compact().
export function refsFor(all, {brief = '', style = '', exemplars = [], k = 3} = {}) {
  const text = `${brief}\n${style}`;
  const reels = reelsOf(all).map((c) => ({c, k: compact(c)}));
  const out = [];
  const add = (file, label) => file && out.length < k && !out.some((x) => x.file === file) && out.push({file, label});
  const frameLabel = (c, f) => `Reference from "${c.title}" at ${f.at}s (${f.label}).${c.craft?.typography ? ` Type: ${c.craft.typography}` : ''}${c.craft?.motion ? ` Motion: ${c.craft.motion}` : ''}`.slice(0, 700);
  const styleLabel = (s) => `Style reference "${s.title}"${s.kind ? ` (${s.kind})` : ''}.${s.recipe ? ` Rebuild: ${[s.recipe].flat().join(' ')}` : ''}`.slice(0, 700);
  // 1. named by path in the brief or the style guide
  for (const {c, k: card} of reels) for (const f of card.frames) if (text.includes(f.file) || text.includes(path.basename(f.file)) && text.includes(c.id)) add(f.file, frameLabel(c, f));
  for (const s of stylesOf(all).map(compactStyle)) if (s.image && text.includes(s.image)) add(s.image, styleLabel(s));
  // 2. one style reference that matches the brief
  const q = toks(brief);
  if (q.size) for (const s of lookupStyles(all, {query: brief, k: 1})) add(s.image, styleLabel(s));
  // 2b. the one move in the base closest to this scene, as a strip (six frames across the move) with its recipe
  if (q.size) for (const m of lookupMoves(all, {query: brief, k: 1})) if (m.strip) add(m.strip, `Move from "${m.reel}" at ${m.at}s, six frames left to right: ${m.name}. ${m.what} How: ${m.how} Build: ${m.build}`.slice(0, 900));
  // 3. frames of the reels the plan borrows from, else of the reels that match the brief
  const noteOf = (c) => exemplars.find((e) => String(e).toLowerCase().includes(String(c.title).toLowerCase()));
  const named = reels.filter(({c}) => noteOf(c));
  const ids = named.length ? null : new Set(lookup(all, {query: brief, k: 2}).map((x) => x.id));
  const pool = named.length ? named : q.size ? reels.filter(({c}) => ids.has(c.id)) : [];
  // words every reel shares ("AI", "text") say nothing: a word counts less the more reels and frames use it
  const cardToks = (c) => toks([noteOf(c), c.craft?.typography, c.craft?.motion, ...(c.craft?.techniques ?? [])].join(' '));
  const df = new Map();
  for (const {c} of pool) for (const w of cardToks(c)) df.set(w, (df.get(w) ?? 0) + 1);
  const hit = (set) => {
    let s = 0;
    for (const w of set) if (q.has(w)) s += 1 / (df.get(w) ?? 1);
    return s;
  };
  const scored = pool.flatMap(({c, k: card}, i) => {
    // a reel the brief names outright comes first; then the reel whose borrowed craft matches this scene
    const fit = (brief.toLowerCase().includes(String(c.title).toLowerCase()) ? 10 : 0) + hit(cardToks(c));
    // within a reel the hook and payoff frames show it at its best. A frame's label is mostly the reference's own
    // spoken line, which says little about this scene, so it only breaks ties.
    return card.frames.map((f) => ({c, f, s: fit + 0.05 * hit(toks(f.label)) + (/^payoff/.test(f.label) ? 0.2 : /^hook/.test(f.label) ? 0.15 : 0) - i * 0.001}));
  }).sort((a, b) => b.s - a.s);
  const per = new Map();
  for (const {c, f} of scored) {
    // one frame per reel, so a scene sees the range the plan borrows from; two when the brief names the reel
    if ((per.get(c.id) ?? 0) >= (brief.toLowerCase().includes(String(c.title).toLowerCase()) ? 2 : 1)) continue;
    if (add(f.file, frameLabel(c, f))) per.set(c.id, (per.get(c.id) ?? 0) + 1);
  }
  return out;
}

export const TASTE_RULES = `The Taste Base (taste_lookup) holds reels the user saved as top-tier examples, and style references (images of the fonts, text treatments and effects they want), each with its story card (archetype, hook, timed beats, open loops, payoff, ending), measured craft and its moves: every transition, piece of type, effect on the person, object, infographic and camera move in it, described so it can be rebuilt, with the tool or block that builds it. The lookup also returns the moves that match the brief (ask again with kind to see more of one kind), the type profile of the whole base (which faces do which job: start the font choice here), and the mix of move kinds per reel. The lookup also lists add-ons (moves the studio already built from these reels as reusable blocks: name one in a scene brief and the Builder is handed it) and canBeBuilt (moves in the reels the studio lacks: create_addon builds one). Plan at the level of moves: for each scene name the move it borrows and pass its what / how / build into the brief; take the intricacies (a cursor blink, a word in another face, tracking marks, a silhouette) and not only the big idea. Before planning a video, look up 3-5 exemplars for the brief and the niche's target numbers (hook time, shot length, words per second, payoff position, beats per 10 s). Story first: pick the archetype and hook from what works in the exemplars, then map every scene to a beat, and say which exemplar each scene borrows from. Builders are shown up to three reference frames per scene automatically: frames of the exemplars the story plan names, picked by the words of the shot brief, plus any Taste Base image whose file path you write in the brief. So name the exemplar and the moment a scene borrows from in its brief. Rebuild an exemplar's techniques with Storyforge's HyperFrames engine: whip-pan → transition shader:whip-pan (or whip), glitch → shader:glitch, light-leak → shader:light-leak, chromatic-aberration → shader:chromatic-split, film-burn → shader:ridged-burn, match-cut / mask-reveal → shader:cross-warp-morph or sf.reveal mask, beat-flash → shader:flash-through-white or impact_frames, zoom-punch → impact frames (punch) or shader:cinematic-zoom, 3d-extrude-text → sf.text3d in a scene or title_3d on the cut, kinetic-word-pop → sf.kinetic / sf.punch, text-behind-subject → text_behind_subject, circle-highlight → sf.scribble circle, arrow-callout → the Callout block, counter-number → sf.counter, progress-bar → sf.progress, split-screen → the SplitScreen block, grain / vignette → set_look, fast camera moves → export with motion blur.`;


// ---- style references: screenshots of an effect, a font, a text treatment, a colour look ----
// Not reels: no story, no numbers. Each is read for what it shows and how to rebuild it in the studio, and the
// image itself travels to the agents that look it up.
export const STYLE_KINDS = ['typography', 'text-effect', 'effect', 'transition', 'color', 'layout', 'graphic', 'other'];
export const STYLE_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['title', 'kind', 'summary', 'tags', 'fonts', 'treatment', 'effect', 'palette', 'recipe', 'useFor', 'avoid'],
  properties: {
    title: {type: 'string', description: 'Short name, 2-6 words, e.g. "Chrome italic serif headline"'},
    kind: {type: 'string', enum: STYLE_KINDS},
    summary: {type: 'string', description: 'One sentence: what is in the image and what makes it look premium'},
    tags: {type: 'array', maxItems: 12, items: {type: 'string'}, description: 'Lowercase search words: font class, effect names, mood, colours'},
    fonts: {type: 'array', maxItems: 4, items: {type: 'object', additionalProperties: false, required: ['role', 'looksLike', 'closest'], properties: {
      role: {type: 'string', description: 'headline, accent word, caption, label...'},
      looksLike: {type: 'string', description: 'Classification, weight, width, case, tracking, italics, e.g. "heavy condensed grotesque, all caps, tight tracking"'},
      closest: {type: 'array', maxItems: 3, items: {type: 'string'}, description: 'The closest fonts from the studio list, best first'},
    }}},
    treatment: {type: 'string', description: 'How the text is styled: fill, gradient, stroke, shadow, glow, 3D extrusion, mixing of weights and styles, size hierarchy, placement'},
    effect: {type: 'string', description: 'The visual effect or transition if any (blur, grain, light leak, glitch, chromatic split, mask...), or "none"'},
    palette: {type: 'array', maxItems: 6, items: {type: 'string', pattern: '^#[0-9A-Fa-f]{6}$'}},
    recipe: {type: 'array', minItems: 2, maxItems: 8, items: {type: 'string'}, description: 'Concrete steps to rebuild it in a HyperFrames scene (HTML + CSS + GSAP): fonts and sizes as share of frame width, colours, layers, CSS (gradients, text-shadow, filters, blend modes), the animation and its easing and timing'},
    useFor: {type: 'string', description: 'Where it works in a reel: hook word, payoff, captions, title card, transition...'},
    avoid: {type: 'string', description: 'How it goes wrong or looks cheap'},
  },
};
const STYLE_ANALYST = `You are a senior motion designer and type director. The user saved this image as a reference for the look they want (an effect, a font, a text treatment, a colour look). Study it closely and write a card the studio's designers can rebuild it from without seeing it. Name fonts by what they look like and pick the closest ones from the studio's list. Be exact about colours (hex), proportions and layering. Recipes are for HyperFrames scenes (HTML + CSS + GSAP): name the CSS that makes the look.
The studio's fonts, by mood:
${FONT_GUIDE}`;

export async function studyImage({file, name, tier = null, note, auth, model = MODELS.reviewer, abortController, drive}) {
  if (!IMAGE_EXT.test(file) || !fs.existsSync(file)) throw new Error(`${path.basename(String(file))} is not an image`);
  const id = `img-${crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 12)}`;
  if (readCard(id)) return readCard(id);
  fs.mkdirSync(thumbsDir(), {recursive: true});
  const view = path.join(thumbsDir(), `${id}.jpg`);
  await toJpeg(file, view);
  try {
    const stream = runAgent({cwd: tasteDir(), auth, model, system: STYLE_ANALYST, tools: [], schema: STYLE_SCHEMA, abortController, images: [{file: view, label: 'The reference:'}], prompt: `Study the attached reference image${name ? ` ("${name}")` : ''}.${note ? `\nThe user's note: ${note}` : ''}`});
    const o = (await (drive ?? drainDone)(stream)).output;
    if (!o?.recipe) throw new Error('The analyst returned no card');
    return saveCard({id, type: 'image', file: name ?? path.basename(file), addedAt: Date.now(), tier, note: note ?? null, niche: o.kind, ...o});
  } catch (e) {
    fs.rmSync(view, {force: true});
    throw e;
  }
}

// several images, one after another, reporting like ingest
export async function ingestImages(items, {tier, note, auth, model, onEvent = () => {}, abortController, study = studyImage} = {}) {
  const done = [];
  const failed = [];
  for (const [i, it] of items.entries()) {
    if (abortController?.signal?.aborted) break;
    onEvent({type: 'start', url: it.name, index: i, total: items.length});
    onEvent({type: 'step', url: it.name, text: 'Reading the image'});
    try {
      const c = await study({file: it.file, name: it.name, tier, note, auth, model, abortController});
      done.push(c.id);
      onEvent({type: 'done', url: it.name, id: c.id, title: c.title});
    } catch (err) {
      failed.push({url: it.name, error: String(err.message).slice(0, 300)});
      onEvent({type: 'error', url: it.name, text: err.message});
    }
  }
  return {studied: done, skipped: 0, failed};
}

export function lookupStyles(all, {query, kind, k = 4} = {}) {
  const q = toks(query);
  return stylesOf(all)
    .map((c) => {
      const t = toks([c.title, c.kind, c.summary, c.note, c.treatment, c.effect, c.useFor, ...(c.tags ?? []), ...(c.fonts ?? []).flatMap((f) => [f.looksLike, ...f.closest])].join(' '));
      let s = 0;
      for (const w of q) if (t.has(w)) s += 1;
      if (kind && c.kind === kind) s += 3;
      return {c, s: (s + 0.5) * weightOf(c)};
    })
    .filter((x) => x.s > 0.5 * weightOf(x.c) || !q.size)
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
    .map(({c}) => compactStyle(c));
}

export const compactStyle = (c) => ({
  id: c.id, kind: c.kind, title: c.title, summary: c.summary, fonts: c.fonts?.map((f) => `${f.role}: ${f.looksLike} → ${f.closest.join(' / ')}`), treatment: c.treatment, effect: c.effect, palette: c.palette, recipe: c.recipe, useFor: c.useFor, avoid: c.avoid, note: c.note,
  image: fs.existsSync(path.join(thumbsDir(), `${c.id}.jpg`)) ? path.join(thumbsDir(), `${c.id}.jpg`) : null,
});
