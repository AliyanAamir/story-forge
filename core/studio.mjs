// One open project: the source of truth for the timeline, undo/redo, and the agent team.
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {createSdkMcpServer, tool} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';
import * as T from './timeline.mjs';
import * as P from './project.mjs';
import {ROLE_DEFAULTS, EFFORT} from './models.mjs';
import {director, worker, reviewer, editor, orchestrator, specialist, musicResearcher, soundtrackFinder, directorLead, visualDirector, slopKiller, librarian, MODELS, runnableModel} from './agent.mjs';
import {lintProject} from './slop.mjs';
import * as M from './music.mjs';
import {inspectMedia, measureMedia, watchTimeline} from './analyze.mjs';
import {transcribe, matchScript, cachedWords} from './transcribe.mjs';
import {compose, sfx as makeSfx, writeWav, MOOD_NAMES, SFX_NAMES, SFX} from './sound.mjs';
import * as FX from './sfxlib.mjs';
import {autoDuck, captionWords, smoothCuts, CUT_SFX, speechSpans, mainTrack} from './mix.mjs';
import * as SM from './smart.mjs';
import {dropsIn} from './smart.mjs';
import {FONTS, allFonts} from './fonts.mjs';
import {voiceover, listVoices} from './voice.mjs';
import {prepareProduct} from './visuals.mjs';
import {cutoutSubjects} from './rembg.mjs';
import {JobQueue} from './queue.mjs';
import {saveTools} from './saves.mjs';
import {silentRanges} from './silence.mjs';
import * as C from './canvas.mjs';
import {readSaved, readPreset} from './library.mjs';
import {logAction} from './activity.mjs';
import {studyReference} from './inspire.mjs';
import {skillOptions, builtinDir, pluginDir, addSkillRepo} from './skills.mjs';
import * as LB from './librarian.mjs';
import * as E from './enhance.mjs';
import {HIGGSFIELD_RULES} from './higgsfield.mjs';
import {EPIDEMIC_RULES} from './epidemic.mjs';
import {EARSHOT_RULES, KIND_QUERY} from './earshot.mjs';
import * as SP from './soundpass.mjs';
import * as MF from './musicfit.mjs';
import * as TB from './taste.mjs';
import * as AD from './addons.mjs';
import * as CR from './critic.mjs';
import * as SY from './story.mjs';
import {Iterations, OVER, GRACE_MS, ASK_MS, ITERATION_MS, FINAL_CHECK_MS, CRITIQUE_MS} from './iterations.mjs';
import * as IM from './images.mjs';
const AUDIO_ROLES = new Set(['music', 'soundtrack', 'editor', 'director', 'orchestrator']);
import {editCaptionWords} from './captionedit.mjs';
import * as ST from './scenetext.mjs';
import {cleanMetadata} from './clean.mjs';
import {matteClip} from './matte.mjs';
import * as FT from './footage.mjs';
import * as MK from './motionkeys.mjs';
import {trackHead, smoothPath} from './track.mjs';
import * as GR from './grade.mjs';
import {renderClipFrames, renderProject, exportStill, renderStills} from './render.mjs';
import * as Mig from './migrate.mjs';
import * as SE from './sceneedit.mjs';
import * as SA from './sceneanim.mjs';

// role -> model id; Builders use the agent module's 'worker' default
export const ROLE_MODELS = {...ROLE_DEFAULTS};

const ROLE_COLORS = {orchestrator: '#f783ac', director: '#ff6b6b', reviewer: '#22b8cf', editor: '#4dabf7', scout: '#51cf66', music: '#ff922b', soundtrack: '#20c997', visual: '#e599f7', slop: '#ff8787'};
const CUSTOM_COLORS = ['#f06595', '#ff922b', '#94d82d', '#b197fc', '#20c997', '#e599f7'];
const nameHash = (name) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const ok = (data) => ({content: [{type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data)}]});
// tool results with pictures pass straight through so the agent sees them
const guard = (fn) => async (args) => {
  try {
    const r = await fn(args);
    return r?.images ? {content: [{type: 'text', text: JSON.stringify(r.summary)}, ...r.images]} : ok(r);
  } catch (e) {
    return {content: [{type: 'text', text: `Error: ${e.message}`}], isError: true};
  }
};
// what each capability gives a specialist the Orchestrator creates
export const CAPABILITIES = {
  research: 'searches and reads the web (trends, platforms, competitors, hooks)',
  vision: 'looks at media and the rendered cut, exports still frames, and hears speech (transcripts, script matching)',
  audio: 'makes voice-over and judges sound',
  timeline: 'edits the timeline',
  motion: 'has motion graphics built and revised',
  product: 'cuts people, pets and products out of any image (busy footage stills too) and integrates them into scenes',
  generate: 'generates images, video and audio with Higgsfield on the user\'s account (when connected and credits are left)',
};
const COLORS = ['#fcc419', '#ff922b', '#ffd43b', '#f59f00', '#ffa94d', '#fab005']; // builders: yellows, like the Builders avatar

async function pool(items, limit, fn) {
  const queue = [...items];
  await Promise.all(Array.from({length: Math.min(limit, queue.length)}, async () => {
    for (let item; (item = queue.shift()); ) await fn(item);
  }));
}

// who carries a job through its iterations; everyone else is stopped when an iteration runs out of time
const isLead = (a) => (a.role === 'director' && a.name === 'Director') || (!a.parent && !['builder', 'reviewer', 'scout'].includes(a.role));

// Steps that do not depend on another call in the same message: they run at the same time when an agent asks for several
// at once (Claude Code runs a message's tool calls one after another unless they carry this mark, whatever they do).
// Edits land one by one anyway: every change goes through apply(), which never waits halfway. A step that judges the
// whole cut (watch_timeline, critique_render, visual_direction) is not here, so it waits for the ones before it.
export const SIDE_BY_SIDE = new Set([
  'get_timeline', 'inspect_media', 'transcribe_media', 'match_script', 'find_moments', 'pick_highlights', 'extract_frames', 'list_voices', 'get_scene_text',
  'taste_lookup', 'list_addons', 'search_library', 'read_item', 'look_item', 'find_presets', 'read_preset', 'list_presets', 'search_free_music',
  'plan_story', 'study_reference', 'spawn_agent', 'ask_librarian', 'create_addon', 'prepare_product', 'cut_out_subject', 'build_plan', 'edit_timeline', 'soundtrack',
]);
const NO_ANSWER = '(No answer yet. Choose the most sensible option yourself, carry on, and say in your report what you chose.)';

// jobs that can pick up where a stopped run left off (they work on the timeline and can check what is done)
const CONTINUABLE = new Set(['orchestrate', 'edit', 'specialist', 'visual']);
// jobs the Slop Killer always checks with eyes; smaller jobs only when the free lint finds something
const DEEP_CHECK = new Set(['orchestrate', 'direct', 'build', 'visual']);
const legacyJob = (a) => {
  const task = a.purpose?.trim();
  if (!task) return undefined;
  if (a.role === 'orchestrator') return {kind: 'orchestrate', args: {goal: task, directions: [], assets: []}};
  if (a.role === 'editor' && a.name === 'Editor') return {kind: 'edit', args: {instruction: task, selection: [], directions: [], assets: []}};
  if (a.role === 'specialist') return {kind: 'specialist', args: {name: a.name, brief: `A specialist for: ${task}`, task, capabilities: a.capabilities ?? [], directions: [], assets: []}};
  return undefined;
};

// A wait that always ends: when the work is done, when the time is up, or when it is stopped.
export const within = (promise, ms, signal) => new Promise((res, rej) => {
  if (signal?.aborted) return rej(new Error('Stopped'));
  const t = setTimeout(() => rej(new Error(`it took more than ${Math.round(ms / 60000)} min`)), ms);
  signal?.addEventListener('abort', () => (clearTimeout(t), rej(new Error('Stopped'))), {once: true});
  Promise.resolve(promise).then((v) => (clearTimeout(t), res(v)), (e) => (clearTimeout(t), rej(e)));
});

// A run's events until it ends or is stopped. A run that ignores its stop switch is left behind after a few seconds.
async function* untilStopped(stream, signal, wait = 5000) {
  if (!signal) return yield* stream;
  const it = stream[Symbol.asyncIterator]();
  let timer, onAbort;
  const stopped = new Promise((_, rej) => {
    onAbort = () => (timer = setTimeout(() => rej(new Error('Stopped')), wait));
    signal.aborted ? onAbort() : signal.addEventListener('abort', onAbort, {once: true});
  });
  stopped.catch(() => {});
  try {
    for (;;) {
      const r = await Promise.race([it.next(), stopped]);
      if (r.done) return;
      yield r.value;
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    it.return?.()?.catch?.(() => {});
  }
}

export class Studio extends EventEmitter {
  constructor(dir, auth) {
    super();
    this.questions = new Map();
    this.dir = dir;
    this.auth = auth;
    this.project = P.readProject(dir);
    this.project.media ??= [];
    this.undoStack = [];
    this.redoStack = [];
    this.agents = this.loadAgents();
    this.retries = new Map(); // agent id -> re-runs that agent's exact job
    this.colorIndex = 0;
    this.concurrency = 5;
    this.models = {...ROLE_MODELS};
    this.disabledSkills = []; // skill ids switched off in Settings
    this.rules = {}; // role -> the user's extra rules for that built-in agent
    this.abort = new AbortController();
    this.projectName = path.basename(dir);
    this.visualProvider = 'local';
    this.stepByStep = false; // on: the reel stops after each step until the user has watched it and continues or asks for changes (Settings)
    this.slopAuto = true; // the Slop Killer checks after every top-level agent job (Settings) // where product/generated visuals come from (core/visuals.mjs)
    // batches of work fired from the UI queue up per lane: agent runs edit one timeline so they go one by one
    this.queue = new JobQueue({agents: 1, export: 1, cutout: 1, import: 2, scout: 2});
    this.queue.on('change', (jobs) => this.emit('queue', jobs));
  }

  // save_preset / save_file for an agent; the Library refreshes in the UI when something is saved
  savers(agent) {
    return saveTools({root: this.dir, by: agent.name, onSaved: (s) => (this.emit('library-changed', s), this.update(agent, {type: 'text', text: s.kind === 'preset' ? `Saved preset "${s.title}" to your Library` : `Saved ${path.relative(this.dir, s.file)}`}))});
  }

  saveServer(agent) {
    const tools = this.savers(agent);
    return {mcpServers: {saves: createSdkMcpServer({name: 'saves', version: '1.0.0', tools})}, mcpTools: tools.map((t) => `mcp__saves__${t.name}`)};
  }

  enqueue(lane, label, run, cancel) {
    return this.queue.add({lane, label, run, cancel});
  }

  // ---- timeline state ----
  snapshot() {
    return {project: this.project, canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0};
  }

  apply(fn, label = 'Edit', actor) {
    const before = this.project;
    const result = fn(before);
    let next = T.syncMattes(result.project ?? result);
    if (result.project) result.project = next;
    // music ducking follows the voice wherever clips move
    if (next.clips?.some((c) => c.duck !== undefined)) {
      try {
        next = autoDuck(this.dir, next);
        if (result.project) result.project = next;
      } catch {}
    }
    this.undoStack.push({project: before, label});
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.set(next);
    this.footageSoon();
    this.log({agent: actor?.name ?? 'You', agentId: actor?.id, role: actor?.role ?? 'user', kind: 'edit', detail: label});
    return result;
  }

  log(entry) {
    logAction({project: this.projectName, ...entry});
  }

  // Scenes with a subject layer (data-sf-footage="subject") need the footage under them cut out. Makes whichever
  // cut-outs are missing (cached by source range, so a scene that only moves with its footage costs nothing).
  async sceneFootage({only, say = () => {}} = {}) {
    if (this.footageBusy) return this.footageBusy;
    const run = async () => {
      let made = 0;
      for (const c of this.project.clips) {
        if (c.type !== 'scene' || (only && c.id !== only) || !c.scene || !fs.existsSync(P.sceneFile(this.dir, c.scene))) continue;
        const todo = FT.missingSubjects(this.dir, this.project, c, fs.readFileSync(P.sceneFile(this.dir, c.scene), 'utf8'));
        for (const {clip, span} of todo) {
          // about 0.3 s a frame: a subject layer is for a moment, not a whole take
          if (clip.duration > 20 * this.project.fps) {
            say(`${c.scene}: the subject layer covers ${Math.round(clip.duration / this.project.fps)} s of footage, too long to cut out. Keep scenes with a subject layer under 20 s.`);
            continue;
          }
          say(`Cutting the subject out of the footage under ${c.scene} (frames ${span.from}-${span.to})…`);
          await matteClip(this.dir, clip, {fps: this.project.fps, say, signal: this.abort.signal});
          made++;
        }
      }
      if (made) {
        this.emit('scenes');
        this.emit('project', this.snapshot());
      }
      return made;
    };
    this.footageBusy = run().finally(() => (this.footageBusy = null));
    return this.footageBusy;
  }
  // after an edit moved a scene or the footage under it: catch its subject layer up in the background
  footageSoon() {
    if (!this.project.clips.some((c) => c.type === 'scene')) return;
    clearTimeout(this.footageTimer);
    this.footageTimer = setTimeout(() => this.sceneFootage().catch(() => {}), 2500);
    this.footageTimer.unref?.();
  }

  set(next) {
    this.project = next;
    P.writeProject(this.dir, next);
    this.emit('project', this.snapshot());
  }

  undo() {
    const step = this.undoStack.pop();
    if (!step) return;
    if (step.scene) return this.swapScene(step, this.redoStack, 'Undo');
    this.redoStack.push({project: this.project, label: step.label});
    this.set(step.project);
    this.log({agent: 'You', role: 'user', kind: 'edit', detail: `Undo: ${step.label}`});
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return;
    if (step.scene) return this.swapScene(step, this.undoStack, 'Redo');
    this.undoStack.push({project: this.project, label: step.label});
    this.set(step.project);
    this.log({agent: 'You', role: 'user', kind: 'edit', detail: `Redo: ${step.label}`});
  }

  // a scene file edit on the undo stack: put the other version back and keep this one for the way back
  swapScene(step, other, verb) {
    const file = P.sceneFile(this.dir, step.scene);
    other.push({scene: step.scene, source: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', label: step.label});
    fs.writeFileSync(file, step.source);
    this.emit('scenes');
    this.emit('project', this.snapshot());
    this.log({agent: 'You', role: 'user', kind: 'edit', detail: `${verb}: ${step.label}`});
    P.commit(this.dir, `${verb}: ${step.label}`).catch(() => {});
  }

  // A scene clip's variables (what the scene declares) and this clip's own values for them.
  sceneVars(clipId) {
    const {c, file} = this.sceneFile(clipId);
    return {scene: c.scene, variables: SA.sceneVariables(fs.readFileSync(file, 'utf8')), values: c.vars ?? {}};
  }

  // New timings for animations inside a scene (from the scene editor): edits [{id, field: at|dur|out, value}]
  async setSceneAnimation(scene, edits, actor) {
    const file = P.sceneFile(this.dir, scene);
    if (!fs.existsSync(file)) throw new Error(`${scene} has not been built yet`);
    const before = fs.readFileSync(file, 'utf8');
    const after = SA.setAnimationTimes(before, edits);
    if (after === before) return;
    fs.writeFileSync(file, after);
    this.undoStack.push({scene, source: before, label: `${scene}: animation timing`});
    this.redoStack = [];
    this.emit('scenes');
    this.emit('project', this.snapshot());
    this.log({agent: actor?.name ?? 'You', role: actor?.role ?? 'user', kind: 'edit', detail: `${scene}: animation timing`});
    await P.commit(this.dir, `Re-time ${scene}`);
  }

  // A hand edit to one element inside a scene (from the preview): move, resize or retype it.
  async editSceneElement(scene, id, patch, actor) {
    const file = P.sceneFile(this.dir, scene);
    if (!fs.existsSync(file)) throw new Error(`${scene} has not been built yet`);
    const before = fs.readFileSync(file, 'utf8');
    const after = SE.editElement(before, id, patch);
    if (after === before) return;
    fs.writeFileSync(file, after);
    const what = 'text' in patch ? 'text' : 'scale' in patch || 'fontSize' in patch ? 'size' : patch.style ? Object.keys(patch.style).join(', ') : 'position';
    this.undoStack.push({scene, source: before, label: `${scene}: ${what} of #${id}`});
    this.redoStack = [];
    this.emit('scenes');
    this.emit('project', this.snapshot());
    this.log({agent: actor?.name ?? 'You', role: actor?.role ?? 'user', kind: 'edit', detail: `${scene}: ${what} of #${id}`});
    await P.commit(this.dir, `Edit ${scene}`);
  }

  // ---- the words inside motion-graphic scenes, editable without rebuilding the scene ----
  sceneFile(clipId) {
    const c = this.project.clips.find((x) => x.id === clipId);
    if (!c || c.type !== 'scene') throw new Error('Not a motion-graphic clip');
    const file = P.sceneFile(this.dir, c.scene);
    if (!fs.existsSync(file)) throw new Error(`${c.scene} has not been built yet`);
    return {c, file};
  }

  sceneTexts(clipId) {
    const {c, file} = this.sceneFile(clipId);
    const shared = this.project.clips.filter((x) => x.type === 'scene' && x.scene === c.scene).length;
    return {scene: c.scene, shared, fields: ST.sceneTexts(fs.readFileSync(file, 'utf8')).map(({id, value, label, kind, line}) => ({id, value, label, kind, line}))};
  }

  // edits: [{id, from, to}] (or {from, to} for agents). Rewrites only those strings, then reloads the preview.
  async setSceneTexts(clipId, edits, actor) {
    const {c, file} = this.sceneFile(clipId);
    const before = fs.readFileSync(file, 'utf8');
    const {source, changed} = ST.setSceneTexts(before, edits);
    if (!changed) return this.sceneTexts(clipId);
    fs.writeFileSync(file, source);
    P.syncScenes(this.dir);
    this.emit('scenes');
    this.log({agent: actor?.name ?? 'You', agentId: actor?.id, role: actor?.role, kind: 'edit', detail: `Text in ${c.scene}: ${edits.map((e) => `"${e.from ?? ''}" → "${e.to}"`).join(', ').slice(0, 400)}`});
    await P.commit(this.dir, `Text in ${c.scene}`);
    return this.sceneTexts(clipId);
  }

  // UI ops, by name, so the renderer can't call arbitrary functions
  op(name, args) {
    const ops = {
      addClip: (p) => T.addClip(p, args.clip),
      updateClip: (p) => T.updateClip(p, args.id, args.patch),
      setLook: (p) => T.setLook(p, args.look),
      trimClip: (p) => T.trimClip(p, args.id, args.edges),
      splitClip: (p) => T.splitClip(p, args.id, args.frame),
      deleteClips: (p) => T.deleteClips(p, args.ids, {ripple: args.ripple}),
      duplicateClip: (p) => T.duplicateClip(p, args.id),
      detachAudio: (p) => T.detachAudio(p, args.id),
      splitEvery: (p) => T.splitEvery(p, args.id, args.frames),
      splitInto: (p) => T.splitInto(p, args.id, args.parts),
      splitAtFrames: (p) => T.splitAtFrames(p, args.id, args.frames),
      removeRanges: (p) => T.removeRanges(p, args.id, args.ranges),
      closeGaps: (p) => T.closeGaps(p, args.track),
      removeSilences: (p) => T.removeRanges(p, args.id, this.silences(args.id, args)),
      splitAtSilences: (p) => T.splitAtFrames(p, args.id, this.silences(args.id, args).map(([a, b]) => Math.round((a + b) / 2))),
      addTrack: (p) => T.addTrack(p, args.kind),
      updateTrack: (p) => T.updateTrack(p, args.id, args.patch),
      deleteTrack: (p) => T.deleteTrack(p, args.id),
      // one undo step: new track of the clip's kind directly above its current one
      clipToNewTrack: (p) => {
        const c = p.clips.find((x) => x.id === args.id);
        if (!c) throw new Error(`No clip ${args.id}`);
        const kind = p.tracks.find((t) => t.id === c.track).kind;
        const {project, track} = T.addTrack(p, kind);
        const n = {...project, tracks: project.tracks.filter((t) => t.id !== track.id)};
        n.tracks.splice(kind === 'video' ? n.tracks.findIndex((t) => t.id === c.track) : n.tracks.length, 0, track);
        return {project: T.updateClip(n, c.id, {track: track.id}), clip: c};
      },
      setCanvas: (p) => T.setCanvas(p, args),
      setTitle: (p) => ({...p, title: String(args.title).slice(0, 120)}),
    };
    if (!ops[name]) throw new Error(`Unknown op ${name}`);
    const r = this.apply(ops[name], name.replace(/([A-Z])/g, ' $1').toLowerCase());
    return r.clip?.id ?? r.ids ?? null;
  }

  async importMedia(files, {place = false, at = 0, actor} = {}) {
    const added = [];
    const media = [];
    for (const f of files) {
      const m = await P.importMedia(this.dir, f);
      media.push(m.src);
      this.apply((p) => ({...p, media: [...(p.media ?? []), m]}), `Import ${m.src}`, actor);
      if (place) {
        const frames = m.type === 'image' ? this.project.fps * 5 : Math.max(1, Math.round(m.duration * this.project.fps));
        const r = this.apply((p) => T.addClip(p, {type: m.type, src: m.src, name: path.basename(m.src), start: at, duration: frames, ...(m.type !== 'image' && {sourceDuration: frames, trimBefore: 0, volume: 1})}), `Place ${m.src}`, actor);
        at += frames;
        added.push(r.clip.id);
      }
    }
    // media srcs let the agent panel tag fresh uploads in the prompt
    return {clips: added, media};
  }

  // ---- helpers for the smart tools: a source's waveform and words, and source seconds -> timeline frames ----
  peaksOf(src) {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, '.cache', 'waves', `${path.basename(src)}.json`), 'utf8'));
    } catch {
      return null;
    }
  }
  // what music fitting needs to know about a track: length, tempo, drops, onsets (from the cached waveform)
  trackFacts(src) {
    const m = this.project.media.find((x) => x.src === src);
    const peaks = this.peaksOf(src);
    if (!m || !peaks) return null;
    const onsets = SM.beatsFromPeaks(peaks, {from: 0, seconds: m.duration});
    return {src, duration: m.duration, bpm: SM.tempoOf(onsets), drops: dropsIn(peaks, 0, m.duration, {count: 4}), onsets};
  }
  // the story's payoff (story.json: a beat named payoff or reveal), in timeline seconds
  payoffSecond() {
    const b = (SP.readStory(this.dir)?.beats ?? []).find((x) => /^(payoff|reveal)$/i.test(x.name ?? x.beat ?? ''));
    return b ? (b.frame != null ? b.frame / this.project.fps : b.at ?? null) : null;
  }
  async wordsOf(src) {
    return cachedWords(this.dir, src) ?? (await transcribe(this.dir, src)).words;
  }
  // the part of a placed clip's source that plays, in source seconds, and where a source second lands on the timeline
  span(c) {
    const fps = this.project.fps, sp = c.speed ?? 1, a = (c.trimBefore ?? 0) / fps;
    return {a, b: a + (c.duration * sp) / fps, frame: (sec) => c.start + Math.round(((sec - a) * fps) / sp)};
  }
  // media in the bin that has sound to listen to
  speaking(srcs) {
    return this.project.media.filter((m) => (m.type === 'audio' || (m.type === 'video' && m.hasAudio !== false)) && (!srcs?.length || srcs.includes(m.src)));
  }

  // Quiet stretches of a clip's sound as timeline frame ranges, from the cached waveform (video or audio clips).
  silences(id, {threshold = 0.04, minSec = 0.4, pad = 0.08} = {}) {
    const c = this.project.clips.find((x) => x.id === id);
    if (!c?.src || (c.type !== 'video' && c.type !== 'audio')) throw new Error('Pick a video or audio clip with sound');
    const file = path.join(this.dir, '.cache', 'waves', `${path.basename(c.src)}.json`);
    if (!fs.existsSync(file)) throw new Error('No waveform for this clip yet (it has no audio, or it is still being analysed)');
    const fps = this.project.fps;
    const speed = c.speed ?? 1;
    const r = silentRanges(JSON.parse(fs.readFileSync(file, 'utf8')), {from: (c.trimBefore ?? 0) / fps, seconds: (c.duration * speed) / fps, threshold, minSec, pad});
    if (!r.length) throw new Error('No silences found in this clip at that level');
    return r.map(([a, b]) => [c.start + Math.round((a * fps) / speed), c.start + Math.round((b * fps) / speed)]);
  }

  // Freeze frame: hold the clip's picture at `frame` for `seconds`, pushing the rest of its track right. One undo step.
  async freezeFrame({id, frame, seconds = 2}, actor) {
    const c = this.project.clips.find((x) => x.id === id);
    if (!c || c.type !== 'video' || !c.src) throw new Error('Pick a video clip to freeze');
    const at = Math.min(Math.max(Math.round(frame), c.start), T.end(c) - 1);
    const fps = this.project.fps;
    const source = ((c.trimBefore ?? 0) + (at - c.start) * (c.speed ?? 1)) / fps;
    const media = this.project.media.find((m) => m.src === c.src);
    const [still] = await P.extractFrames(this.dir, c.src, {seconds: [source], width: this.project.width, height: this.project.height, fit: c.fit === 'contain' ? 'contain' : 'cover', prefix: 'freeze', duration: media?.duration ?? Infinity});
    const hold = Math.max(1, Math.round(seconds * fps));
    let clipId;
    this.apply((p) => {
      let n = {...p, media: p.media.some((m) => m.src === still.src) ? p.media : [...p.media, still]};
      if (at > c.start) n = T.splitClip(n, id, at).project;
      n = T.shiftAfter(n, c.track, at, hold);
      const r = T.addClip(n, {type: 'image', src: still.src, name: `Freeze ${(at / fps).toFixed(1)}s`, start: at, duration: hold, track: c.track, fit: 'cover'});
      clipId = r.clip.id;
      return r.project;
    }, `Freeze frame at ${(at / fps).toFixed(1)}s`, actor);
    return clipId;
  }

  // ---- Canvas: run a drawn pipeline. Each step calls the same agents and tools the rest of the studio uses. ----
  // personas: the user's saved @agents (from settings). from: run only that step and what follows it.
  async runCanvas(graph, {from, personas = [], onExport} = {}) {
    const g = C.validate(graph);
    const runs = (this.canvasRuns ??= new Map());
    const prev = runs.get(g.id) ?? {outputs: {}, states: {}};
    const state = {outputs: prev.outputs, states: from ? {...prev.states} : {}, running: true, startedAt: Date.now()};
    runs.set(g.id, state);
    const report = (node, st) => {
      state.states[node] = {...state.states[node], ...st};
      this.emit('canvas', {canvas: g.id, node, state: state.states[node]});
    };
    const said = (role, since) => [...this.agents.values()].filter((a) => a.role === role && a.startedAt >= since).flatMap((a) => a.log.filter((e) => e.type === 'text' && e.text)).at(-1)?.text ?? '';
    const note = (from, text) => ({...C.emptyFlow(), texts: text ? [{from, text: String(text).slice(0, 4000)}] : []});
    const withNote = (flow, from, text) => ({...flow, texts: text ? [{from, text: String(text).slice(0, 4000)}] : []});
    const linkOf = (n, flow) => n.data?.url || C.compose('', flow).match(/https?:\/\/\S+/)?.[0];
    const footage = (kind) => this.project.clips.filter((c) => c.src && (kind === 'video' ? c.type === 'video' : c.type === 'video' || c.type === 'audio') && !this.project.tracks.find((t) => t.id === c.track)?.locked);
    // the agent card a tool or "Ask me" step shows while it works
    const stepAgent = (name, purpose) => this.spawn('specialist', name, {purpose});
    const exec = {
      brief: async (n) => note(n.data?.label || 'Brief', n.data?.text),
      media: async (n) => ({...C.emptyFlow(), assets: (n.data?.srcs ?? []).filter((src) => this.project.media.some((m) => m.src === src))}),
      reference: async (n) => note('Reference', n.data?.url),
      style: async (n) => {
        const r = n.data?.title && readSaved(n.data.title);
        if (!r) throw new Error(`No style called "${n.data?.title ?? ''}" in your Library`);
        return {...C.emptyFlow(), directions: [{title: r.title, prompt: r.prompt}]};
      },
      orchestrator: async (n, flow) => {
        const t = Date.now();
        await this.orchestrate({goal: C.compose(n.data?.prompt, flow), directions: flow.directions, assets: flow.assets});
        return withNote(flow, 'Orchestrator', said('orchestrator', t));
      },
      director: async (n, flow) => {
        const plan = await this.plan({brief: C.compose(n.data?.prompt, flow), directions: flow.directions, assets: flow.assets});
        return {...withNote(flow, 'Director', `Plan "${plan.title}": ${plan.shots.map((x) => `${x.name} (${(x.durationInFrames / this.project.fps).toFixed(1)}s): ${x.brief}`).join('\n')}`), plan};
      },
      build: async (n, flow) => {
        if (!flow.plan) throw new Error('Build scenes needs a plan: wire a Director into it');
        await this.build({plan: {...flow.plan, assets: [...new Set([...(flow.plan.assets ?? []), ...flow.assets])]}, at: n.data?.at === 'start' ? 0 : undefined});
        return withNote({...flow, plan: null}, 'Build', `Built ${flow.plan.shots.length} scenes for "${flow.plan.title}".`);
      },
      editor: async (n, flow) => {
        const r = await this.edit({instruction: C.compose(n.data?.prompt, flow), directions: flow.directions, assets: flow.assets});
        return withNote(flow, 'Editor', r?.text);
      },
      agent: async (n, flow) => {
        const persona = personas.find((a) => a.name.toLowerCase() === String(n.data?.name ?? '').toLowerCase());
        if (!persona) throw new Error(`No agent @${n.data?.name ?? ''}: pick one of your saved agents`);
        const r = await this.edit({instruction: C.compose(n.data?.prompt, flow), directions: flow.directions, assets: flow.assets, persona});
        return withNote(flow, `@${persona.name}`, r?.text);
      },
      specialist: async (n, flow) => {
        const name = String(n.data?.name || n.data?.label || 'Specialist').slice(0, 32);
        const text = await this.specialist({name, brief: n.data?.expertise || `An expert ${name}.`, task: C.compose(n.data?.prompt, flow), capabilities: (n.data?.capabilities ?? ['vision', 'timeline']).filter((c) => CAPABILITIES[c]), directions: flow.directions, assets: flow.assets});
        return withNote(flow, name, text);
      },
      soundtrack: async (n, flow) => {
        const r = await this.soundtrack({task: C.compose(n.data?.prompt || 'Research and lay in the right soundtrack for this video.', flow), directions: flow.directions});
        return withNote(flow, 'Soundtrack', r.report);
      },
      scout: async (n, flow) => {
        const url = linkOf(n, flow);
        if (!url) throw new Error('Scout needs a link: wire a Reference link into it');
        const ref = await this.inspire({url, note: n.data?.prompt});
        return {...withNote(flow, 'Scout', ref.summary ?? ref.title), directions: [...flow.directions, {title: ref.title, prompt: ref.prompt}]};
      },
      tool: async (n, flow) => {
        const name = n.data.tool;
        const meta = C.CANVAS_TOOLS[name];
        const opts = {...(name === 'reframe' && {aspect: '9:16'}), ...(n.data?.options ?? {})};
        const agent = stepAgent(meta.label, `Canvas step: ${meta.label}`);
        try {
          if (meta.target) {
            const clips = footage(meta.target);
            if (!clips.length) throw new Error(`No ${meta.target === 'video' ? 'video' : 'video or audio'} clips on the timeline`);
            let done = 0;
            for (const c of clips) {
              if (!this.project.clips.some((x) => x.id === c.id)) continue;
              try {
                if (name === 'remove_silences') this.apply((p) => T.removeRanges(p, c.id, this.silences(c.id, {threshold: opts.threshold ?? 0.04})), `${meta.label}: ${c.name ?? c.id}`, agent);
                else if (name === 'split_audio') this.apply((p) => T.detachAudio(p, c.id), `${meta.label}: ${c.name ?? c.id}`, agent);
                else if (name === 'split_into_chunks') this.apply((p) => T.splitEvery(p, c.id, Math.round((opts.seconds ?? 3) * this.project.fps)), `${meta.label}: ${c.name ?? c.id}`, agent);
                else if (name === 'remove_fillers') {
                  const r = await this.timelineTools(agent, {pending: []}).find((x) => x.name === name).handler({id: c.id, extra: opts.extra});
                  if (r?.isError) throw new Error(r.content?.[0]?.text?.replace(/^Error: /, '') ?? 'failed');
                }
                done++;
              } catch (e) {
                this.update(agent, {type: 'text', text: `Skipped ${c.name ?? c.id}: ${e.message}`});
              }
            }
            this.update(agent, {type: 'done', cost: 0});
            return withNote(flow, meta.label, `${meta.label} on ${done} clip${done === 1 ? '' : 's'}.`);
          }
          const t = [...this.finishTools(agent), ...this.audioTools(agent), ...this.timelineTools(agent, {pending: []})].find((x) => x.name === name);
          const r = await t.handler(opts, {});
          if (r?.isError) throw new Error(r.content?.[0]?.text?.replace(/^Error: /, '') ?? 'failed');
          this.update(agent, {type: 'done', cost: 0});
          return withNote(flow, meta.label, `${meta.label} done.`);
        } catch (e) {
          if (agent.status === 'running') this.update(agent, {type: 'error', text: e.message});
          throw e;
        } finally {
          await P.commit(this.dir, `Canvas: ${meta.label}`);
        }
      },
      approve: async (n, flow) => {
        const agent = stepAgent('Ask me', 'Canvas checkpoint');
        const recap = flow.texts.slice(-3).map((x) => `${x.from}: ${x.text.slice(0, 400)}`).join('\n\n');
        const answer = await this.ask(agent, `${n.data?.prompt || 'Check the result so far. Continue?'}${recap ? `\n\nSo far:\n${recap}` : ''}`, ['Continue', 'Stop here']);
        if (/^stop/i.test(answer) || answer === '(stopped by the user)') {
          this.update(agent, {type: 'error', text: 'You stopped the pipeline here'});
          throw new Error('You stopped the pipeline here');
        }
        this.update(agent, {type: 'done', cost: 0});
        return /^continue$/i.test(answer.trim()) ? flow : {...flow, texts: [...flow.texts, {from: 'You', text: answer}]};
      },
      export: async (n, flow) => {
        const out = await this.export((p) => onExport?.(p), {format: n.data?.format ?? 'mp4', scale: 1, quality: 'standard'});
        return withNote(flow, 'Export', out);
      },
    };
    try {
      state.outputs = await C.run(g, {exec, report, signal: this.abort.signal, from, cache: prev.outputs});
      return {states: state.states};
    } finally {
      state.running = false;
      this.emit('canvas', {canvas: g.id, done: true});
    }
  }

  canvasState(id) {
    const r = this.canvasRuns?.get(id);
    return r ? {states: r.states, running: r.running} : {states: {}, running: false};
  }

  // AI cutouts of bin images (people, objects) as new transparent PNGs in the bin. Used by agents and the media bin.
  // Cut the main subject out of a video clip (alpha WebM in the bin). With text, lays out "text behind the subject":
  // the original stays as background, the text goes on a Behind track, the cut-out on a Subject track above it.
  async subjectMatte(clipId, {subject = 'person', text, actor, say = () => {}} = {}) {
    const c = this.project.clips.find((x) => x.id === clipId);
    if (!c) throw new Error(`No clip ${clipId}`);
    if (c.ramp) throw new Error('A speed-ramped clip cannot have its subject cut out; remove the ramp first (speed_ramp preset none)');
    const m = await matteClip(this.dir, c, {fps: this.project.fps, subject, say, signal: this.abort.signal});
    const info = await P.probe(m.file);
    if (!this.project.media.some((x) => x.src === m.src)) this.apply((p) => ({...p, media: [...p.media, {src: m.src, type: 'video', duration: info.duration, width: info.width, height: info.height, hasAudio: false, hasAlpha: true, thumb: null}]}), `${actor?.name ?? 'You'}: subject cut-out`, actor);
    const live = this.project.clips.find((x) => x.id === clipId);
    if (!live || T.matteKeyOf(live) !== T.matteKeyOf(c)) throw new Error('The clip changed while its subject was being cut out; run it again');
    let r;
    this.apply((p) => (r = T.behindSubject(p, clipId, {src: m.src, sourceDuration: Math.round(info.duration * this.project.fps), top: m.top}, text)).project, `${actor?.name ?? 'You'}: ${text?.text ? `text behind subject "${text.text.slice(0, 30)}"` : 'subject cut-out on top'}`, actor);
    return {subjectClip: r.subject.id, textClip: r.text?.id ?? null, src: m.src, cached: m.cached};
  }

  async cutout(srcs, {subject = 'person', prefix = 'cut', actor, say = () => {}} = {}) {
    const imgs = srcs.map((src) => this.project.media.find((x) => x.src === src && x.type === 'image') ?? (() => {
      throw new Error(`No image ${src} in the bin`);
    })());
    const mediaDir = path.join(this.dir, 'public', 'media');
    const name = (src) => {
      const base = path.basename(src).replace(/\.\w+$/, '');
      const m = base.match(/^[A-Za-z]+_(.+)$/);
      return `${prefix}_${m ? m[1] : base}.png`;
    };
    const pairs = imgs.map((m) => [path.join(this.dir, 'public', m.src), path.join(mediaDir, name(m.src))]);
    say(`Cutting out ${imgs.length} image(s)…`);
    const res = await cutoutSubjects(pairs, {subject, say});
    const out = imgs.map((m, i) => ({original: m.src, src: `media/${name(m.src)}`, ...(res.find((r) => r.dst === pairs[i][1]) ?? {})}));
    const fresh = out.filter((o) => o.width && !this.project.media.some((x) => x.src === o.src));
    for (const o of out) {
      const thumb = path.join(this.dir, '.cache', 'thumbs', `${path.basename(o.src)}.jpg`);
      fs.mkdirSync(path.dirname(thumb), {recursive: true});
      await P.ff('ffmpeg', ['-v', 'error', '-y', '-i', path.join(this.dir, 'public', o.src), '-vf', 'scale=320:-2', thumb]).catch(() => {});
      o.thumb = fs.existsSync(thumb) ? thumb : null;
    }
    if (fresh.length) this.apply((p) => ({...p, media: [...p.media, ...fresh.map((o) => ({src: o.src, type: 'image', duration: 0, width: o.width, height: o.height, isImage: true, hasVideo: true, thumb: o.thumb}))]}), `${actor?.name ?? 'You'}: ${fresh.length} cutout(s)`, actor);
    return out;
  }

  // Take media out of the bin (one undo step). Files stay on disk so undo brings them back; withClips also removes their clips.
  removeMedia(srcs, {withClips = false} = {}) {
    const set = new Set(srcs);
    const used = this.project.clips.filter((c) => c.src && set.has(c.src));
    if (used.length && !withClips) throw new Error(`${used.length} clip(s) on the timeline use this media`);
    this.apply((p) => ({...p, media: p.media.filter((m) => !set.has(m.src)), clips: p.clips.filter((c) => !(c.src && set.has(c.src)))}), `Remove ${srcs.length} media`);
    return srcs.length;
  }

  mediaPath(src) {
    const f = path.resolve(this.dir, 'public', String(src));
    if (!f.startsWith(path.join(this.dir, 'public', 'media') + path.sep) || !fs.existsSync(f)) throw new Error('File not found');
    return f;
  }

  // ---- agents ----
  // Agent cards and their full logs live in .cache/agents.json, so reopening a project shows its history.
  agentsFile() {
    return path.join(this.dir, '.cache', 'agents.json');
  }

  loadAgents() {
    const map = new Map();
    try {
      const list = JSON.parse(fs.readFileSync(this.agentsFile(), 'utf8'));
      for (const a of Array.isArray(list) ? list : []) {
        if (!a?.id) continue;
        // a run cut off by quitting can't resume: show it as stopped, with when
        if (a.status === 'running') (a.status = 'error'), a.log.push({type: 'error', text: 'Interrupted: Storyforge was closed while this agent was working', at: a.savedAt ?? Date.now()});
        delete a.question;
        // cards saved before jobs were stored: rebuild the job from the task the card kept
        a.job ??= legacyJob(a);
        // a saved job can be run again (or continued) after a restart
        a.retryable = !!a.job;
        a.continuable = !!a.job && CONTINUABLE.has(a.job.kind);
        delete a.inbox;
        delete a.savedAt;
        map.set(a.id, a);
      }
    } catch {}
    return map;
  }

  // newest 120 agents, 3000 steps each; written at most every 400ms and on close
  saveAgents(now = false) {
    clearTimeout(this.saveTimer);
    if (this.flushed) return; // a closed studio must not overwrite the next one's file
    const write = () => {
      try {
        const list = [...this.agents.values()].slice(-120).map(({inbox, news, question, queued, ...a}) => ({...a, log: a.log.slice(-3000), savedAt: Date.now()}));
        fs.mkdirSync(path.dirname(this.agentsFile()), {recursive: true});
        const tmp = `${this.agentsFile()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(list));
        fs.renameSync(tmp, this.agentsFile());
      } catch {}
    };
    if (now) write();
    else this.saveTimer = setTimeout(write, 400);
  }

  // what the UI shows on open: newest first, like live cards
  agentCards() {
    return [...this.agents.values()].reverse().map((a) => ({...a, log: a.log.slice(-60)}));
  }

  spawn(role, name, {parent, purpose, model} = {}) {
    // a job with its own routing (core/models.mjs TASK_MODELS) overrides the role's model
    const pick = runnableModel(model ?? this.models[role]);
    if (this.closed) throw new Error('Storyforge is quitting');
    // a Run again / Continue picks the same card back up instead of adding a new one; its earlier runs stay in its log
    const re = this.reuseCard;
    const old = re && re.role === role && this.agents.get(re.id);
    if (old && old.status !== 'running') {
      this.reuseCard = null;
      delete old.queued;
      delete old.question;
      delete old.inbox;
      delete old.capped;
      delete old.stopped;
      old.status = 'running';
      old.startedAt = Date.now();
      old.model = pick ?? old.model;
      old.log.push({type: 'restart', text: re.mode === 'continue' ? 'Continued where it stopped' : 'Run again from the start', at: Date.now()});
      // newest-active order: move it to the end of the map so it lists first
      this.agents.delete(old.id);
      this.agents.set(old.id, old);
      this.saveAgents();
      this.log({agent: old.name, agentId: old.id, role, kind: 'start', model: old.model, detail: re.mode === 'continue' ? 'Continued' : 'Run again'});
      this.emit('agent', {...old, log: old.log.slice(-60)});
      if (this.iter && isLead(old)) this.update(old, {type: 'text', text: `${this.iter.label()} started`});
      return old;
    }
    const id = `${role}-${Date.now().toString(36)}-${this.agents.size}`;
    // fixed colours match the roster and @tags (ui/api.ts agentColor); builders vary so parallel cursors stay apart
    const custom = role === 'editor' && name !== 'Editor';
    const color = custom || role === 'specialist' ? CUSTOM_COLORS[nameHash(name) % CUSTOM_COLORS.length] : role === 'builder' ? COLORS[this.colorIndex++ % COLORS.length] : ROLE_COLORS[role];
    const agent = {id, role, name, model: pick, color, status: 'running', log: [], focus: null, startedAt: Date.now(), ...(parent && {parent: parent.id, parentName: parent.name}), ...(purpose && {purpose})};
    this.agents.set(id, agent);
    this.saveAgents();
    this.log({agent: name, agentId: id, role, kind: 'start', model: agent.model, detail: purpose ?? (parent ? `Started by ${parent.name}` : `${role} started`), ...(parent && {parent: parent.name})});
    this.emit('agent', {...agent});
    if (this.iter && isLead(agent)) this.update(agent, {type: 'text', text: `${this.iter.label()} started`});
    return agent;
  }

  // Remember how to redo an agent's job so a failed card can offer Retry.
  // fn re-runs the job in this session; job is the same work as plain data, saved with the card so it survives a restart
  retryable(agent, fn, job) {
    agent.retryable = true;
    if (job) (agent.job = job), (agent.continuable = CONTINUABLE.has(job.kind));
    this.retries.set(agent.id, fn);
  }

  runJob({kind, args}) {
    if (kind === 'plan') return this.plan(args).then((plan) => (this.emit('plan', plan), plan));
    if (kind === 'scene') return this.buildScene(args.shot, args.style, args.notes, args.assets).then(() => P.commit(this.dir, `Retry: ${args.shot.name}`));
    if (kind === 'review') return this.review(args.shots, args.style).then(() => P.commit(this.dir, 'Retry: review'));
    if (kind === 'edit') return this.edit({...args, selection: (args.selection ?? []).filter((id) => this.project.clips.some((c) => c.id === id))});
    if (kind === 'specialist') return this.specialist(args);
    if (kind === 'inspire') return this.inspire(args);
    if (kind === 'orchestrate') return this.orchestrate(args);
    if (kind === 'soundtrack') return this.soundtrack(args);
    if (kind === 'direct') return this.directReel(args);
    if (kind === 'visual') return this.visualDirect(args);
    if (kind === 'slop') return this.slopKill(args);
    throw new Error(`Unknown job ${kind}`);
  }

  // The same job, told that part of it is already done: what the agent said and did last, and to finish the rest.
  continued(a) {
    const said = a.log.filter((e) => e.type === 'text' && e.text).slice(-5).map((e) => `- ${e.text.slice(0, 600)}`).join('\n');
    const steps = [...new Set(a.log.filter((e) => e.type === 'tool').slice(-25).map((e) => `${(e.tool ?? '').replace(/^mcp__\w+?__/, '')}${e.file ? ` ${path.basename(e.file)}` : ''}`))].join(', ');
    const lead = `CONTINUE AN UNFINISHED RUN. The previous ${a.name} run ${a.status === 'error' ? 'was stopped before it finished' : 'ended'}. Everything it changed is already on the timeline and in the project: check get_timeline first, keep the finished work and do only what is left. Do not start over.${said ? `\nIts last messages:\n${said}` : ''}${steps ? `\nIts last steps: ${steps}` : ''}\n\nThe original task:\n`;
    const {kind, args} = a.job;
    if (kind === 'orchestrate') return {kind, args: {...args, goal: lead + args.goal}};
    if (kind === 'edit') return {kind, args: {...args, instruction: lead + args.instruction}};
    if (kind === 'specialist') return {kind, args: {...args, task: lead + args.task}};
    if (kind === 'visual') return {kind, args: {...args, task: lead + args.task}};
    return a.job;
  }

  // Replaces the failed card with a fresh run of the same job.
  // Take one finished or stopped card off the list.
  removeAgent(id) {
    const a = this.agents.get(id);
    if (!a) return;
    if (a.status === 'running') throw new Error('Stop it first: it is still working');
    this.agents.delete(id);
    this.retries.delete(id);
    this.saveAgents(true);
    this.emit('agents-cleared', [...this.agents.keys()]);
  }

  // mode "again": the exact job from scratch (the old card is replaced). "continue": finish what a stopped run left (the old card stays).
  async retry(id, {mode = 'again'} = {}) {
    const a = this.agents.get(id);
    if (!a) throw new Error('This agent is gone');
    if (a.status === 'running') throw new Error('This agent is still running');
    let fn;
    if (mode === 'continue') {
      if (!a.job || !CONTINUABLE.has(a.job.kind)) throw new Error(`${a.name} can only be run again from the start`);
      const job = this.continued(a);
      fn = () => this.runJob(job);
    } else {
      fn = this.retries.get(id) ?? (a.job && (() => this.runJob(a.job)));
      if (!fn) throw new Error('This agent has no saved job to run again');
      this.retries.delete(id);
    }
    // the run's first agent of the same role reuses this card (see spawn)
    this.reuseCard = {id, role: a.role, mode};
    try {
      return await fn();
    } finally {
      if (this.reuseCard?.id === id) this.reuseCard = null;
      this.unqueue(id);
    }
  }

  // A Run again / Continue waiting its turn: the card says so instead of a new card appearing.
  markQueued(id, mode) {
    const a = this.agents.get(id);
    if (!a || a.status === 'running') return;
    a.queued = mode === 'continue' ? 'Continue' : 'Run again';
    this.emit('agent', {...a, log: a.log.slice(-60)});
  }

  unqueue(id) {
    const a = this.agents.get(id);
    if (!a?.queued) return;
    delete a.queued;
    this.emit('agent', {...a, log: a.log.slice(-60)});
  }

  update(agent, event) {
    const base = {agent: agent.name, agentId: agent.id, role: agent.role};
    // what the run was offered (tools, skills, MCP servers): activity log only, not the card
    if (event.type === 'init') return void this.log({...base, kind: 'init', model: event.model, detail: `${event.tools} tools; skills offered: ${event.skills.length}${event.mcp.length ? `; mcp: ${event.mcp.join(', ')}` : ''}`, skills: event.skills});
    // the plan could not run the chosen model: the run moved to a fallback
    if (event.type === 'model') {
      agent.model = event.model;
      event = {type: 'text', text: event.text};
    }
    if (event.type === 'focus') agent.focus = event.clipId;
    else agent.log.push({...event, at: Date.now()});
    if (event.type === 'tool') this.log({...base, kind: event.tool === 'Skill' ? 'skill' : 'tool', detail: `${event.tool.replace(/^mcp__\w+?__/, '')}${event.file ? ` ${event.file}` : ''}`});
    if (event.type === 'text') this.log({...base, kind: 'note', detail: event.text});
    if (event.type === 'done') this.log({...base, kind: 'done', model: agent.model, detail: `Finished${event.ms ? ` in ${Math.round(event.ms / 1000)}s` : ''}`, ...(event.cost && {cost: event.cost}), ...(event.usage && {usage: event.usage}), ...(event.turns && {turns: event.turns})});
    if (event.type === 'error') this.log({...base, kind: 'error', model: agent.model, detail: event.text, ...(event.usage && {usage: event.usage})});
    if (event.type === 'ask') this.log({...base, kind: 'ask', detail: event.text});
    if (event.type === 'user' || event.type === 'answer') this.log({...base, kind: 'reply', detail: event.text});
    if (event.type === 'done') agent.status = 'done';
    if (event.type === 'error') agent.status = 'error';
    if (agent.status !== 'running' && agent.question) this.questions.get(agent.question.id)?.done('(The agent stopped before you answered.)');
    this.emit('agent', {...agent, log: agent.log.slice(-60)});
    this.saveAgents(event.type === 'done' || event.type === 'error');
  }

  // ---- iterations: one clock per job (core/iterations.mjs) ----
  // A job started inside another one shares its clock.
  async iterated(opts, fn) {
    if (this.iter) return fn();
    const running = () => [...this.agents.values()].filter((a) => a.status === 'running');
    const leads = () => running().filter(isLead);
    const tell = (text) => leads().forEach((a) => this.update(a, {type: 'text', text}));
    const timers = [];
    this.judgedClean = false;
    const it = (this.iter = new Iterations({
      ...opts,
      onClock: (face) => this.emit('clock', face),
      onStart: () => tell(`${it.label()} started`),
      onTimeUp: (n) => {
        for (const a of running()) {
          // a Scout the user started on its own is not part of this job
          if (isLead(a) || (a.role === 'scout' && !a.parent)) continue;
          // a story plan that is nearly written is worth more than a clean cut: it may finish during iteration 1
          if (!n && a.name === 'Story Architect') continue;
          this.stoppers?.get(a.id)?.abort();
          if (a.question) this.answer(a.question.id, '(no answer: the iteration ran out of time)');
          this.update(a, {type: 'error', text: `${n ? `Iteration ${n}` : 'Preparation'} ran out of time. What was finished is kept.`});
        }
      },
      onOver: () => {
        tell('All iterations are finished: writing the report');
        // a lead that does not finish by itself is ended, the Director before whoever waits for it
        const end = (list) => list.forEach((a) => ((a.capped = true), this.stoppers?.get(a.id)?.abort()));
        const grace = opts?.grace ?? GRACE_MS;
        timers.push(setTimeout(() => {
          const nested = leads().filter((a) => a.parent);
          end(nested.length ? nested : leads());
          if (nested.length) timers.push(setTimeout(() => end(leads()), grace));
        }, grace));
      },
    }));
    try {
      return await fn();
    } finally {
      it.close();
      timers.forEach(clearTimeout);
      this.iter = null;
      this.emit('clock', null);
    }
  }

  // stops with everything, and when the current iteration runs out of time
  runSignal() {
    return this.iter ? AbortSignal.any([this.abort.signal, this.iter.signal]) : this.abort.signal;
  }

  // ---- talking with agents ----

  // A step of the reel is finished: the user watches it and either continues or says what to change first.
  // Returns the changes they asked for, or null to carry on. Each step stops once per run of the agent, and only
  // when the user asked for it in Settings: then it waits for them, however long that takes.
  async checkpoint(agent, key, what, next) {
    if (!this.stepByStep || this.noStops || this.iter?.over || (agent.checked ??= []).includes(key)) return null;
    agent.checked.push(key);
    const a = (await this.ask(agent, `${what} is done. Play it in the preview. Continue to ${next}, or write what you want changed first.`, ['Continue', 'Continue without stopping again'], {wait: Infinity})).trim();
    if (/^continue without/i.test(a)) this.noStops = true;
    return !a || a.startsWith('(') || /^continue\b/i.test(a) ? null : a;
  }
  reviewed(note) {
    return note ? {userReview: `The user watched this step and wants this changed before you move on. Do it now, then continue: ${note}`} : {};
  }

  // An agent asks the user and waits; the answer comes back as its tool result. Stop ends the wait. During a job on
  // the clock it waits a minute and a half, then the agent decides itself: a video never stands still on a question.
  // After one question nobody answered, the next ones wait only a moment: the user is away.
  ask(agent, question, options = [], {wait = !this.iter ? Infinity : this.iter.away ? ASK_MS / 6 : ASK_MS} = {}) {
    const id = `q${Date.now().toString(36)}${this.questions.size}`;
    const signal = this.abort.signal;
    const it = this.iter;
    it?.pause();
    return new Promise((resolve) => {
      let late;
      const done = (answer) => {
        if (!this.questions.delete(id)) return;
        clearTimeout(late);
        it?.resume();
        signal.removeEventListener('abort', stop);
        agent.question = null;
        if (agent.status === 'running') this.update(agent, {type: 'answer', text: answer});
        resolve(answer);
      };
      const stop = () => done('(The user stopped the run before answering.)');
      signal.addEventListener('abort', stop, {once: true});
      if (Number.isFinite(wait)) late = setTimeout(() => (it && (it.away = true), done(NO_ANSWER)), wait);
      this.questions.set(id, {agentId: agent.id, done});
      agent.question = {id, text: question, options: options.slice(0, 6)};
      this.update(agent, {type: 'ask', text: question});
      this.emit('ask', {agentId: agent.id, name: agent.name, question});
    });
  }

  answer(id, text) {
    const q = this.questions.get(id);
    if (!q) throw new Error('This question was already answered');
    q.done(String(text ?? '').trim().slice(0, 20000) || '(no answer)');
  }

  // A note to a running agent: answers its open question, or reaches it with its next tool result.
  message(agentId, text) {
    const a = this.agents.get(agentId);
    const note = String(text ?? '').trim().slice(0, 20000);
    if (!note) throw new Error('Write a message first');
    if (!a || a.status !== 'running') throw new Error('This agent has finished; @mention it in the chat to give it new work');
    if (a.question) return this.answer(a.question.id, note);
    (a.inbox ??= []).push(note);
    this.update(a, {type: 'user', text: note});
    // an agent that has handed the work down only hears its notes when that work comes back, which can be an hour:
    // the note also goes to whoever is working for it right now, so a change asked mid-run is made mid-run
    // (Builders and the Reviewer have no way to hear a note: they work from one brief)
    const below = (id) => [...this.agents.values()].filter((x) => x.parent === id && x.status === 'running' && !['builder', 'reviewer'].includes(x.role));
    let at = below(a.id), seen = new Set([a.id]);
    while (at.length) {
      for (const w of at) {
        if (seen.has(w.id)) continue;
        seen.add(w.id);
        if (w.question) continue;
        (w.inbox ??= []).push(`(Sent to the ${a.name}, who is waiting for your work.) ${note}\nIf it concerns what you are doing, apply it now. If it is outside your job, carry on: the ${a.name} has it too.`);
        this.update(w, {type: 'user', text: note});
      }
      at = at.flatMap((w) => below(w.id)).filter((w) => !seen.has(w.id));
    }
  }

  agentLog(agentId) {
    return this.agents.get(agentId)?.log ?? [];
  }

  // Every agent with tools can ask the user, and hears the user's notes with its next tool result.
  withUser(agent, tools) {
    const ask = tool('ask_user', 'Ask the user and wait for the answer. Use it when you are blocked (missing footage or permission, a tool you lack, conflicting instructions) or a choice is truly theirs; give short options when the answer is a choice. Then carry on with the answer: never end a run without output just to report a problem.', {
      question: z.string().min(3).describe('One clear question with the context the user needs to answer it'),
      options: z.array(z.string()).max(6).optional().describe('Suggested answers shown as buttons; the user can also write their own'),
    }, guard(async ({question, options}) => ({answer: await this.ask(agent, question, options ?? [])})));
    return [...tools, ask].map((t) => ({...t, ...(SIDE_BY_SIDE.has(t.name) && {annotations: {...t.annotations, readOnlyHint: true}}), handler: async (args, extra) => {
      const it = this.iter;
      if (it?.over) return {content: [{type: 'text', text: OVER}]};
      // no step outlives its iteration; waiting for the user or for the Director (who has the same clock) is not a step
      let r = it && !['ask_user', 'hand_to_director'].includes(t.name) ? await it.race(Promise.resolve(t.handler(args, extra))) : await t.handler(args, extra);
      if (r === Iterations.TIME_UP) r = {content: [{type: 'text', text: 'This step ran out of time and was stopped. What it finished is kept: check get_timeline before you redo anything.'}], isError: true};
      if (it) r = {...r, content: [...(r.content ?? []), {type: 'text', text: it.note(agent.id)}]};
      const news = agent.news?.splice(0) ?? [];
      if (news.length) r = {...r, content: [...(r.content ?? []), {type: 'text', text: news.join('\n')}]};
      const notes = agent.inbox?.splice(0) ?? [];
      return notes.length ? {...r, content: [...(r.content ?? []), {type: 'text', text: `Message from the user while you work (follow it):\n${notes.join('\n')}`}]} : r;
    }}));
  }

  async drive(agent, stream, onTool) {
    let result;
    let said = '';
    const stop = this.stoppers?.get(agent.id)?.signal;
    try {
      for await (const e of untilStopped(stream, stop)) {
        if (e.type === 'tool') onTool?.(e);
        // an agent writing a scene file: its cursor goes to that motion graphic on the stage and the timeline
        if (e.type === 'tool' && /^(Edit|Write|MultiEdit)$/.test(e.tool) && e.file) {
          const name = e.file.match(/scenes\/([A-Za-z0-9]\w*)\.html$/)?.[1];
          const c = name && this.project.clips.find((x) => x.type === 'scene' && x.scene === name);
          if (c) this.emit('gesture', {id: `${agent.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, agentId: agent.id, name: agent.name, role: agent.role, color: agent.color, kind: 'update', clipId: c.id, from: {start: c.start, duration: c.duration, track: c.track}, to: {start: c.start, duration: c.duration, track: c.track}, scene: name});
        }
        this.update(agent, e);
        if (e.type === 'text') said = e.text;
        if (e.type === 'done') result = {...e, text: said};
        if (e.type === 'error') throw new Error(e.text);
      }
      if (!result) throw new Error('Agent ended without a result');
      return result;
    } catch (err) {
      // ended by the clock after the last iteration: the job is complete with what it has
      if (agent.capped && !agent.stopped && !this.abort.signal.aborted) {
        this.update(agent, {type: 'done'});
        return {type: 'done', text: said};
      }
      if (agent.status === 'running') this.update(agent, {type: 'error', text: this.abort.signal.aborted || agent.stopped ? 'Stopped' : err.message});
      throw err;
    }
  }

  stopAll() {
    this.abort.abort();
    this.abort = new AbortController();
    for (const a of this.agents.values()) if (a.status === 'running') this.update(a, {type: 'error', text: 'Stopped'});
  }

  // Quit: stop every agent and refuse new ones, so queued builders and fixes don't start after the abort.
  close() {
    this.closed = true;
    this.queue.cancelQueued();
    this.stopAll();
    this.saveAgents(true);
    this.flushed = true;
  }

  clearFinished() {
    for (const [id, a] of this.agents) if (a.status !== 'running') (this.agents.delete(id), this.retries.delete(id));
    this.saveAgents(true);
    this.emit('agents-cleared', [...this.agents.keys()]);
  }

  // Each agent gets its own stop switch, wired to Stop all: stopping one agent ends only its run.
  // topic: the job's own words; the skills offered are routed by it (core/skills.mjs rankSkills)
  common(agent, topic, {generate = false} = {}) {
    let abortController = this.abort;
    if (agent) {
      abortController = new AbortController();
      const all = this.abort.signal;
      const onAll = () => abortController.abort();
      if (all.aborted) abortController.abort();
      else all.addEventListener('abort', onAll, {once: true});
      (this.stoppers ??= new Map()).set(agent.id, abortController);
      abortController.signal.addEventListener('abort', () => (all.removeEventListener('abort', onAll), this.stoppers.get(agent.id) === abortController && this.stoppers.delete(agent.id)), {once: true});
    }
    const extra = skillOptions(this.disabledSkills, {role: agent?.role === 'editor' && agent?.name !== 'Editor' ? 'editor' : agent?.role, capabilities: agent?.capabilities, topic, requires: {higgsfield: !!this.higgsfield?.ready}});
    if (generate && agent) Object.assign(extra, this.generators(agent));
    // licensed music and sound effects for the agents that score and cut the video
    if (agent && AUDIO_ROLES.has(agent.role)) {
      for (const es of [this.soundLibrary(agent), this.ears()]) {
        if (!es.connectors) continue;
        extra.connectors = {servers: {...extra.connectors?.servers, ...es.connectors.servers}, tools: [...(extra.connectors?.tools ?? []), ...es.connectors.tools]};
        extra.systemAddendum = [extra.systemAddendum, es.systemAddendum].filter(Boolean).join('\n\n');
      }
    }
    // a locked character reaches every agent, so no shot drifts from the look
    const lock = this.characterNote();
    if (lock) extra.systemAddendum = [extra.systemAddendum, lock].filter(Boolean).join('\n\n');
    if (agent && EFFORT[agent.role]) extra.effort = EFFORT[agent.role];
    return {cwd: this.dir, auth: this.auth, abortController, extra};
  }

  // the locked characters' images, handed to builders like user assets so they can use them as public/ files
  characterAssets(have = []) {
    const srcs = (this.project.characters ?? []).flatMap((c) => [c.cutout, ...c.refs]).filter(Boolean);
    return this.resolveAssets([...new Set(srcs)].filter((s) => !have.some((a) => a.src === s)));
  }

  // What every agent is told while characters are locked (project.characters, set with lock_character).
  characterNote() {
    const cs = this.project.characters ?? [];
    if (!cs.length) return '';
    return `Character lock: these characters must look exactly the same in every shot (face style, hair, outfit, colours, accessories, proportions). Never redesign them.
${cs.map((c) => `- ${c.name}: ${c.description || '(see the references)'}. References: ${c.refs.join(', ')}${c.cutout ? `; clean cut-out: ${c.cutout}` : ''}`).join('\n')}
- Generating (Higgsfield): upload the references with upload_to_higgsfield and pass them as the first references of every generation that shows the character; say in the prompt what to take from them (look and outfit) and what to ignore (backdrop).
- Motion graphics: use the cut-out (or the reference) as <img src="public/...">, never a redrawn version.
- Frame treatments (aura, blank frames) go on the locked main character's cut-out.`;
  }

  // lock_character / unlock_character for the agents that plan, edit or generate
  characterTools(agent) {
    const edit = (label, fn) => this.apply(fn, `${agent.name}: ${label}`, agent);
    return [
      tool('lock_character', 'Lock a recurring character (the main character, a mascot, a presenter) so every agent keeps their look identical across shots: the references go into every generation and every brief. Use images from the media bin; cutout=true also makes a clean transparent cut-out of the first reference.', {
        name: z.string().min(1).max(40), description: z.string().max(1000).describe('The look in words: hair, outfit top to bottom, colours, accessories, proportions'),
        refs: z.array(z.string()).min(1).max(6).describe('Media bin images (src) that show the character'), cutout: z.boolean().optional(),
      }, guard(async ({name, description, refs, cutout}) => {
        let cut;
        if (cutout) {
          const r = await this.cutout([refs[0]], {subject: 'person', prefix: 'char', actor: agent, say: (text) => this.update(agent, {type: 'text', text})});
          cut = r.find((x) => x.width)?.src;
        }
        const others = (this.project.characters ?? []).filter((c) => c.name.toLowerCase() !== name.toLowerCase());
        edit(`lock character ${name}`, (p) => T.setCharacters(p, [...others, {name, description, refs, ...(cut && {cutout: cut})}]));
        return {locked: this.project.characters};
      })),
      tool('unlock_character', 'Remove a locked character.', {name: z.string()}, guard(async ({name}) => {
        edit(`unlock character ${name}`, (p) => T.setCharacters(p, (p.characters ?? []).filter((c) => c.name.toLowerCase() !== name.toLowerCase())));
        return {locked: this.project.characters ?? []};
      })),
    ];
  }

  // Generation connectors for agents that can make media (Editor, Director, Orchestrator, generate specialists).
  // Higgsfield joins only while it is connected and has credits; the check refreshes in the background.
  generators(agent) {
    const hf = this.higgsfield;
    if (!hf?.connected) return {};
    if (Date.now() - (hf.status().checkedAt ?? 0) > 10 * 60 * 1000) hf.refresh().catch(() => {});
    if (!hf.ready || !hf.tools.length) return {};
    const {server, names} = hf.agentServer({
      dir: this.dir,
      importFile: async (file) => {
        const {media} = await this.importMedia([file], {actor: agent});
        return this.project.media.find((m) => m.src === media[0]) ?? {src: media[0]};
      },
      onSpend: (name) => this.log({agent: agent.name, agentId: agent.id, role: agent.role, kind: 'spend', detail: `higgsfield ${name}`}),
      roots: [path.join(builtinDir, 'skills'), path.join(pluginDir, 'skills')],
    });
    return {connectors: {servers: {higgsfield: server}, tools: names}, systemAddendum: HIGGSFIELD_RULES(hf.status())};
  }

  // Epidemic Sound for the music team, the Editor, the Director and the Orchestrator, while a key is connected.
  soundLibrary(agent) {
    const es = this.epidemic;
    if (!es?.connected) return {};
    if (Date.now() - (es.checkedAt ?? 0) > 30 * 60 * 1000) es.refresh().catch(() => {});
    if (!es.ready) return {};
    const {server, names} = es.agentServer({
      dir: this.dir,
      importFile: async (file) => {
        const {media} = await this.importMedia([file], {actor: agent});
        return this.project.media.find((m) => m.src === media[0]) ?? {src: media[0]};
      },
      onDownload: (name) => this.log({agent: agent.name, agentId: agent.id, role: agent.role, kind: 'note', detail: `epidemic ${name}`}),
    });
    return {connectors: {servers: {epidemic: server}, tools: names}, systemAddendum: EPIDEMIC_RULES};
  }

  // Earshot's ears (listening tools) for the agents that score and cut, while it is installed.
  ears() {
    const ea = this.earshot;
    if (!ea?.available) return {};
    const {server, names} = ea.agentServer();
    return {connectors: {servers: {earshot: server}, tools: names}, systemAddendum: EARSHOT_RULES};
  }

  // The sound gate for a file from outside (a search, Epidemic, the media bin). Without Earshot it passes: the
  // trim and level checks of prepareEffect still apply.
  async gateSound(file, {kind, query, source} = {}) {
    const ea = this.earshot;
    if (!ea?.available) return {ok: true, why: [], skipped: true};
    const sampleRate = await P.probe(file).then((x) => x.sampleRate ?? x.audioSampleRate).catch(() => undefined);
    try {
      return await ea.gate(file, {kind, query, source, sampleRate});
    } catch (err) {
      // a broken listener must not stop the edit: say so and let the file through
      return {ok: true, why: [], error: err.message};
    }
  }

  // Stop one running agent (and the agents it started). The rest of the team keeps working.
  stopAgent(id) {
    const a = this.agents.get(id);
    if (!a) throw new Error('This agent is gone');
    if (a.status !== 'running') return false;
    for (const kid of [...this.agents.values()].filter((x) => x.parent === id && x.status === 'running')) this.stopAgent(kid.id);
    a.stopped = true;
    this.stoppers?.get(id)?.abort();
    // an open question would keep it waiting forever
    if (a.question) this.answer(a.question.id, '(stopped by the user)');
    if (a.status === 'running') this.update(a, {type: 'error', text: 'Stopped'});
    return true;
  }

  // Director turns a brief + blended directions into a shot list for the user to approve.
  // Only media that is really in this project's bin can be handed to agents.
  resolveAssets(srcs = []) {
    return srcs.map((src) => this.refAsset(src) ?? this.project.media.find((m) => m.src === src)).filter(Boolean).map(({src, type, width, height, duration, file}) => ({src, type, width, height, duration, ...(file && {file})}));
  }

  // ---- reference images attached to a prompt: seen by the agents, never placed in the video ----
  get attachDir() {
    return path.join(this.dir, '.cache', 'attachments');
  }
  refAsset(src) {
    const m = /^ref:([\w.-]+\.jpg)$/.exec(String(src));
    if (!m) return null;
    const file = path.join(this.attachDir, m[1]);
    return fs.existsSync(file) ? {src, type: 'reference', file} : null;
  }
  // files from disk ({paths}) or pasted bytes ({data: [{name, base64}]}): a model-ready JPEG plus the original
  async attach({paths = [], data = []} = {}) {
    fs.mkdirSync(this.attachDir, {recursive: true});
    const out = [];
    const add = async (orig, name) => {
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const jpg = path.join(this.attachDir, `${id}.jpg`);
      await IM.toJpeg(orig, jpg);
      fs.writeFileSync(`${jpg}.json`, JSON.stringify({orig: path.basename(orig), name}));
      out.push({src: `ref:${id}.jpg`, name: String(name).slice(0, 80), thumb: `data:image/jpeg;base64,${fs.readFileSync(jpg).toString('base64')}`});
    };
    for (const f of paths.slice(0, IM.MAX_IMAGES)) {
      if (!IM.IMAGE_EXT.test(f) || !fs.existsSync(f)) throw new Error(`${path.basename(String(f))} is not an image`);
      const keep = path.join(this.attachDir, `orig-${Date.now().toString(36)}-${path.basename(f).replace(/[^\w.-]+/g, '_')}`);
      fs.copyFileSync(f, keep);
      await add(keep, path.basename(f));
    }
    for (const d of data.slice(0, IM.MAX_IMAGES)) {
      const buf = Buffer.from(String(d.base64 ?? ''), 'base64');
      if (!buf.length || buf.length > 25e6) throw new Error('That image is empty or over 25 MB');
      const ext = /png/.test(d.type ?? '') ? '.png' : /webp/.test(d.type ?? '') ? '.webp' : /gif/.test(d.type ?? '') ? '.gif' : '.jpg';
      const keep = path.join(this.attachDir, `orig-${Date.now().toString(36)}-pasted${ext}`);
      fs.writeFileSync(keep, buf);
      await add(keep, d.name || 'Pasted image');
    }
    return out;
  }
  // "Use in the video": the original of an attached reference goes into the media bin
  async attachToBin(src) {
    const r = this.refAsset(src);
    if (!r) throw new Error('That attachment is gone');
    let file = r.file;
    try {
      const o = JSON.parse(fs.readFileSync(`${r.file}.json`, 'utf8'));
      const orig = path.join(this.attachDir, path.basename(o.orig));
      // the full-quality original under its own name, so the bin shows "logo.png", not an id
      if (fs.existsSync(orig)) {
        file = path.join(this.attachDir, 'named', path.basename(o.name).replace(/[^\w.-]+/g, '_') || path.basename(orig));
        if (!IM.IMAGE_EXT.test(file)) file += path.extname(orig);
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.copyFileSync(orig, file);
      }
    } catch {}
    const {media} = await this.importMedia([file]);
    return media[0];
  }

  async plan({brief, directions = [], assets = []}) {
    const agent = this.spawn('director', 'Director');
    // a retried plan reaches the UI as an event, since the original request already returned
    this.retryable(agent, () => this.plan({brief, directions, assets}).then((plan) => (this.emit('plan', plan), plan)), {kind: 'plan', args: {brief, directions, assets}});
    const r = await this.drive(agent, director({...this.common(agent, brief), model: agent.model, rules: this.rules[agent.role], brief, directions, assets: this.resolveAssets(assets), project: JSON.parse(T.describe(this.project))}));
    // the plan carries its assets so the Builders get them when it is approved
    return {...r.output, assets};
  }

  // Builders make the approved shots in parallel, the Reviewer audits them, builders fix once.
  // every top-level build ends with the Slop Killer's check (afterJob skips nested runs)
  async build(args = {}) {
    const r = await this.iterated({}, () => this.buildRun(args));
    await this.afterJob('build', args);
    return r;
  }

  // left: receives the names of the scenes there was no time for
  async buildRun({plan, at, parent, left = []}) {
    // (parent, when a Director started it, is read by build() for the slop check)
    let start = at ?? T.projectDuration(this.project);
    // Under a Director the Editor may be cutting at the same moment: graphics over footage get a layer of their own, so
    // neither takes the other's place on the main track.
    const over = !!parent && this.project.media.some((m) => m.type === 'video');
    const place = (p, clip) => {
      if (!over) return T.addClip(p, clip);
      for (const t of p.tracks.filter((x) => x.kind === 'video' && x.name.startsWith('Graphics'))) {
        try {
          return T.addClip(p, {...clip, track: t.id});
        } catch {}
      }
      const {project, track} = T.addTrack(p, 'video');
      const n = p.tracks.filter((x) => x.name.startsWith('Graphics')).length;
      return T.addClip(T.updateTrack(project, track.id, {name: n ? `Graphics ${n + 1}` : 'Graphics'}), {...clip, track: track.id});
    };
    // a scene name is a file name and a JavaScript export: letters and digits, starting with a capital letter
    const sceneName = (raw) => {
      const n = String(raw).replace(/[^A-Za-z0-9]/g, '') || 'Scene';
      return /^[A-Z]/.test(n) ? n : /^[a-z]/.test(n) ? n[0].toUpperCase() + n.slice(1) : `S${n}`;
    };
    const shots = plan.shots.map((s) => ({...s, name: sceneName(s.name), was: s.name.replace(/[^A-Za-z0-9]/g, '')}));
    this.apply((p) => {
      let n = {...p, style: plan.style || p.style};
      for (const s of shots) {
        let existing = n.clips.find((c) => c.type === 'scene' && c.scene === s.name);
        // a scene built under its old digit-first name keeps its place and takes the valid name
        const old = !existing && s.was !== s.name && n.clips.find((c) => c.type === 'scene' && c.scene === s.was);
        if (old) {
          const from = P.sceneFile(this.dir, s.was);
          if (fs.existsSync(from)) fs.writeFileSync(P.sceneFile(this.dir, s.name), P.renameScene(fs.readFileSync(from, 'utf8'), s.was, s.name)), fs.rmSync(from);
          n = {...n, clips: n.clips.map((c) => (c.id === old.id ? {...c, scene: s.name, name: c.name === s.was ? s.name : c.name} : c))};
          existing = n.clips.find((c) => c.id === old.id);
        }
        if (existing) {
          n = T.updateClip(n, existing.id, {brief: s.brief});
          s.clipId = existing.id;
        } else {
          const r = place(n, {type: 'scene', scene: s.name, name: s.name, brief: s.brief, start: s.start ?? start, duration: s.durationInFrames});
          n = r.project;
          s.clipId = r.clip.id;
          start = r.clip.start + s.durationInFrames;
        }
      }
      return n;
    }, `Plan: ${plan.title}`);

    const assets = this.resolveAssets(plan.assets);
    const todo = new Set(shots), all = this.abort.signal;
    let ended;
    do {
      const signal = this.iter?.signal;
      await pool([...todo], this.concurrency, async (s) => {
        if (!signal?.aborted && (await this.buildScene(s, plan.style, undefined, assets, parent))) todo.delete(s);
      });
      ended = !!signal?.aborted;
      // out of time: a build of its own goes on with the rest in the next iteration; a Director decides for itself
    } while (ended && !parent && todo.size && !this.iter.over);
    if (all.aborted) throw new Error('Stopped'); // no review after Stop
    left.push(...[...todo].map((s) => s.name));
    // on its own, the review and its fixes are the next iteration
    if (!parent && !ended) this.iter?.next();
    // under a Director the Builders have looked at their own frames and the Critic judges the scenes in the cut: a
    // Reviewer in between would look at the same pictures a third time
    if (!parent && !this.iter?.over) await this.review(shots, plan.style, parent);
    P.syncScenes(this.dir);
    return P.commit(this.dir, `Generate: ${plan.title}`);
  }

  // Old (Remotion) scenes on the timeline, rebuilt as HyperFrames scenes by builders. A scene that still fails the
  // scene check afterwards is marked needsRebuild (its clip shows a placeholder and exports transparent).
  async convertScenes() {
    const todo = Mig.pending(this.dir, this.project);
    if (!todo.length) return {converted: [], failed: []};
    const shots = todo.map((t) => {
      const c = this.project.clips.find((x) => x.id === t.clipId);
      return {name: t.name, clipId: t.clipId, brief: c?.brief || `The ${t.name} scene, as it was`, durationInFrames: c?.duration ?? 90, source: fs.readFileSync(t.file, 'utf8')};
    });
    await pool(shots, this.concurrency, (s) => this.buildScene(s, this.project.style ?? '', Mig.conversionNotes(s.name, s.source)));
    const converted = [], failed = [];
    for (const s of shots) ((fs.existsSync(P.sceneFile(this.dir, s.name)) && !(await P.checkScene(this.dir, s.name)).length) ? converted : failed).push(s.name);
    this.apply((p) => ({...p, clips: p.clips.map((c) => (c.type === 'scene' && (failed.includes(c.scene) || converted.includes(c.scene)) ? {...c, needsRebuild: failed.includes(c.scene) || undefined} : c))}), `Converted ${converted.length} scene${converted.length === 1 ? '' : 's'} to HyperFrames`);
    this.emit('scenes');
    await P.commit(this.dir, `Convert scenes to HyperFrames: ${converted.join(', ') || 'none'}${failed.length ? ` (failed: ${failed.join(', ')})` : ''}`);
    return {converted, failed};
  }

  pendingConversion() {
    return Mig.pending(this.dir, this.project).map((t) => t.name);
  }

  async buildScene(shot, style, notes, assets = [], parent) {
    const agent = this.spawn('builder', `Builder · ${shot.name}`, {parent, purpose: shot.brief?.slice(0, 4000)});
    this.retryable(agent, () => this.buildScene(shot, style, notes, assets).then(() => P.commit(this.dir, `Retry: ${shot.name}`)), {kind: 'scene', args: {shot, style, notes, assets}});
    this.update(agent, {type: 'focus', clipId: shot.clipId});
    const clip = this.project.clips.find((c) => c.id === shot.clipId);
    const {fps, width, height} = this.project;
    const look = this.sceneEyes(agent, shot);
    // frames from the user's top reels for this scene, so the Builder sees the bar it has to meet
    let refs = [];
    try {
      refs = TB.refsFor(TB.readCards(), {brief: `${shot.brief}\n${notes ?? ''}`, style, exemplars: SP.readStory(this.dir)?.exemplars ?? []});
      if (refs.length) this.update(agent, {type: 'text', text: `Looking at ${refs.length} Taste Base reference${refs.length > 1 ? 's' : ''}: ${refs.map((r) => r.label.match(/"([^"]+)"/)?.[1] ?? 'reference').join(', ')}`});
    } catch {}
    try {
      const run = (extraNotes) => this.drive(agent, worker({...this.common(agent, `${shot.brief}\n${notes ?? ''}`), model: agent.model, rules: this.rules[agent.role], style, shot: {...shot, durationInFrames: clip?.duration ?? shot.durationInFrames}, fps, width, height, notes: [notes, extraNotes, this.timeNote(), AD.addonNotes(`${shot.brief}\n${notes ?? ''}`)].filter(Boolean).join('\n\n'), assets: [...assets, ...this.characterAssets(assets)], refs, mcpServers: {scene: look.server}, mcpTools: look.names}));
      await run();
      const footage = this.sceneFootage({only: shot.clipId, say: (text) => this.update(agent, {type: 'text', text})}).catch(() => {});
      await (this.iter ? this.iter.race(footage) : footage);
      if (agent.status === 'error') return false; // stopped, or out of time
      // a scene that breaks the render contract breaks the preview and export: send it straight back once
      const bad = await P.checkScene(this.dir, shot.name);
      if (bad.length) {
        this.update(agent, {type: 'text', text: `Fixing ${bad.length} problem${bad.length > 1 ? 's' : ''} in the scene file`});
        await run(`scenes/${shot.name}.html breaks the scene rules:\n${bad.map((b) => `- ${b}`).join('\n')}\nFix every one, then preview again.`);
      }
      return true;
    } catch {
      return false; // already shown on the agent's card; other builders keep going
    } finally {
      P.syncScenes(this.dir);
      this.emit('scenes');
    }
  }

  // A builder's own eyes: render its scene where it sits on the timeline (footage under it, captions over it) and
  // look before finishing. Builders used to hand in scenes unseen; the Reviewer was the only one who looked.
  sceneEyes(agent, shot) {
    let looks = 0;
    const jpeg = (file) => ({type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: 'image/jpeg'});
    const tools = [
      tool('check_scene', 'Check your scene file against the render contract (HyperFrames lint plus the scene rules): returns each problem with its fix, or "No problems". Cheap: call it before preview_scene.', {}, async () => {
        const bad = await P.checkScene(this.dir, shot.name);
        return {content: [{type: 'text', text: bad.length ? bad.map((b) => `- ${b}`).join('\n') : 'No problems.'}]};
      }),
      tool('preview_scene', 'Render 4 frames of your scene as it plays on the timeline (footage under it, captions over it) and look at them. Call it once after writing the scene; fix what looks wrong; call it once more after a fix. Returns the frames, or the render error if the scene does not compile.', {}, async () => {
        if (++looks > (this.iter ? 2 : 3)) return {content: [{type: 'text', text: 'Preview limit for this run reached: finish now.'}]};
        P.syncScenes(this.dir);
        const c = this.project.clips.find((x) => x.id === shot.clipId);
        if (!c) return {content: [{type: 'text', text: 'The scene is not on the timeline (it may have been deleted).'}], isError: true};
        const at = [0.1, 0.4, 0.7, 0.95].map((f) => Math.min(c.start + c.duration - 1, c.start + Math.round(c.duration * f)));
        try {
          await this.sceneFootage({only: c.id, say: (text) => this.update(agent, {type: 'text', text})});
          const stills = await renderStills(this.dir, this.project, at, {width: 400, sub: `preview-${shot.name}`});
          this.update(agent, {type: 'text', text: `Looked at its frames (${looks})`});
          return {content: [{type: 'text', text: `Frames of your scene at scene frames ${at.map((f) => f - c.start).join(', ')} of ${c.duration}, in order:`}, ...stills.map((st) => jpeg(st.file))]};
        } catch (err) {
          return {content: [{type: 'text', text: `The scene failed to render: ${String(err.message).slice(0, 1500)}`}], isError: true};
        }
      }),
    ];
    return {server: createSdkMcpServer({name: 'scene', version: '1.0.0', timeout: 10 * 60 * 1000, tools}), names: tools.map((t) => `mcp__scene__${t.name}`)};
  }

  // A Builder has no tool that tells it the time, so its brief does.
  timeNote() {
    const left = this.iter && Math.floor(this.iter.remaining() / 1000) - 10;
    return left > 0 ? `Time: about ${left} seconds. Decide the design first, write the whole scene in one go, check_scene and preview_scene once, fix what is off, finish. A scene that is not finished in time is stopped where it is.` : '';
  }

  async review(shots, style, parent) {
    const built = shots.filter((s) => fs.existsSync(P.sceneFile(this.dir, s.name)));
    if (!built.length) return;
    const agent = this.spawn('reviewer', 'Reviewer', {parent, purpose: `${built.length} scene${built.length > 1 ? 's' : ''} against the brief`});
    this.retryable(agent, () => this.review(shots, style).then(() => P.commit(this.dir, 'Retry: review')), {kind: 'review', args: {shots, style}});
    // stopping the Reviewer (or everything) also ends the work it is waiting on, so nothing upstream keeps waiting
    const stop = new AbortController(), all = this.runSignal();
    const watch = setInterval(() => (agent.stopped || agent.status !== 'running' || all.aborted) && stop.abort(), 500);
    watch.unref?.();
    try {
      this.update(agent, {type: 'text', text: 'Rendering frames to inspect…'});
      P.syncScenes(this.dir);
      const clips = built.map((s) => this.project.clips.find((c) => c.id === s.clipId)).filter(Boolean);
      // footage layers are a nicety for the frames: never wait on them for long
      await within(this.sceneFootage().catch(() => {}), 4 * 60 * 1000, stop.signal).catch(() => this.update(agent, {type: 'text', text: 'The subject layers are not ready; reviewing without them.'}));
      if (stop.signal.aborted) throw new Error('Stopped');
      await within(renderClipFrames(this.dir, this.project, clips, {signal: stop.signal}), Math.max(4, clips.length * 3) * 60 * 1000, stop.signal);
      const r = await this.drive(agent, reviewer({...this.common(agent, style), model: agent.model, rules: this.rules[agent.role], style, shots: built}), (e) => {
        const hit = built.find((s) => e.file.includes(s.name));
        if (hit) this.update(agent, {type: 'focus', clipId: hit.clipId});
      });
      const fixes = (r.output?.scenes ?? []).filter((s) => !s.ok && s.fix);
      await pool(fixes, this.concurrency, (f) => {
        const shot = built.find((s) => s.name === f.name);
        return shot && !all.aborted && this.buildScene(shot, style, `Reviewer found problems. Fix them:\n${f.fix}`, [], agent);
      });
    } catch (err) {
      // review is best-effort: a failed review must not lose the built scenes, and it must always end
      if (agent.status === 'running') this.update(agent, {type: 'error', text: agent.stopped || all.aborted ? 'Stopped' : `The review could not run: ${err.message}. The scenes are kept as built.`});
    } finally {
      clearInterval(watch);
    }
  }

  // ---- finishing: look, theme, transitions pass, captions, music, sound effects ----
  async soundFile(name, make) {
    const src = `media/${name}`;
    if (this.project.media.some((m) => m.src === src) && fs.existsSync(path.join(this.dir, 'public', src))) return this.project.media.find((m) => m.src === src);
    const file = path.join(this.dir, '.cache', 'sound', name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    await make(file);
    const {media} = await this.importMedia([file]);
    return this.project.media.find((m) => m.src === media[0]);
  }

  audioTrack(name, edit) {
    const t = this.project.tracks.find((x) => x.kind === 'audio' && x.name === name);
    if (t) return t.id;
    let id;
    edit(`add ${name} track`, (p) => {
      const r = T.addTrack(p, 'audio');
      id = r.track.id;
      return T.updateTrack(r.project, id, {name});
    });
    return id;
  }

  finishTools(agent, {edit} = {}) {
    edit ??= (label, fn) => this.apply(fn, `${agent.name}: ${label}`, agent);
    const fps = () => this.project.fps;
    const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
    const focus = (clipId) => this.update(agent, {type: 'focus', clipId});
    // Recorded CC0 effects from the pack; each use of a kind takes the next recording, so repeats don't sound identical.
    // The old synthesized effect is only a fallback for a kind the pack lacks.
    const placeSfx = async (kind, frame, volume = 0.5, {file: own, peak: ownPeak, name: ownName, bank, dur, apex} = {}) => {
      const used = this.project.clips.filter((c) => c.role === 'sfx' && c.name === `SFX ${kind}`).length;
      // Earshot's bank first: a designed take measured on pro films, a new one for every use of the kind
      const ea = this.earshot;
      const pick = !own && ea?.available ? (bank ? {sound: bank} : await ea.pick(kind, used).catch(() => null)) : null;
      if (pick) {
        try {
          const tag = `${pick.sound.replace(/[^\w]+/g, '-')}${pick.seed ? `-s${pick.seed}` : ''}${dur ? `-d${Math.round(dur * 100)}` : ''}${apex ? `-a${Math.round(apex * 100)}` : ''}`;
          const out = path.join(this.dir, '.cache', 'earshot', `es-${tag}.wav`);
          const r = fs.existsSync(`${out}.json`) ? JSON.parse(fs.readFileSync(`${out}.json`, 'utf8')) : await ea.render(pick.sound, out, {seed: pick.seed, dur, apex});
          fs.writeFileSync(`${out}.json`, JSON.stringify(r));
          own = r.file;
          ownPeak = r.peak;
          ownName = `sfx-${tag}.wav`;
        } catch (err) {
          if (bank) throw err;
        }
      }
      const t = own ? null : FX.take(kind, used);
      let m, peak;
      if (own) (m = await this.soundFile(ownName, (file) => fs.copyFileSync(own, file))), (peak = ownPeak);
      else if (t) (m = await this.soundFile(`sfx-${kind}-${path.basename(t.file, '.mp3')}.mp3`, (file) => fs.copyFileSync(t.path, file))), (peak = t.peak);
      else {
        if (!SFX[kind]) throw new Error(`No ${kind} sound effect; use search for anything else`);
        // the code-synthesized effects are the cheap sound: never in a video once Earshot is installed
        if (ea?.available) throw new Error(`No good ${kind} effect available; use search with precise words or an Epidemic effect`);
        m = await this.soundFile(`sfx-${kind}.wav`, (file) => {
          const r = makeSfx(kind);
          writeWav(file, r.L, r.R);
        });
        peak = SFX[kind].peak;
      }
      const len = Math.max(1, Math.round(m.duration * fps()));
      const start = Math.max(0, frame - Math.round(peak * fps()));
      const track = this.audioTrack('SFX', edit);
      try {
        return edit(`sfx ${kind} at ${frame}`, (p) => T.addClip(p, {type: 'audio', src: m.src, name: `SFX ${kind}`, role: 'sfx', track, start, duration: len, sourceDuration: len, trimBefore: 0, volume})).clip.id;
      } catch {
        // the SFX lane is busy there: put it on any free audio track
        return edit(`sfx ${kind} at ${frame}`, (p) => T.addClip(p, {type: 'audio', src: m.src, name: `SFX ${kind}`, role: 'sfx', start, duration: len, sourceDuration: len, trimBefore: 0, volume})).clip.id;
      }
    };
    return [
      ...this.characterTools(agent),
      tool('set_theme', `Brand theme every motion graphic and the captions use (scenes read it with useTheme()). Set it once, before graphics are built. Pick fonts for the mood of the video (see the font guide in your instructions); never default to Inter. The user's own fonts: ${P.listUserFonts().map((f) => f.name).join(', ') || 'none'}.`, {
        accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), accent2: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), bg: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), surface: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), text: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), muted: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        font: z.string().optional().describe('Display / headline font'), body: z.string().optional().describe('Body / caption-detail font'),
      }, guard(async (theme) => {
        const ok = allFonts(P.listUserFonts().map((f) => f.name));
        for (const k of ['font', 'body']) if (theme[k] && !ok.includes(theme[k])) throw new Error(`Unknown font "${theme[k]}". Pick one of: ${ok.join(', ')}`);
        edit('theme', (p) => T.setTheme(p, theme));
        return this.project.theme;
      })),
      tool('set_look', `The finish over all the footage: a colour grade, film grain, vignette. grade names a starting point: ${GR.GRADE_GUIDE}. The sliders then move it: exposure (stops, -1.5 to 1.5), contrast and saturation (multipliers, 1 = as graded), temperature (-1 cold to 1 warm), tint (-1 green to 1 magenta), fade (0-1: lifts the blacks to a matte finish), and split-toning with shadows / highlights colours mixed by split (0-1). Grade for the skin first: if the face goes orange, grey or green the grade is wrong, pull temperature, saturation or split back. subject "natural" leaves cut-out speakers in their real colour while the room takes the grade. Subtle wins (grain 0.3-0.5, vignette 0.3-0.5, split under 0.5). One grade for the whole video; use grade_clip only to match a shot that was filmed differently.`, {
        grade: z.enum(T.GRADES).optional(), grain: z.number().min(0).max(1).optional(), vignette: z.number().min(0).max(1).optional(), contrast: z.number().min(0.5).max(1.6).optional(), saturation: z.number().min(0).max(2).optional(),
        exposure: z.number().min(-1.5).max(1.5).optional(), temperature: z.number().min(-1).max(1).optional(), tint: z.number().min(-1).max(1).optional(), fade: z.number().min(0).max(1).optional(),
        shadows: hex.nullable().optional(), highlights: hex.nullable().optional(), split: z.number().min(0).max(1).optional(), subject: z.enum(['same', 'natural']).optional(),
      }, guard(async (look) => (edit('look', (p) => T.setLook(p, look)), this.project.look))),
      tool('grade_clip', 'Give one footage or picture clip its own grade instead of the video look: to match a shot filmed in different light to the others, or to set one moment apart (a flashback in mono, a cold cutaway). Same fields as set_look. clear: true returns the clip to the video look.', {
        id: z.string(), clear: z.boolean().optional(), grade: z.enum(T.GRADES).optional(), contrast: z.number().min(0.5).max(1.6).optional(), saturation: z.number().min(0).max(2).optional(),
        exposure: z.number().min(-1.5).max(1.5).optional(), temperature: z.number().min(-1).max(1).optional(), tint: z.number().min(-1).max(1).optional(), fade: z.number().min(0).max(1).optional(),
        shadows: hex.optional(), highlights: hex.optional(), split: z.number().min(0).max(1).optional(),
      }, guard(async ({id, clear, ...g}) => {
        const c = this.project.clips.find((x) => x.id === id);
        if (!c) throw new Error(`No clip ${id}`);
        focus(id);
        edit(`grade on ${id}`, (p) => T.updateClip(p, id, {grade: clear ? null : {...(c.grade ?? {}), ...g}}));
        // the cut-out of this clip takes the same grade, so the speaker and the room stay one picture
        const twin = this.project.clips.find((x) => x.matteOf === id);
        if (twin) edit(`grade on ${twin.id}`, (p) => T.updateClip(p, twin.id, {grade: clear ? null : {...(c.grade ?? {}), ...g}}));
        return {grade: this.project.clips.find((x) => x.id === id).grade ?? null};
      })),
      tool('smooth_cuts', 'Polish pass on the main footage track: every cut to a different take/shot gets a real transition (rotating kinds for the style), jump cuts inside one take alternate a punch-in so they read as a camera change, long shots get a slow push-in. sfx=true also lays an effect on each whip/zoom/flash/glitch transition (off by default). Run it after the cut is locked; re-run after re-ordering.', {
        style: z.enum(['energetic', 'smooth', 'minimal', 'slides']).optional().describe('energetic = whips, zooms, flashes (reels); smooth = crossfades, blurs, light leaks; minimal = short crossfades; slides = smooth in-frame slides and inset panels (lists, sequences, before/after)'),
        frames: z.number().int().min(2).max(30).optional(), sfx: z.boolean().optional().describe('Default false: a sound on every transition is the tell-tale AI edit. Add effects only on the few real moments with add_sfx.'), track: z.string().optional(),
      }, guard(async ({style = 'energetic', frames, sfx: withSfx = false, track}) => {
        let cuts = [];
        edit(`smooth cuts (${style})`, (p) => {
          const r = smoothCuts(p, {style, frames, track});
          cuts = r.cuts;
          return r.project;
        });
        const sounds = [];
        if (withSfx) for (const c of cuts) if (CUT_SFX[c.type]) sounds.push(await placeSfx(CUT_SFX[c.type], c.frame, c.type === 'flash' ? 0.45 : 0.32));
        return {transitions: cuts.filter((c) => c.type !== 'punch').map((c) => `${c.type} at ${(c.frame / fps()).toFixed(2)}s`), punchIns: cuts.filter((c) => c.type === 'punch').length, sfxClips: sounds.length};
      })),
      tool('add_captions', 'Word-by-word captions for everything spoken on the timeline, exactly as said and timed to each word (from the transcripts). Replaces earlier captions. Styles: pop (bold viral, the spoken word lifts in the accent colour), karaoke (sentence, spoken words light up), boxed (accent box behind the spoken word), stack (1-2 huge words), minimal (clean sentence case), editorial (the look of the saved reels: a small calm sans line appearing word by word, with the highlight words switched to italic serif; give 1-2 highlight words per sentence), keyword (one heavy key word with the small light-italic connector words above it; place it near the head of the speaker with y 0.2-0.3). Prefer editorial or keyword for talking heads unless the brief asks for loud captions. y = vertical centre as a fraction of the height (0.68-0.75 for vertical video clears the face and the platform UI).', {
        style: z.enum(['pop', 'karaoke', 'boxed', 'stack', 'minimal', 'editorial', 'keyword']).optional(), highlight: z.array(z.string()).optional().describe('Key words always shown in the second accent colour'), y: z.number().min(0.1).max(0.9).optional(),
        font: z.string().optional().describe('Caption font from the font guide, matching the video\'s mood (default: the theme display font)'),
        glow: z.number().min(0).max(1).optional().describe('A soft bloom of light around the words instead of the black outline (0.5-0.8 reads as lit type; best with minimal or karaoke)'), focus: z.boolean().optional().describe('Each line pulls into focus like a lens as it arrives'),
      }, guard(async ({style = 'pop', highlight = [], y = 0.7, font, glow, focus}) => {
        this.update(agent, {type: 'text', text: 'Listening to the cut for captions…'});
        const words = await captionWords(this.dir, this.project);
        if (!words.length) throw new Error('Nothing spoken on the timeline to caption');
        const start = Math.max(0, words[0].start - 2);
        const end = words[words.length - 1].end + Math.round(fps() * 0.5);
        const rel = words.map((w) => ({text: w.text, start: w.start - start, end: w.end - start}));
        let id;
        edit(`captions (${style}, ${words.length} words)`, (p) => {
          let n = {...p, clips: p.clips.filter((c) => c.type !== 'captions')};
          n = {...n, tracks: n.tracks.filter((t) => t.name !== 'Captions' || n.clips.some((c) => c.track === t.id))};
          const t = T.addTrack(n, 'video');
          n = T.updateTrack(t.project, t.track.id, {name: 'Captions'});
          const r = T.addClip(n, {type: 'captions', name: 'Captions', track: t.track.id, start, duration: end - start, words: rel, captionStyle: style, highlight, captionY: y, ...(glow ? {captionGlow: glow} : {}), ...(focus ? {captionFocus: true} : {}), ...(font && {captionFont: font})});
          id = r.clip.id;
          return r.project;
        });
        return {id, words: words.length, from: +(start / fps()).toFixed(2), to: +(end / fps()).toFixed(2), text: words.map((w) => w.text).join(' ').slice(0, 1500)};
      })),
      tool('edit_captions', 'Fix the words inside the captions without re-transcribing: correct misheard words or names (e.g. find "AHS" replace "AI", find "GenVis" replace "ZENVEUS"), merge or split words, remove a word (replace with ""), and stretch words too short to read. A replacement keeps the timing of the words it replaces. find matches a word or a phrase, case and punctuation ignored; near (seconds on the timeline) picks one hit when the word appears more than once, all=true changes every hit. min_word_seconds makes short words stay on screen at least that long, using the pause after them. list=true returns the caption lines with their times (to check spellings first). Also set highlight words, style or height here without rebuilding.', {
        replacements: z.array(z.object({find: z.string().min(1), replace: z.string(), near: z.number().min(0).optional(), all: z.boolean().optional()})).max(60).optional(),
        min_word_seconds: z.number().min(0).max(1.5).optional(), list: z.boolean().optional(),
        highlight: z.array(z.string()).optional(), style: z.enum(['pop', 'karaoke', 'boxed', 'stack', 'minimal', 'editorial', 'keyword']).optional(), y: z.number().min(0.05).max(0.95).optional(), font: z.string().optional().describe('Caption font'), glow: z.number().min(0).max(1).optional().describe('Soft light around the words (0 turns it off)'), focus: z.boolean().optional().describe('Lines pull into focus as they arrive'), color: z.string().optional().describe('Words colour #rrggbb'), accent: z.string().optional().describe('Spoken/highlight word colour #rrggbb'), box: z.boolean().optional().describe('A box behind the caption line'), id: z.string().optional().describe('Captions clip id (default: the first captions clip)'),
      }, guard(async ({replacements = [], min_word_seconds, list, highlight, style, y, font, color, accent, box, id, glow, focus}) => {
        const c = this.project.clips.find((x) => x.type === 'captions' && (!id || x.id === id));
        if (!c) throw new Error('No captions on the timeline: call add_captions first');
        const sec = (f) => +((c.start + f) / fps()).toFixed(2);
        const r = editCaptionWords(c.words ?? [], {replacements: replacements.map((x) => ({...x, near: x.near === undefined ? undefined : Math.round(x.near * fps()) - c.start})), minFrames: min_word_seconds ? Math.round(min_word_seconds * fps()) : 0});
        const patch = {};
        if (r.changed.length || r.stretched) patch.words = r.words;
        if (highlight) patch.highlight = highlight;
        if (style) patch.captionStyle = style;
        if (y !== undefined) patch.captionY = y;
        if (font) patch.captionFont = font;
        if (glow !== undefined) patch.captionGlow = glow;
        if (focus !== undefined) patch.captionFocus = focus;
        if (color) patch.captionColor = color;
        if (accent) patch.captionAccent = accent;
        if (box !== undefined) patch.captionBg = box ? 'rgba(0,0,0,0.62)' : 'none';
        if (Object.keys(patch).length) edit(`captions: ${r.changed.length ? `fix ${r.changed.map((x) => x.to).join(', ').slice(0, 60)}` : 'style'}`, (p) => T.updateClip(p, c.id, patch));
        const lines = [];
        if (list) {
          let cur = [];
          for (const [i, w] of r.words.entries()) {
            cur.push(w);
            const next = r.words[i + 1];
            if (!next || cur.length >= 8 || /[.!?]$/.test(w.text) || next.start - w.end > fps() * 0.35) (lines.push(`${sec(cur[0].start)}s ${cur.map((x) => x.text).join(' ')}`), (cur = []));
          }
        }
        return {id: c.id, changed: r.changed.map((x) => `${x.from} -> ${x.to} at ${sec(x.at)}s`), notFound: r.missing, stretched: r.stretched, ...(list && {lines: lines.join('\n').slice(0, 6000)})};
      })),
      tool('compose_music', `Placeholder only: a code-synthesized bed for a rough cut, never the final music (search_free_music / Epidemic give real tracks). Compose an original music bed for the whole video (or a part), place it on a Music track and duck it under the voice automatically. Moods: ${MOOD_NAMES.join(', ')}. drops = seconds where the track hits full energy (a riser and a drum stop lead into each, land them on a hook or reveal). energy low keeps it sparse under dense talking. Returns the beat grid: cut and pop graphics on beats.`, {
        mood: z.enum(MOOD_NAMES).optional(), seconds: z.number().min(3).max(600).optional().describe('Default: the whole timeline'), bpm: z.number().min(60).max(180).optional(),
        drops: z.array(z.number().min(0)).max(6).optional(), energy: z.enum(['low', 'medium', 'high']).optional(), start: z.number().int().min(0).optional().describe('Timeline frame to place it at (default 0)'),
        volume: z.number().min(0).max(1).optional().describe('Music level in the gaps, default 0.6'), duck: z.number().min(0).max(1).optional().describe('Level under speech as a fraction of volume, default 0.3'),
      }, guard(async ({mood = 'driving', seconds, bpm, drops = [], energy = 'medium', start = 0, volume = 0.6, duck = 0.3}) => {
        const secs = seconds ?? Math.max(3, (T.projectDuration(this.project) - start) / fps());
        this.update(agent, {type: 'text', text: `Composing ${secs.toFixed(0)}s of ${mood} music…`});
        let meta;
        const seed = Date.now() % 100000;
        const m = await this.soundFile(`music-${mood}-${Math.round(secs)}s-${seed}.wav`, (file) => {
          const r = compose({mood, seconds: secs, bpm, drops, energy, seed});
          meta = r;
          writeWav(file, r.L, r.R);
        });
        const end = T.projectDuration(this.project);
        const len = Math.max(1, Math.min(Math.round(m.duration * fps()), seconds ? Infinity : end - start));
        const track = this.audioTrack('Music', edit);
        let id;
        edit(`music ${mood}`, (p) => {
          // one music bed per lane: replace whatever music sits in its way
          const n = {...p, clips: p.clips.filter((c) => !(c.track === track && c.start < start + len && start < c.start + c.duration))};
          const r = T.addClip(n, {type: 'audio', src: m.src, name: `Music · ${mood} (placeholder)`, role: 'music', track, start, duration: len, sourceDuration: Math.round(m.duration * fps()), trimBefore: 0, volume, duck});
          id = r.clip.id;
          return r.project;
        });
        const toFrame = (s) => start + Math.round(s * fps());
        return {id, src: m.src, bpm: meta?.bpm, seconds: +secs.toFixed(2), beatFrames: meta?.beats.map(toFrame).slice(0, 200), barFrames: meta?.bars.map(toFrame), dropFrames: meta?.drops.map(toFrame), ducked: 'under every spoken word, recomputed whenever the cut changes'};
      })),
      tool('add_sfx', `Lay a recorded sound effect so its hit lands exactly on a timeline frame. Kinds: ${FX.KIND_NAMES.map((k) => `${k} (${FX.KINDS[k].use})`).join('; ')}. Each use of a kind picks a different recording. Or pass search (e.g. "paper rip", "crowd cheer", "cash register") to find a public-domain (CC0) effect online. Or pass src: an effect already in the media bin (e.g. one imported from Epidemic Sound); it is trimmed, levelled and placed so its hit lands on frame. Taste: sound only real moments (the hook, a reveal, a punch-in, a key word), never every cut; one effect at a time; sit them under the voice (volume 0.3-0.5, impacts up to 0.7); silence before a big hit makes it land.`, {
        kind: z.enum([...new Set([...FX.KIND_NAMES, ...SFX_NAMES, ...Object.keys(KIND_QUERY)])]).optional(), search: z.string().min(2).max(60).optional(), src: z.string().optional().describe('A sound effect already in the media bin (media/…)'), frame: z.number().int().min(0), volume: z.number().min(0).max(1.5).optional(),
        bank: z.string().max(60).optional().describe('An Earshot bank id from earshot_sfx_list, e.g. "pro_whoosh_big/long" (only while Earshot is installed)'),
        dur: z.number().min(0.05).max(12).optional().describe('Earshot only: exact length in seconds'), apex: z.number().min(0.01).max(10).optional().describe('Earshot whooshes: seconds from the start to the loudest moment'),
      }, guard(async ({kind, search, src, frame, volume = 0.45, bank, dur, apex}) => {
        if (bank) {
          if (!this.earshot?.available) throw new Error('Earshot is not installed; use kind or search');
          return {id: await placeSfx(kind ?? bank.split('/')[0], frame, volume, {bank, dur, apex}), bank, hitAt: frame};
        }
        if (src) {
          const m = this.project.media.find((x) => x.src === src && x.type === 'audio');
          if (!m) throw new Error(`${src} is not an audio file in the media bin`);
          const base = path.basename(src).replace(/\.[^.]+$/, '');
          const out = path.join(this.dir, '.cache', 'sfx-prep', `${base}.mp3`);
          fs.mkdirSync(path.dirname(out), {recursive: true});
          const info = await FX.prepareEffect(path.join(this.dir, 'public', src), out, kind ?? 'hit');
          if (!info) throw new Error(`${src} is silent, too long (over 8 s) or a constant noise, not an effect`);
          const g = await this.gateSound(path.join(this.dir, 'public', src), {kind, source: 'import'});
          if (!g.ok) throw new Error(`${src} failed the sound gate: ${g.why.join('; ')}. Pick another effect.`);
          return {id: await placeSfx(base.slice(0, 30), frame, volume, {file: out, peak: info.peak, name: `sfx-${base}.mp3`}), hitAt: frame};
        }
        if (!kind && !search) throw new Error('Give a kind, a search or a src');
        if (!search) return {id: await placeSfx(kind, frame, volume, {dur, apex}), kind};
        const rejected = [];
        // an effect from the web: CC0 only, trimmed and level-matched like the pack, credited in notes/credits.md
        const found = await FX.searchEffects(search, {max: 8});
        for (const r of found) {
          const dir = path.join(this.dir, '.cache', 'sound');
          fs.mkdirSync(dir, {recursive: true});
          const raw = path.join(dir, `dl-${r.id}`);
          const out = path.join(dir, `fx-${r.id}.mp3`);
          try {
            if (!fs.existsSync(out)) {
              await FX.download(r.url, raw);
              const info = await FX.prepareEffect(raw, out, 'search');
              const g = info ? await this.gateSound(raw, {kind, query: kind ? undefined : search, source: 'openverse'}) : null;
              fs.rmSync(raw, {force: true});
              if (!info) continue;
              fs.writeFileSync(`${out}.json`, JSON.stringify({...info, gate: g}));
            }
            const info = JSON.parse(fs.readFileSync(`${out}.json`, 'utf8'));
            if (info.gate && !info.gate.ok) {
              rejected.push(`${r.title}: ${info.gate.why.join(', ')}`);
              continue;
            }
            const name = `sfx-${search.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30)}-${r.id.slice(0, 6)}.mp3`;
            const id = await placeSfx(search.slice(0, 30), frame, volume, {file: out, peak: info.peak, name});
            M.addCredit(this.dir, {title: r.title, creator: r.creator, license: 'cc0', page: r.page, attribution: 'Public domain (CC0).', credit: false}, `sound effect "${search}" (${name})`);
            return {id, title: r.title, seconds: info.dur, license: 'CC0'};
          } catch {
            fs.rmSync(raw, {force: true});
          }
        }
        throw new Error(`No usable CC0 effect for "${search}"${rejected.length ? ` (rejected by the sound gate: ${rejected.slice(0, 4).join(' | ')})` : ''}; try other words${this.earshot?.available ? ', an Earshot bank id' : ''} or a kind`);
      })),
      tool('sound_pass', 'The Sound Pass, once the picture is locked: reads every transition, impact/streak/glow treatment, 3D text, text pop, graphic entrance and story beat (story.json), keeps only the moments that earn a sound (a density cap and a minimum gap: fewer, better), and lays an effect on each with its hit on the frame and its level from how big the moment is. The biggest moment gets a sub layer. Effects already on the timeline stay and nothing lands on top of them. dry_run lists the spots without placing them. The export is mastered to -14 LUFS / -1 dBTP on its own.', {
        dry_run: z.boolean().optional(), max_per_10s: z.number().min(0.5).max(6).optional().describe('Default 2.5: hype edits 3-4, calm pieces 1-1.5'),
        gap_seconds: z.number().min(0.2).max(3).optional(),
      }, guard(async ({dry_run, max_per_10s = 2.5, gap_seconds = 0.6}) => {
        const p = this.project;
        const existing = p.clips.filter((c) => c.role === 'sfx').map((c) => c.start);
        const cands = SP.spotCandidates(p, {story: SP.readStory(this.dir)});
        const spots = SP.chooseSpots(cands, {fps: p.fps, duration: T.projectDuration(p), maxPer10s: max_per_10s, gapSeconds: gap_seconds, existing});
        const at = (f) => `${(f / p.fps).toFixed(2)}s`;
        if (dry_run) return {candidates: cands.length, spots: spots.map((s) => ({at: at(s.frame), frame: s.frame, kind: s.kind, volume: SP.volumeFor(s), why: s.why}))};
        this.update(agent, {type: 'text', text: `Sound pass: ${spots.length} of ${cands.length} moments get a sound…`});
        const placed = [];
        const failed = [];
        for (const s of spots) {
          try {
            placed.push({at: at(s.frame), kind: s.kind, why: s.why, id: await placeSfx(s.kind, s.frame, SP.volumeFor(s))});
          } catch (err) {
            failed.push({at: at(s.frame), kind: s.kind, error: err.message});
          }
        }
        const cues = SP.writeCues(this.dir, p, spots);
        return {placed, failed, skipped: cands.length - spots.length, kept: existing.length, cues, next: 'After export, earshot_timeline with video and cues checks the hits land on the picture.'};
      })),
      tool('clean_footage', 'Clean up phone or messaging-app footage: stabilize shaky handheld video (two-pass), remove compression noise, upscale low-resolution clips (e.g. 848×480 WhatsApp video) to full frame and sharpen. Writes a cleaned copy and swaps it into the clips; the original stays in the bin. Use it before building a premium cut on soft or shaky footage. It cannot fix framing, clutter or motion blur: cut those shots instead. About 1-2 s of work per second of footage.', {
        src: z.string().optional().describe('A video in the media bin: every clip that uses it switches to the cleaned copy'),
        clipIds: z.array(z.string()).max(40).optional().describe('Or only these clips (each source is cleaned once)'),
        stabilize: z.enum(E.STABILIZE).optional().describe('smooth (default): steadies handheld shake, keeps intended moves. locked: holds the frame still like a tripod. off'),
        denoise: z.enum(E.DENOISE).optional().describe('light (default), strong (heavy compression blocks), off'),
        sharpen: z.number().min(0).max(1).optional().describe('Default 0.5; 0.3 for faces, 0.7 for products and type'),
      }, guard(async ({src, clipIds, stabilize = 'smooth', denoise = 'light', sharpen = 0.5}) => {
        if (!src && !clipIds?.length) throw new Error('Give a src or clipIds');
        const clips = clipIds?.length ? clipIds.map((id) => this.project.clips.find((c) => c.id === id) ?? (() => {
          throw new Error(`No clip ${id}`);
        })()) : this.project.clips.filter((c) => c.src === src);
        const vids = clips.filter((c) => c.type === 'video');
        const sources = [...new Set(src ? [src] : vids.map((c) => c.src))];
        const done = [];
        for (const from of sources) {
          const m = this.project.media.find((x) => x.src === from && x.type === 'video');
          if (!m) throw new Error(`${from} is not a video in the media bin`);
          const base = path.basename(from).replace(/\.[^.]+$/, '');
          const tag = `${stabilize[0]}${denoise[0]}${Math.round(sharpen * 10)}`;
          const want = `${base}-clean-${tag}.mp4`;
          let next = this.project.media.find((x) => path.basename(x.src) === want)?.src;
          let steps = ['already cleaned with these settings'];
          if (!next) {
            this.update(agent, {type: 'text', text: `Cleaning ${path.basename(from)}…`});
            const out = path.join(this.dir, '.cache', 'enhance', want);
            ({steps} = await E.enhanceVideo(path.join(this.dir, 'public', from), out, {stabilize, denoise, sharpen}));
            const {media} = await this.importMedia([out], {actor: agent});
            next = media[0];
          }
          const ids = (src ? this.project.clips.filter((c) => c.src === from) : vids.filter((c) => c.src === from)).map((c) => c.id);
          for (const id of ids) edit(`clean footage ${id}`, (p) => T.updateClip(p, id, {src: next}));
          // a subject cut-out was matted from the old frames: after stabilizing it no longer lines up
          const stale = stabilize === 'off' ? [] : this.project.clips.filter((c) => c.matteOf && ids.includes(c.matteOf)).map((c) => c.id);
          done.push({from, to: next, clips: ids, steps, ...(stale.length && {remakeCutouts: stale})});
        }
        return done;
      })),
      tool('duck_music', 'Set how far music dips under speech (amount = level under speech as a fraction, 0.15-0.3 typical) and recompute the ducking for every music clip.', {amount: z.number().min(0).max(1)}, guard(async ({amount}) => {
        const music = this.project.clips.filter((c) => c.role === 'music' || c.duck !== undefined);
        if (!music.length) throw new Error('No music on the timeline; use compose_music or add an audio clip first');
        edit(`duck music to ${amount}`, (p) => ({...p, clips: p.clips.map((c) => (music.some((x) => x.id === c.id) ? {...c, duck: amount, role: 'music'} : c))}));
        return {music: music.map((c) => c.id), speechSpans: speechSpans(this.dir, this.project).length};
      })),
    ];
  }

  // ---- tool sets shared by the Editor, the Orchestrator and specialists ----

  // Timeline editing. Every change goes through the same ops as the user's, attributed to the agent.
  timelineTools(agent, {assets = [], pending}) {
    const focus = (clipId) => this.update(agent, {type: 'focus', clipId});
    const edit = (label, fn) => this.apply(fn, `${agent.name}: ${label}`, agent);
    // A visible cursor only for real timeline changes: the UI animates it from the clip's old place to its new one.
    const place = (id) => {
      const c = this.project.clips.find((x) => x.id === id);
      return c && {start: c.start, duration: c.duration, track: c.track};
    };
    const gesture = (kind, clipId, before, extra = {}) => {
      const after = place(clipId);
      if (!before && !after) return;
      this.emit('gesture', {id: `${agent.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, agentId: agent.id, name: agent.name, role: agent.role, color: agent.color, kind, clipId, from: before ?? after, to: after ?? before, ...extra});
    };
    const clipShape = {
      type: z.enum(['video', 'image', 'audio', 'text', 'scene']),
      start: z.number().int().min(0),
      duration: z.number().int().min(1),
      track: z.string().optional().describe('Track id; omit to use the first free track of the right kind'),
      src: z.string().optional().describe('Media bin src, e.g. media/clip.mp4'),
      trimBefore: z.number().int().min(0).optional().describe('Source frames skipped at the start (video/audio): source second x fps'),
      text: z.string().optional(),
      fontSize: z.number().optional(),
      font: z.string().optional().describe('text: font name from the font guide (or the user\'s own fonts); default the theme display font is NOT used for plain text, so set it'),
      color: z.string().optional(),
      background: z.string().optional(),
      align: z.enum(['top', 'center', 'bottom']).optional(),
      volume: z.number().min(0).max(2).optional(),
      opacity: z.number().min(0).max(1).optional(),
      scale: z.number().min(0.05).max(5).optional().describe('1 = as fitted; >1 punches in'),
      fit: z.enum(['contain', 'cover']).optional().describe('video/image: contain shows the whole source (bars if shapes differ), cover fills the frame and crops'),
      x: z.number().optional().describe('Horizontal offset in px from centre'),
      y: z.number().optional().describe('Vertical offset in px from centre'),
      fadeIn: z.number().int().min(0).optional(),
      fadeOut: z.number().int().min(0).optional(),
      transition: z.enum(['fade', 'slide', 'zoom', 'wipe']).optional().describe('How fadeIn/fadeOut frames animate (visual clips)'),
      speed: z.number().min(0.25).max(4).optional().describe('Playback rate for video/audio; set duration to keep the same source span'),
      transitionIn: z.object({type: z.enum(T.TRANSITIONS), frames: z.number().int().min(2).max(60)}).nullable().optional().describe('Real transition from the clip right before this one on the same track, centred on the cut (both clips stay on screen through it). whip/whip-up = fast pan with motion blur, slide/slide-up = smooth in-frame slide (both shots travel together), panel = next shot slides in as an inset card then opens to full frame, zoom = punch in and settle on the next shot, zoom-through = one continuous push forward through the cut, glide/glide-up = both shots drift the same way and dissolve on the move (the smoothest; default to it or melt for calm cuts), melt = dissolve through soft focus, flash = white flash, glitch, blur, push, crossfade, light-leak, dip = through black. shader:<name> = a GPU shader transition (shader:domain-warp organic warp with a glowing edge, shader:ridged-burn burn with sparks, shader:whip-pan, shader:sdf-iris iris wipe, shader:ripple-waves, shader:gravitational-lens, shader:cinematic-zoom radial zoom blur, shader:chromatic-split RGB split, shader:glitch, shader:swirl-vortex, shader:thermal-distortion heat shimmer, shader:flash-through-white, shader:cross-warp-morph, shader:light-leak) for a signature moment, 15-30 frames, at most 2-3 per video. 6-12 frames for reels.'),
      motion: z.enum(T.MOTIONS).optional().describe('Camera move over the clip: push-in/pull-out (slow zoom), drift-left/right, handheld (organic shake), punch (static punch-in, e.g. alternate on jump cuts)'),
      motionAmount: z.number().min(0).max(0.5).optional().describe('Strength of the motion, default 0.08 (punch 0.12)'),
      textFx: z.enum(T.TEXT_FX).nullable().optional().describe('text clips: extruded 3D sparkle type (chrome, gold, candy, ice, accent). Only for a hook word, title or payoff, 1-3 words, fontSize 120-220; use a heavy display font (Bowlby One, Luckiest Guy, Bagel Fat One, Titan One, Anton)'),
      name: z.string().optional(),
    };
    const patchShape = Object.fromEntries(Object.entries(clipShape).filter(([k]) => k !== 'type').map(([k, v]) => [k, v.optional()]));
    return [
      tool('get_timeline', 'Current tracks, clips and media bin.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), media: this.project.media.map(({src, type, duration, width, height, hasAudio}) => ({src, type, seconds: duration, width, height, hasAudio}))}))),
      tool('add_clip', 'Add a clip. For media, sourceDuration is filled in from the bin.', clipShape, guard(async (a) => {
        const m = this.project.media.find((x) => x.src === a.src);
        if (['video', 'image', 'audio'].includes(a.type) && !m) throw new Error(`No media ${a.src} in the bin`);
        const extra = m && a.type !== 'image' ? {sourceDuration: Math.round(m.duration * this.project.fps), trimBefore: a.trimBefore ?? 0} : {};
        const r = edit(`add ${a.type}${a.src ? ` ${a.src}` : ''}`, (p) => T.addClip(p, {...a, ...extra}));
        focus(r.clip.id);
        gesture('add', r.clip.id);
        return {id: r.clip.id, track: r.clip.track};
      })),
      tool('update_clip', 'Move or change a clip (start, duration, track, text, volume, opacity, fit...).', {id: z.string(), ...patchShape}, guard(async ({id, ...patch}) => {
        focus(id);
        const before = place(id);
        edit(`update ${id} (${Object.keys(patch).join(', ')})`, (p) => T.updateClip(p, id, patch));
        gesture(patch.start !== undefined || patch.track !== undefined ? 'move' : 'update', id, before);
        return 'ok';
      })),
      tool('animate_clip', `Keyframes on any visual clip (footage, image, text, motion graphic, captions): move, zoom, rotate, fade and blur it over time, each key with its own easing. Use it for what the fixed camera moves cannot do: a whip-zoom into a word, a punch-in that lands on a syllable and eases back, a dutch tilt that settles, a shot that slides off as the next arrives, a blur-in. Values sit on top of the clip's own placement: x and y are px offsets, scale and opacity multiply (1 = unchanged), rotate is degrees, blur is px. A property is held before its first key and after its last, so a key only needs the properties that change there. ease is how the clip ARRIVES at that key: out (fast then settle, the default feel for hits), in, inOut, expo (very fast settle), back (overshoot), linear, hold (jump). origin is the point zoom and rotation turn around, as [x, y] 0-1 of the frame (a face at the upper middle is about [0.5, 0.35]). Replaces the clip's earlier keys; keys: [] removes them. A cut-out subject layer follows its clip.`, {
        id: z.string(),
        keys: z.array(z.object({
          at: z.number().int().min(0).describe('Frame from the clip start'),
          x: z.number().optional(), y: z.number().optional(), scale: z.number().min(0.05).max(20).optional(), rotate: z.number().optional(), opacity: z.number().min(0).max(1).optional(), blur: z.number().min(0).max(200).optional(),
          ease: z.enum(MK.KEY_EASES).optional(),
        })).max(40),
        origin: z.array(z.number().min(0).max(1)).length(2).nullable().optional(),
      }, guard(async ({id, keys, origin}) => {
        focus(id);
        const sorted = [...keys].sort((a, b) => a.at - b.at);
        edit(`animate ${id} (${sorted.length} keys)`, (p) => T.updateClip(p, id, {keys: sorted, ...(origin !== undefined && {origin: origin ?? []})}));
        gesture('update', id, place(id));
        return 'ok';
      })),
      tool('gaze_camera', `Make the camera follow where the person on screen looks: when they glance or turn their head, the frame drifts that way (with a slight push and tilt), which takes the viewer's eye there and makes room for a graphic on that side. Look at the shot first (inspect_media or watch_timeline) and give the direction THEY look on screen: ${Object.keys(MK.LOOKS).join(', ')} ("camera" = they look into the lens: a slow push in on the face), or look: [x, y] from -1 to 1. at = frame from the clip start when the eyes go (default 0), frames = how long the move takes (default up to 36), amount 0.03-0.15 (default 0.07; small reads as a camera operator, large as a whip), back = frames to return over at the end of the clip (0 = stay). It writes keyframes (it replaces the clip's keyframes), so animate_clip can refine it. Use it on the main speaker footage, a few times per video, where the look means something: a glance at a graphic, a look away to think, a turn to the product.`, {
        id: z.string(), direction: z.enum(Object.keys(MK.LOOKS)).optional(), look: z.array(z.number().min(-1).max(1)).length(2).optional(),
        at: z.number().int().min(0).optional(), frames: z.number().int().min(2).optional(), amount: z.number().min(0.01).max(0.2).optional(), back: z.number().int().min(0).optional(),
      }, guard(async ({id, direction, look, ...o}) => {
        const c = this.project.clips.find((x) => x.id === id);
        if (!c) throw new Error(`No clip ${id}`);
        if (!['video', 'image'].includes(c.type)) throw new Error('gaze_camera works on footage and pictures');
        if (!direction && !look) throw new Error('Give a direction or look');
        focus(id);
        const keys = MK.gazeKeys({look: look ?? MK.LOOKS[direction], duration: c.duration, width: this.project.width, height: this.project.height, ...o});
        edit(`camera follows the look on ${id}`, (p) => T.updateClip(p, id, {keys, origin: c.origin ?? [0.5, 0.35]}));
        gesture('update', id, place(id));
        return {keys};
      })),
      tool('speed_ramp', `Change a video clip's speed over time: slow into a hit, then snap back up to speed. The clip keeps its place and length on the timeline. preset: ${Object.keys(MK.RAMP_PRESETS).join(', ')} (slow-in = slow then fast, hero = fast-slow-fast around the middle, bullet = a near-freeze in the middle, flash-in/out = a burst at one end); or points: [[frame from the clip start, rate], ...] with rate 0.1-8 and straight lines between points. keepSource (default true) scales the rates so the clip still plays exactly the same stretch of source: the cut and the clips around it do not change. With keepSource false the rates are used as given and the clip plays more or less of its source. Sound does not follow a ramp cleanly: use it on shots whose own sound is muted or not speech (b-roll, a reaction, a gesture between lines), never across a spoken line. preset: "none" removes the ramp.`, {
        id: z.string(), preset: z.enum([...Object.keys(MK.RAMP_PRESETS), 'none']).optional(),
        points: z.array(z.array(z.number()).length(2)).min(2).max(24).optional(), keepSource: z.boolean().optional(),
      }, guard(async ({id, preset, points, keepSource = true}) => {
        const c = this.project.clips.find((x) => x.id === id);
        if (!c) throw new Error(`No clip ${id}`);
        if (c.type !== 'video') throw new Error('Only video clips can be speed-ramped');
        focus(id);
        if (preset === 'none') {
          if (c.ramp) edit(`remove speed ramp on ${id}`, (p) => T.updateClip(p, id, {speed: c.speed ?? 1}));
          return 'ok';
        }
        if (!preset && !points) throw new Error('Give a preset or points');
        if (this.project.clips.some((x) => x.matteOf === id)) throw new Error('This clip has a cut-out subject layer, which cannot follow a speed ramp. Delete the cut-out first.');
        let ramp = points ? points.map(([f, r]) => [Math.round(f), r]).sort((a, b) => a[0] - b[0]) : MK.presetRamp(preset, c.duration);
        if (ramp[0][0] !== 0) ramp = [[0, ramp[0][1]], ...ramp];
        if (keepSource) ramp = MK.normaliseRamp(ramp, c.duration, c.ramp ? MK.rampAverage(c.ramp, c.duration) : c.speed ?? 1);
        edit(`speed ramp on ${id}`, (p) => T.updateClip(p, id, {ramp}));
        gesture('update', id, place(id));
        const live = this.project.clips.find((x) => x.id === id);
        return {ramp: live.ramp, averageSpeed: live.speed};
      })),
      tool('slow_pan', `Slow-motion pan: the shot is slowed to real slow motion (in-between frames are blended, so it glides instead of stuttering) while the camera slides across it at one steady speed. The premium b-roll look: a product, hands at work, a walk, a turn of the head, a reveal held on a line that matters. The clip keeps its place and length on the timeline and plays less of its source, starting from the same source frame. rate 0.2-0.8 (default 0.4; lower = slower), direction the camera travels: ${Object.keys(MK.PANS).join(', ')}, amount 0.03-0.2 of the frame (default 0.08), push = extra zoom gained over the move (0-0.2, default 0.03). The clip loses its own sound (slow motion has none): use it on b-roll and on moments between lines, never across a spoken line; 1-4 s per use, a few times per video. It writes keyframes, so animate_clip can refine the move. quality "best" synthesises the in-between frames from motion (sharper on fast movement, but minutes per second of footage: only for a 1-2 s hero moment).`, {
        id: z.string(), quality: z.enum(['fast', 'best']).optional(), rate: z.number().min(0.2).max(0.8).optional(), direction: z.enum(Object.keys(MK.PANS)).optional(),
        amount: z.number().min(0.03).max(0.2).optional(), push: z.number().min(0).max(0.2).optional(),
        ease: z.number().int().min(0).max(45).optional().describe('Frames over which the shot eases from real speed down into slow motion, and back up at the end (default 14; 0 = slow from the first frame)'),
      }, guard(async ({id, rate = 0.4, direction = 'right', amount = 0.08, push = 0.03, quality = 'fast', ease = 14}) => {
        const c = this.project.clips.find((x) => x.id === id);
        if (!c) throw new Error(`No clip ${id}`);
        if (c.type !== 'video' || c.alpha) throw new Error('slow_pan works on video footage');
        if (this.project.clips.some((x) => x.matteOf === id)) throw new Error('This clip has a cut-out subject layer, which cannot follow slow motion. Delete the cut-out first.');
        if (c.duration > 8 * this.project.fps) throw new Error('Slow motion is for short moments: trim the clip to 8 s or less first');
        focus(id);
        const fps = this.project.fps;
        this.update(agent, {type: 'text', text: `Making real slow motion for ${id} (${(c.duration / fps).toFixed(1)} s at ${rate}x)…`});
        const name = `slow_${path.basename(c.src).replace(/\.\w+$/, '').replace(/[^\w-]+/g, '_').slice(0, 40)}_${c.trimBefore ?? 0}_${c.duration}_${Math.round(rate * 100)}_${ease}${quality === 'best' ? '_best' : ''}`;
        const ramp = ease > 0 ? MK.easedSlowRamp(c.duration, rate, ease) : null;
        const m = await P.slowMotion(this.dir, c.src, {from: (c.trimBefore ?? 0) / fps, seconds: ((ramp ? MK.sourceFrames({ramp}, c.duration) : c.duration) * rate) / fps + 0.3, rate, fps, name, best: quality === 'best'});
        const keys = MK.panKeys({direction, duration: c.duration, width: this.project.width, height: this.project.height, amount, push});
        edit(`slow-motion pan on ${id}`, (p) => T.updateClip({...p, media: p.media.some((x) => x.src === m.src) ? p.media : [...p.media, m], clips: p.clips.map((x) => (x.id === id ? {...x, sourceDuration: Math.round(m.duration * fps)} : x))}, id, {src: m.src, trimBefore: 0, muted: true, keys, ...(ramp ? {ramp} : {speed: 1})}));
        gesture('update', id, place(id));
        return {src: m.src, keys, note: 'The clip is now silent slow motion; the original footage is still in the bin.'};
      })),
      tool('follow_subject', `The camera follows the person: the studio finds their head in every frame of the shot and the frame travels with it, slowly and without jitter, like an operator keeping them framed (a lean, a turn, a step, a glance that moves the head). The picture is held a little tight (zoom, default 1.22, with a slow push over the shot) and the head is kept at target [x, y] as 0-1 of the frame (default [0.5, 0.4]; use [0.35, 0.4] or [0.65, 0.4] to hold them to one side and leave room for type). amount 0.3-1 is how much of the movement the camera takes (default 0.85; lower lets them move a little in frame). slow: a rate 0.2-0.8 also turns the shot into real slow motion, eased down from real speed over ease frames and back up at the end, so nothing snaps: this is the slow-motion follow, for a held moment between lines (the clip loses its sound, 1-4 s). Without slow the clip keeps its speed and sound, so it can run under speech. It writes keyframes (it replaces the clip's keyframes). Slow on first use: the person is found frame by frame.`, {
        id: z.string(), zoom: z.number().min(1.08).max(1.6).optional(), target: z.array(z.number().min(0.1).max(0.9)).length(2).optional(), amount: z.number().min(0.3).max(1).optional(),
        slow: z.number().min(0.2).max(0.8).optional(), ease: z.number().int().min(0).max(45).optional(), smooth: z.number().min(0.1).max(1.5).optional().describe('Seconds the camera averages over (default 0.5; higher = lazier, calmer camera)'),
      }, guard(async ({id, zoom = 1.22, target = [0.5, 0.4], amount = 0.85, slow, ease = 14, smooth = 0.5}) => {
        const c = this.project.clips.find((x) => x.id === id);
        if (!c) throw new Error(`No clip ${id}`);
        if (c.type !== 'video' || c.alpha) throw new Error('follow_subject works on video footage');
        if (c.ramp) throw new Error('Remove the speed ramp first (speed_ramp preset none)');
        if (slow && this.project.clips.some((x) => x.matteOf === id)) throw new Error('This clip has a cut-out subject layer, which cannot follow slow motion. Delete the cut-out first.');
        if (slow && c.duration > 8 * this.project.fps) throw new Error('Slow motion is for short moments: trim the clip to 8 s or less first');
        if (c.duration > 30 * this.project.fps) throw new Error('Follow one shot at a time: 30 s or less');
        focus(id);
        const fps = this.project.fps, say = (text) => this.update(agent, {type: 'text', text});
        const tr = await trackHead(this.dir, c, {fps, say});
        const speed0 = c.speed ?? 1;
        let points = tr.points, patch = {}, media = null;
        if (slow) {
          const ramp = ease > 0 ? MK.easedSlowRamp(c.duration, slow, ease) : null;
          const used = (f) => (ramp ? MK.sourceFrames({ramp}, f) : f) * slow;
          say(`Making real slow motion for ${id}…`);
          const name = `slow_${path.basename(c.src).replace(/\.\w+$/, '').replace(/[^\w-]+/g, '_').slice(0, 40)}_${c.trimBefore ?? 0}_${c.duration}_${Math.round(slow * 100)}_${ease}f`;
          media = await P.slowMotion(this.dir, c.src, {from: (c.trimBefore ?? 0) / fps, seconds: (used(c.duration) * speed0) / fps + 0.3, rate: slow / speed0, fps, name});
          // the head path, re-timed to the slowed shot
          const head = (f) => { const i = Math.min(tr.points.length - 1, Math.round(f / tr.every)); return tr.points[i]; };
          points = [];
          for (let f = 0; f < c.duration; f += 2) points.push({at: f, x: head(used(f)).x, y: head(used(f)).y});
          patch = {src: media.src, trimBefore: 0, muted: true, ...(ramp ? {ramp} : {speed: 1})};
        }
        const step = slow ? 2 : tr.every;
        const keys = MK.followKeys({points: smoothPath(points, Math.max(1, Math.round((smooth * fps) / step))), duration: c.duration, width: this.project.width, height: this.project.height, zoom, target, amount});
        edit(`camera follows the subject on ${id}`, (p) => T.updateClip(media ? {...p, media: p.media.some((x) => x.src === media.src) ? p.media : [...p.media, media], clips: p.clips.map((x) => (x.id === id ? {...x, sourceDuration: Math.round(media.duration * fps)} : x))} : p, id, {...patch, keys, origin: [0.5, 0.5]}));
        gesture('update', id, place(id));
        const xs = tr.points.map((q) => q.x), ys = tr.points.map((q) => q.y);
        return {keys: keys.length, headTravel: {x: +(Math.max(...xs) - Math.min(...xs)).toFixed(3), y: +(Math.max(...ys) - Math.min(...ys)).toFixed(3)}, ...(media && {src: media.src, note: 'The clip is now silent slow motion; the original footage is still in the bin.'})};
      })),
      tool('trim_clip', 'Move a clip edge to a timeline frame. start = new left edge, end = new right edge.', {id: z.string(), start: z.number().int().optional(), end: z.number().int().optional()}, guard(async ({id, ...edges}) => {
        focus(id);
        const before = place(id);
        edit(`trim ${id}`, (p) => T.trimClip(p, id, edges));
        gesture('trim', id, before, {edge: edges.start !== undefined ? 'left' : 'right'});
        return 'ok';
      })),
      tool('split_clip', 'Cut a clip in two at a timeline frame.', {id: z.string(), frame: z.number().int()}, guard(async ({id, frame}) => {
        focus(id);
        const before = place(id);
        const ids = edit(`split ${id} at ${frame}`, (p) => T.splitClip(p, id, frame)).ids;
        gesture('split', id, before, {at: frame});
        return {ids};
      })),
      tool('split_into_chunks', 'Video chunking: cut a clip into pieces of `seconds` each, or into `parts` equal pieces.', {id: z.string(), seconds: z.number().positive().optional(), parts: z.number().int().min(2).max(200).optional()}, guard(async ({id, seconds, parts}) => {
        focus(id);
        const ids = edit(`chunk ${id}`, (p) => (parts ? T.splitInto(p, id, parts) : T.splitEvery(p, id, Math.round((seconds ?? 1) * this.project.fps)))).ids;
        return {ids};
      })),
      tool('split_audio', 'Split the sound of a video clip onto its own audio clip (same timing) and mute the video, so the two can be cut, moved or faded separately.', {id: z.string()}, guard(async ({id}) => {
        focus(id);
        return {audio: edit(`split audio ${id}`, (p) => T.detachAudio(p, id)).clip.id};
      })),
      tool('remove_silences', 'Cut the quiet stretches out of a talking clip (and its split-off audio) and close the gaps; later clips move left. threshold = peak level counted as silence (0.02 strict to 0.08 loose, default 0.04); min_seconds = shortest pause to cut (default 0.4).', {id: z.string(), threshold: z.number().min(0.005).max(0.3).optional(), min_seconds: z.number().min(0.1).max(5).optional()}, guard(async ({id, threshold, min_seconds}) => {
        focus(id);
        const r = edit(`remove silences in ${id}`, (p) => T.removeRanges(p, id, this.silences(id, {threshold, minSec: min_seconds})));
        return {removedSeconds: +(r.removed / this.project.fps).toFixed(2), cuts: r.ranges.length};
      })),
      tool('split_at_silences', 'Split a clip in the middle of every pause, without removing anything (each sentence becomes its own clip).', {id: z.string(), threshold: z.number().min(0.005).max(0.3).optional(), min_seconds: z.number().min(0.1).max(5).optional()}, guard(async ({id, threshold, min_seconds}) => {
        focus(id);
        return {ids: edit(`split ${id} at pauses`, (p) => T.splitAtFrames(p, id, this.silences(id, {threshold, minSec: min_seconds}).map(([a, b]) => Math.round((a + b) / 2)))).ids};
      })),
      tool('remove_fillers', 'Cut filler sounds (um, uh, erm, hmm…) and stutters (a word said twice: "I I think") out of a talking clip, timed to the transcript, and close the gaps. extra = more words to treat as fillers for this speaker (e.g. ["like", "basically"]); repeats=false keeps doubled words.', {
        id: z.string(), extra: z.array(z.string()).max(20).optional(), repeats: z.boolean().optional(),
      }, guard(async ({id, extra, repeats}) => {
        const c = this.project.clips.find((x) => x.id === id);
        if (!c?.src || (c.type !== 'video' && c.type !== 'audio')) throw new Error('Pick a video or audio clip with speech');
        focus(id);
        this.update(agent, {type: 'text', text: `Listening to ${c.src} for fillers…`});
        const s = this.span(c);
        const found = SM.fillerRanges(await this.wordsOf(c.src), {extra, repeats}).filter(([a, b]) => a >= s.a - 0.05 && b <= s.b + 0.05);
        if (!found.length) return {cuts: 0, note: 'No fillers or stutters found in this clip'};
        const r = edit(`remove ${found.length} filler(s) in ${id}`, (p) => T.removeRanges(p, id, found.map(([a, b]) => [s.frame(a), s.frame(b)])));
        return {cuts: r.ranges.length, removedSeconds: +(r.removed / this.project.fps).toFixed(2), words: found.map((f) => f[2])};
      })),
      tool('beat_sync', 'Move the cuts on a footage track onto the music beats (roll edits: the outgoing shot gets a few frames longer or shorter, the timeline length stays the same). Cuts further than tolerance_frames from a beat, or without spare footage, stay put. Uses the music clip on the timeline (or the one you name).', {
        track: z.string().optional().describe('Default: the main footage track'), music: z.string().optional().describe('Music clip id; default: the first music clip'), tolerance_frames: z.number().int().min(1).max(30).optional().describe('Default 6 (0.2s at 30fps)'),
      }, guard(async ({track, music, tolerance_frames = 6}) => {
        const m = this.project.clips.find((c) => (music ? c.id === music : c.role === 'music' || c.duck !== undefined)) ?? this.project.clips.find((c) => c.type === 'audio' && this.project.tracks.find((t) => t.id === c.track)?.name === 'Music');
        if (!m?.src) throw new Error('No music on the timeline; use compose_music or place a track first');
        const peaks = this.peaksOf(m.src);
        if (!peaks) throw new Error('The music has no waveform yet; try again in a moment');
        const s = this.span(m);
        const beats = SM.beatsFromPeaks(peaks, {from: s.a, seconds: s.b - s.a}).map((t) => s.frame(s.a + t));
        const tr = track ?? mainTrack(this.project);
        if (!tr) throw new Error('No footage track to sync');
        let res;
        edit(`beat sync ${tr}`, (p) => (res = SM.syncCutsToBeats(p, tr, beats, {tolerance: tolerance_frames})).project);
        return {bpm: SM.tempoOf(beats.map((f) => f / this.project.fps)), beats: beats.length, moved: res.moved.length, cuts: res.moved.map((x) => `${x.from}->${x.to}`), unchanged: res.kept.length};
      })),
      tool('reframe', 'Re-format the whole video for another aspect ratio (9:16 reels/TikTok/Shorts, 16:9 YouTube, 1:1, 4:5 feed): changes the frame size, sets every video and image clip to fill it (cover) and shifts each one so its subject stays in frame. Look at the footage first (inspect_media) and pass where the subject sits in each clip; clips you leave out stay centred.', {
        aspect: z.enum(Object.keys(SM.ASPECTS)),
        focus: z.array(z.object({id: z.string(), x: z.number().min(-1).max(1).describe('Subject position across the source: -1 left edge, 0 centre, 1 right edge'), y: z.number().min(-1).max(1).optional().describe('-1 top, 1 bottom')})).optional(),
      }, guard(async ({aspect, focus: where = []}) => {
        const [W, H] = SM.ASPECTS[aspect];
        const out = [];
        edit(`reframe ${aspect}`, (p) => {
          let n = T.setCanvas(p, {width: W, height: H});
          for (const c of n.clips.filter((x) => (x.type === 'video' || x.type === 'image') && x.src)) {
            const m = n.media.find((x) => x.src === c.src);
            if (!m?.width || !m?.height) continue;
            const f = where.find((x) => x.id === c.id);
            const off = SM.coverOffset({srcW: m.width, srcH: m.height, W, H, fx: f?.x ?? 0, fy: f?.y ?? 0});
            n = T.updateClip(n, c.id, {fit: 'cover', ...off});
            out.push({id: c.id, ...off});
          }
          return n;
        });
        return {width: W, height: H, clips: out};
      })),
      tool('close_gaps', 'Pull the clips on a track together so there are no empty frames between them.', {track: z.string()}, guard(async ({track}) => (edit(`close gaps on ${track}`, (p) => T.closeGaps(p, track)), {ok: true}))),
      tool('freeze_frame', 'Hold a video clip\'s picture at a timeline frame for some seconds (a still is made and inserted; the rest of that track moves right).', {id: z.string(), frame: z.number().int(), seconds: z.number().min(0.2).max(20).optional()}, guard(async ({id, frame, seconds}) => {
        focus(id);
        return {still: await this.freezeFrame({id, frame, seconds}, agent)};
      })),
      tool('delete_clips', 'Delete clips. ripple closes the gaps.', {ids: z.array(z.string()), ripple: z.boolean().optional()}, guard(async ({ids, ripple}) => {
        if (ids[0]) focus(ids[0]);
        const before = ids.map((id) => [id, place(id)]);
        edit(`delete ${ids.join(', ')}${ripple ? ' (ripple)' : ''}`, (p) => T.deleteClips(p, ids, {ripple}));
        for (const [id, b] of before) gesture('delete', id, b);
        return 'ok';
      })),
      tool('set_canvas', 'Change the project frame size, e.g. 1080x1920 for a vertical 9:16 reel, 1920x1080 for 16:9, 1080x1080 for square. Clips keep their timing; set fit "cover" on footage so it fills the new frame.', {width: z.number().int().min(144).max(4096), height: z.number().int().min(144).max(4096)}, guard(async ({width, height}) => {
        this.apply((p) => T.setCanvas(p, {width, height}), `${agent.name}: canvas ${width}x${height}`, agent);
        return {width: this.project.width, height: this.project.height};
      })),
      tool('add_track', 'Add a video (top layer) or audio track.', {kind: z.enum(['video', 'audio'])}, guard(async ({kind}) => ({id: edit(`add ${kind} track`, (p) => T.addTrack(p, kind)).track.id}))),
      ...this.motionTools(agent, {assets, pending, edit, focus, gesture}),
    ];
  }

  motionTools(agent, {assets = [], pending, edit, focus, gesture}) {
    edit ??= (label, fn) => this.apply(fn, `${agent.name}: ${label}`, agent);
    focus ??= (clipId) => this.update(agent, {type: 'focus', clipId});
    return [
      tool('get_scene_text', 'Every word a motion-graphic scene clip shows (titles, names, labels, spelt-out words), as editable fields. Use it before changing wording.', {id: z.string().describe('Scene clip id')}, guard(async ({id}) => this.sceneTexts(id))),
      tool('edit_scene_text', 'Change words inside a built motion graphic without rebuilding it: each change replaces one field\'s exact text (from get_scene_text). Instant and keeps the design and animation. Use it for every wording fix (typos, names, numbers, a different word); use revise_motion_graphic only when the design must change.', {
        id: z.string().describe('Scene clip id'), changes: z.array(z.object({from: z.string().describe('The field\'s current text, exactly'), to: z.string()})).min(1).max(30),
      }, guard(async ({id, changes}) => {
        focus(id);
        return this.setSceneTexts(id, changes, agent);
      })),
      tool('create_motion_graphic', 'Have a motion designer build a new animated scene clip. Returns immediately with the clip id; the scene appears when built.', {
        name: z.string().regex(/^[A-Z][A-Za-z0-9]*$/).describe('Unique PascalCase scene name'),
        brief: z.string().describe('Self-contained description: content, layout, motion, timing, colours. Say "transparent background" for overlays. Name any media path it uses. To work with the picture itself say which footage layers it uses: "under" (the shot under the scene), "subject" (the person cut out, for type and shapes behind and around them), or "out" and "in" for a custom transition placed across a cut.'),
        start: z.number().int().min(0),
        duration: z.number().int().min(1),
        track: z.string().optional(),
      }, guard(async ({name, brief, start, duration, track}) => {
        if (this.project.clips.some((c) => c.scene === name)) throw new Error(`Scene ${name} exists; use revise_motion_graphic`);
        const r = edit(`motion graphic ${name}`, (p) => T.addClip(p, {type: 'scene', scene: name, name, brief, start, duration, track}));
        focus(r.clip.id);
        gesture?.('add', r.clip.id);
        pending.push(this.buildScene({name, brief, clipId: r.clip.id, durationInFrames: duration}, this.project.style, undefined, this.sceneAssets(assets, brief)));
        return {id: r.clip.id, track: r.clip.track, status: 'building'};
      })),
      tool('revise_motion_graphic', 'Have a motion designer change an existing scene clip.', {id: z.string(), change: z.string()}, guard(async ({id, change}) => {
        const c = this.project.clips.find((x) => x.id === id && x.type === 'scene') ?? (() => {
          throw new Error(`${id} is not a scene clip`);
        })();
        focus(id);
        pending.push(this.buildScene({name: c.scene, brief: c.brief ?? '', clipId: id, durationInFrames: c.duration}, this.project.style, change, this.sceneAssets(assets, `${c.brief} ${change}`)));
        return {status: 'revising'};
      })),
    ];
  }

  // tagged assets plus any bin media the brief names (cutouts made along the way)
  sceneAssets(assets, brief = '') {
    const named = this.project.media.filter((m) => brief.includes(m.src)).map((m) => m.src);
    return this.resolveAssets([...new Set([...assets.map((a) => a.src ?? a), ...named])]);
  }

  visionTools(agent) {
    return [
      tool('inspect_media', 'Look inside a media file from the bin: frames you can see, shot changes, motion per second and silences (quiet spots safe to cut on). Use from/to (seconds) to zoom into part of a long clip.', {
        src: z.string(), from: z.number().min(0).optional(), to: z.number().min(0).optional(), frames: z.number().int().min(2).max(16).optional(),
      }, guard(async ({src, from, to, frames}) => {
        const m = this.project.media.find((x) => x.src === src) ?? (() => {
          throw new Error(`No media ${src} in the bin`);
        })();
        this.update(agent, {type: 'text', text: `Looking at ${src}…`});
        return inspectMedia(this.dir, m, {from, to, frames});
      })),
      tool('extract_frames', 'Export still frames from a video in the bin as PNGs and add them to the bin (media/<prefix>_<frame>.png), e.g. for a freeze frame, a thumbnail, or a still to cut out with cut_out_subject (people/objects on busy footage) or prepare_product (product on a plain backdrop). Give source frame numbers (frames) and/or source seconds (seconds). Size defaults to the project canvas, cover-cropped.', {
        src: z.string(),
        frames: z.array(z.number().int().min(0)).max(32).optional().describe('Source frame numbers at the clip\'s own frame rate'),
        seconds: z.array(z.number().min(0)).max(32).optional().describe('Source times in seconds'),
        width: z.number().int().min(16).max(4096).optional(), height: z.number().int().min(16).max(4096).optional(),
        fit: z.enum(['cover', 'contain', 'none']).optional().describe('cover (crop to fill, default), contain (letterbox), none (source size)'),
        prefix: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional().describe('File name prefix, default "frame"'),
      }, guard(async ({src, frames = [], seconds = [], width, height, fit = 'cover', prefix = 'frame'}) => {
        const m = this.project.media.find((x) => x.src === src && x.type === 'video') ?? (() => {
          throw new Error(`No video ${src} in the bin`);
        })();
        if (!frames.length && !seconds.length) throw new Error('Give frames or seconds');
        this.update(agent, {type: 'text', text: `Exporting ${frames.length + seconds.length} frame(s) from ${src}…`});
        const added = await P.extractFrames(this.dir, src, {frames, seconds, width: width ?? this.project.width, height: height ?? this.project.height, fit, prefix, duration: m.duration});
        const fresh = added.filter((f) => !this.project.media.some((x) => x.src === f.src));
        if (fresh.length) this.apply((p) => ({...p, media: [...p.media, ...fresh.map(({frame, seconds, ...f}) => f)]}), `${agent.name}: ${fresh.length} still(s) from ${src}`, agent);
        return {stills: added.map((f) => ({src: f.src, frame: f.frame, seconds: f.seconds, width: f.width, height: f.height}))};
      })),
      tool('watch_timeline', 'Render the current cut and look at it: frames on both sides of every cut plus regular samples, the shot list and mechanical problems (black frames, flash frames, clipped words, black bars, unreadable text, jump cuts, no sound). from/to in seconds. Each call is a render, so do not watch one small spot at a time: after a batch of changes give every moment you need to check in at (seconds, up to 24, anywhere in the cut) and look at them all in one call.', {
        from: z.number().min(0).optional(), to: z.number().min(0).optional(), max: z.number().int().min(4).max(24).optional(),
        at: z.array(z.number().min(0)).min(1).max(24).optional().describe('Exact moments to look at, in seconds: several spots in one render (replaces from/to/max)'),
      }, guard(async ({from, to, max, at}) => {
        this.update(agent, {type: 'text', text: 'Rendering the cut to watch it…'});
        P.syncScenes(this.dir);
        await this.sceneFootage({say: (text) => this.update(agent, {type: 'text', text})}).catch(() => {});
        const fps = this.project.fps;
        return watchTimeline(this.dir, this.project, {from: from !== undefined ? Math.round(from * fps) : 0, to: to !== undefined ? Math.round(to * fps) : undefined, max: max ?? (this.iter ? 10 : undefined), at: at?.map((s) => s * fps), signal: this.runSignal()});
      })),
      tool('transcribe_media', 'Hear what is said in a clip: the words with start/end seconds, grouped into phrases. Use it to know which line a take says, to spot stumbles and restarts, and to put cuts between words. from/to (seconds) narrows the result.', {
        src: z.string(), from: z.number().min(0).optional(), to: z.number().min(0).optional(),
      }, guard(async ({src, from = 0, to = Infinity}) => {
        if (!this.project.media.some((x) => x.src === src)) throw new Error(`No media ${src} in the bin`);
        this.update(agent, {type: 'text', text: `Listening to ${src}…`});
        const r = await transcribe(this.dir, src);
        const inRange = (w) => w.end > from && w.start < to;
        const words = r.words.filter(inRange);
        return {src, text: words.map((w) => w.word).join(' ') || '(no speech)', phrases: r.phrases.filter(inRange), words: words.map((w) => [w.word, w.start, w.end])};
      })),
      tool('match_script', 'Give the script; every clip in the bin is transcribed and each script line gets the takes that say it, best first, with in/out seconds that sit in the pauses (never mid-word), a word-for-word score and notes on missing/extra words and restarts. Also lists clips that say nothing from the script. Use this before placing any talking footage.', {
        script: z.string().min(1), srcs: z.array(z.string()).optional().describe('Only these clips (default: all with sound)'),
      }, guard(async ({script, srcs}) => {
        const media = this.project.media.filter((m) => !srcs?.length || srcs.includes(m.src));
        return matchScript(this.dir, media, script, {onClip: (src) => this.update(agent, {type: 'text', text: `Listening to ${src}…`})});
      })),
      tool('find_moments', 'Search what is said across the footage: give words or a phrase ("where do I mention pricing") and get every place it is said, best first, with src, in/out seconds, the surrounding words and the timeline clips that already use it.', {
        query: z.string().min(2), srcs: z.array(z.string()).optional().describe('Only these clips (default: everything with sound)'),
      }, guard(async ({query, srcs}) => {
        const hits = [];
        for (const m of this.speaking(srcs)) {
          if (!cachedWords(this.dir, m.src)) this.update(agent, {type: 'text', text: `Listening to ${m.src}…`});
          for (const h of SM.searchWords(await this.wordsOf(m.src), query)) {
            const used = this.project.clips.filter((c) => c.src === m.src && (() => {
              const s = this.span(c);
              return h.start < s.b && h.end > s.a;
            })()).map((c) => ({id: c.id, frame: this.span(c).frame(h.start)}));
            hits.push({src: m.src, ...h, onTimeline: used});
          }
        }
        hits.sort((a, b) => b.score - a.score);
        return hits.length ? hits.slice(0, 12) : `Nobody says "${query}" in the footage`;
      })),
      tool('pick_highlights', 'Find the moments that would work as stand-alone clips (shorts, teasers, a cold open): complete sentences of min..max seconds scored for hook words up front, questions, numbers, energy and pace, best first, with src and in/out seconds. Watch or read the top ones before using them.', {
        count: z.number().int().min(1).max(20).optional(), min_seconds: z.number().min(2).max(120).optional(), max_seconds: z.number().min(4).max(180).optional(), srcs: z.array(z.string()).optional(),
      }, guard(async ({count = 5, min_seconds = 8, max_seconds = 45, srcs}) => {
        const all = [];
        for (const m of this.speaking(srcs)) {
          if (!cachedWords(this.dir, m.src)) this.update(agent, {type: 'text', text: `Listening to ${m.src}…`});
          for (const h of SM.pickHighlights(await this.wordsOf(m.src), {peaks: this.peaksOf(m.src), minSec: min_seconds, maxSec: Math.max(max_seconds, min_seconds + 2), count})) all.push({src: m.src, ...h});
        }
        all.sort((a, b) => b.score - a.score);
        return all.length ? all.slice(0, count) : 'No speech long enough for a highlight';
      })),
      tool('export_still', 'Save the timeline at one moment as a full-size PNG in the media bin (graphics, captions and grade included): a thumbnail or cover image. Build the title or graphic on the timeline first, then export the frame.', {
        second: z.number().min(0), name: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional().describe('File name, default "thumbnail"'),
      }, guard(async ({second, name = 'thumbnail'}) => {
        const frame = Math.min(Math.max(0, Math.round(second * this.project.fps)), Math.max(0, T.projectDuration(this.project) - 1));
        this.update(agent, {type: 'text', text: `Rendering the frame at ${second}s…`});
        P.syncScenes(this.dir);
        const tmp = path.join(this.dir, '.cache', 'stills');
        fs.mkdirSync(tmp, {recursive: true});
        const file = await exportStill(this.dir, this.project, frame, path.join(tmp, `${name}.png`));
        const {media} = await this.importMedia([file], {actor: agent});
        return {src: media[0], frame, width: this.project.width, height: this.project.height};
      })),
    ];
  }

  audioTools(agent) {
    return [
      tool('list_voices', 'Voices available for voice-over on this Mac.', {lang: z.string().optional().describe('e.g. en_US')}, guard(async ({lang}) => (await listVoices()).filter((v) => !lang || v.lang === lang).slice(0, 60))),
      tool('generate_voiceover', 'Speak a line and add it to the media bin. Returns its src and length; place it with add_clip (type audio) or have the Editor place it.', {
        text: z.string().min(1).max(4000), voice: z.string().optional().describe('From list_voices; default system voice'), rate: z.number().min(90).max(320).optional().describe('Words per minute, about 175 is natural; 190-210 for energetic reels'),
      }, guard(async ({text, voice, rate}) => {
        this.update(agent, {type: 'text', text: `Recording voice-over: "${text.slice(0, 60)}${text.length > 60 ? '…' : ''}"`});
        const wav = await voiceover(this.dir, {text, voice, rate});
        const {media} = await this.importMedia([wav], {actor: agent});
        const m = this.project.media.find((x) => x.src === media[0]);
        return {src: m.src, seconds: Math.round(m.duration * 100) / 100, frames: Math.ceil(m.duration * this.project.fps), text};
      })),
      tool('level_voices', 'Even out the voice level: every talking clip (and voice-over) gets the volume that brings its speech to the same loudness, so no take is suddenly quieter or louder. Also reports clips whose source is clipped (distorted), which volume cannot fix. target 0.4 quiet to 0.8 loud, default 0.6.', {
        target: z.number().min(0.2).max(0.95).optional(), ids: z.array(z.string()).optional().describe('Only these clips'),
      }, guard(async ({target = 0.6, ids}) => {
        const voice = (c) => (c.type === 'audio' || (c.type === 'video' && this.project.media.find((m) => m.src === c.src)?.hasAudio !== false && (c.volume ?? 1) > 0)) && c.src && c.role !== 'music' && c.role !== 'sfx' && c.duck === undefined;
        const set = [], clipped = [];
        for (const c of this.project.clips.filter((x) => voice(x) && (!ids?.length || ids.includes(x.id)))) {
          const peaks = this.peaksOf(c.src);
          if (!peaks) continue;
          const s = this.span(c);
          const lv = SM.speechLevel(peaks, {from: s.a, seconds: s.b - s.a});
          if (!lv.level) continue;
          set.push({id: c.id, volume: SM.gainFor(lv.level, target), level: +lv.level.toFixed(2)});
          if (lv.clipped > 0.01) clipped.push(c.id);
        }
        if (!set.length) throw new Error('No talking clips with a waveform to level');
        this.apply((p) => set.reduce((n, x) => T.updateClip(n, x.id, {volume: x.volume}), p), `${agent.name}: level voices`, agent);
        return {levelled: set, clipped: clipped.length ? {ids: clipped, note: 'These sources are distorted; lower their volume does not remove it. Prefer another take.'} : undefined};
      })),
    ];
  }

  productTools(agent) {
    return [
      tool('prepare_product', 'Lift a product image off its plain backdrop into a transparent PNG cutout (added to the bin) and get its main colours. Use the cutout in every product scene.', {src: z.string()}, guard(async ({src}) => {
        const m = this.project.media.find((x) => x.src === src && x.type === 'image') ?? (() => {
          throw new Error(`No image ${src} in the bin`);
        })();
        this.update(agent, {type: 'text', text: `Cutting out ${src}…`});
        const r = await prepareProduct(this.dir, m.src, this.visualProvider);
        if (r.ok && !r.already && !this.project.media.some((x) => x.src === r.src)) {
          this.apply((p) => ({...p, media: [...p.media, {src: r.src, type: 'image', duration: 0, width: r.width, height: r.height, isImage: true, hasVideo: true}]}), `${agent.name}: cutout ${r.src}`, agent);
        }
        return r.ok ? {cutout: r.src, width: r.width, height: r.height, palette: r.palette, original: src, note: r.already ? 'The image already has a transparent background.' : `Backdrop ${r.backdrop} removed.`} : {cutout: null, palette: r.palette, reason: r.reason};
      })),
      tool('cut_out_subject', 'Cut the subject (people, pets, stickers, products) out of images on ANY background, busy footage stills included, using an AI matting model. Each cutout keeps the full canvas size and the subject in its original position, on transparency, and is added to the bin as media/<prefix>_<rest of name>.png (freeze_0133.png -> cut_0133.png). Use extract_frames first to get stills from video. Slow: about 2-5 s per image, plus a one-time setup of a few minutes.', {
        srcs: z.array(z.string()).min(1).max(32),
        subject: z.enum(['person', 'object', 'fast']).optional().describe('person (default: people plus what they hold or what is on them), object (products, animals, things), fast (quicker, rougher)'),
        prefix: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional().describe('Output name prefix, default "cut"'),
      }, guard(async ({srcs, subject = 'person', prefix = 'cut'}) => {
        const out = await this.cutout(srcs, {subject, prefix, actor: agent, say: (text) => this.update(agent, {type: 'text', text})});
        return {cutouts: out.map(({original, src, width, height, coverage, box}) => ({original, cutout: width ? src : null, width, height, subjectBox: box, coverage, note: !width ? 'failed' : coverage < 0.01 ? 'almost nothing kept: no clear subject' : undefined}))};
      })),
      this.behindTool(agent),
    ];
  }

  // "Text behind the person", for every agent that places type: the Editor and the Visual Director.
  behindTool(agent) {
    return tool('text_behind_subject', 'The "text behind the person" effect on a video clip: cuts the main subject out of every frame (AI matting, about 0.3 s per frame, only the part of the clip that is used; keep it to short clips, under ~10 s), then stacks original footage -> text -> cut-out subject, so big words sit behind the head and shoulders. Flat type in any font and weight. Best for hooks: 1-3 huge words, partly covered by the head, 1-3 s. Without text it only adds the cut-out on top (then place your own text or a motion graphic on the "Behind" track between them). The cut-out follows the clip if it is moved; trimming the clip removes it (run again).', {
      clipId: z.string(), text: z.string().max(40).optional(),
      start: z.number().int().min(0).optional().describe('Text start frame (default: the clip start)'), duration: z.number().int().min(1).optional(),
      font: z.string().optional().describe('Font from the font guide, default Anton'), fontWeight: z.number().int().min(100).max(900).optional().describe('Default 900'),
      fontSize: z.number().optional().describe('Default about a quarter of the frame width'), color: z.string().optional(), align: z.enum(['top', 'center', 'bottom']).optional(),
      x: z.number().optional().describe('Text offset in px from the horizontal centre (positive = right)'),
      y: z.number().optional().describe('Text offset in px (positive = down)'),
      fadeIn: z.number().int().min(0).max(60).optional(), fadeOut: z.number().int().min(0).max(60).optional(),
      transition: z.enum(['fade', 'slide', 'zoom', 'wipe']).optional().describe('How the fadeIn/fadeOut frames animate; zoom over 3-5 frames is a pop'),
      subject: z.enum(['person', 'object', 'best']).optional().describe('person (default, fast), object (products, animals), best (finest hair edges, about 30x slower: only for 1-3 s clips)'),
    }, guard(async ({clipId, text, subject = 'person', ...look}) => {
      const c = this.project.clips.find((x) => x.id === clipId);
      if (c && c.duration / this.project.fps > (subject === 'best' ? 4 : 30)) throw new Error('That clip is long; split out the few seconds you want the effect on first (about 1 s of processing per frame)');
      if (look.font) this.knownFont(look.font);
      return this.subjectMatte(clipId, {subject, actor: agent, say: (t) => this.update(agent, {type: 'text', text: t}), text: text ? {text, ...look} : undefined});
    }));
  }

  // a font the renderer can load: the font guide's or one of the user's own
  knownFont(name) {
    const ok = allFonts(P.listUserFonts().map((f) => f.name));
    if (!ok.includes(name)) throw new Error(`Unknown font "${name}". Pick one of: ${ok.join(', ')}`);
    return name;
  }

  // Editor edits the timeline through tools, sees the media and its own cut, and can spawn builders for new motion graphics.
  // every top-level edit ends with the Slop Killer's check (afterJob skips nested runs)
  async edit(args = {}) {
    const r = await this.iterated({}, () => this.editRun(args));
    await this.afterJob('edit', args);
    return r;
  }

  async editRun({instruction, selection = [], directions = [], persona, assets: srcs = [], parent}) {
    const assets = this.resolveAssets(srcs);
    const agent = this.spawn('editor', persona?.name ?? 'Editor', {parent, purpose: instruction.slice(0, 4000)});
    if (persona?.model) agent.model = runnableModel(persona.model);
    this.retryable(agent, () => this.edit({instruction, selection: selection.filter((id) => this.project.clips.some((c) => c.id === id)), directions, persona, assets: srcs}), {kind: 'edit', args: {instruction, selection, directions, persona, assets: srcs}});
    const pending = [];
    // a saved @agent the user limited to some abilities gets only those tool groups (like a specialist)
    const caps = Array.isArray(persona?.capabilities) ? persona.capabilities : null;
    const tools = this.withUser(agent, caps ? this.toolsFor(agent, caps, {assets, pending}) : [...this.timelineTools(agent, {assets, pending}), ...this.visionTools(agent), ...this.audioTools(agent), ...this.productTools(agent), ...this.finishTools(agent),
      // the Editor is sent matte repairs, so it can set and remove the room behind the speaker itself
      ...this.visualTools(agent).filter((t) => ['matte_background', 'clear_fx'].includes(t.name))]);
    const server = createSdkMcpServer({name: 'timeline', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools});
    try {
      return await this.drive(agent, editor({...this.common(agent, instruction, {generate: !caps || caps.includes('generate') || caps.includes('timeline')}), model: agent.model, rules: this.rules.editor, persona, assets, instruction, selection, directions, timeline: T.describe(this.project), tools: caps?.includes('research') ? ['WebSearch', 'WebFetch'] : [], mcpServers: {timeline: server}, mcpTools: tools.map((t) => `mcp__timeline__${t.name}`)}));
    } finally {
      await Promise.allSettled(pending);
      P.syncScenes(this.dir);
      await P.commit(this.dir, `Edit: ${instruction.slice(0, 60)}`);
    }
  }

  // The tool groups a set of capabilities unlocks (specialists, and saved @agents the user limited).
  toolsFor(agent, capabilities, {assets, pending}) {
    const has = (c) => capabilities.includes(c);
    const tools = [];
    if (has('timeline')) tools.push(...this.timelineTools(agent, {assets, pending}));
    else tools.push(tool('get_timeline', 'Tracks, clips, scenes and media on the timeline now.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), media: this.project.media.map(({src, type, duration, width, height, hasAudio}) => ({src, type, seconds: duration, width, height, hasAudio}))}))));
    if (has('motion') && !has('timeline')) tools.push(...this.motionTools(agent, {assets, pending}));
    if (has('vision') || has('audio') || has('timeline') || has('product')) tools.push(...this.visionTools(agent));
    if (has('audio')) tools.push(...this.audioTools(agent));
    if (has('product') || has('timeline')) tools.push(...this.productTools(agent));
    if (has('timeline') || has('audio')) tools.push(...this.finishTools(agent));
    return tools;
  }

  // A specialist the Orchestrator creates on the fly, with only the capabilities it asked for.
  async specialist(args) {
    return this.iterated({}, () => this.specialistRun(args));
  }

  async specialistRun({name, brief, task, capabilities = [], directions = [], assets: srcs = [], parent}) {
    const agent = this.spawn('specialist', name, {parent, purpose: task.slice(0, 4000)});
    agent.capabilities = capabilities;
    this.emit('agent', {...agent});
    this.retryable(agent, () => this.specialist({name, brief, task, capabilities, directions, assets: srcs, parent}), {kind: 'specialist', args: {name, brief, task, capabilities, directions, assets: srcs}});
    const assets = this.resolveAssets(srcs);
    const pending = [];
    const has = (c) => capabilities.includes(c);
    const tools = this.withUser(agent, this.toolsFor(agent, capabilities, {assets, pending}));
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools});
    try {
      const r = await this.drive(agent, specialist({...this.common(agent, `${brief}\n${task}`, {generate: has('generate')}), model: agent.model, rules: this.rules.specialist, name, brief, task, tools: has('research') ? ['WebSearch', 'WebFetch'] : [], assets, directions, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}));
      return r.text;
    } finally {
      await Promise.allSettled(pending);
      P.syncScenes(this.dir);
      if (has('timeline') || has('motion') || has('audio') || has('product')) await P.commit(this.dir, `${name}: ${task.slice(0, 60)}`);
    }
  }

  // Scout studies a reference video (link or file) and saves a reusable style direction to the Library.
  async inspire({url, file, note}) {
    const agent = this.spawn('scout', 'Scout');
    this.retryable(agent, () => this.inspire({url, file, note}), {kind: 'inspire', args: {url, file, note}});
    try {
      return await studyReference({dir: this.dir, url, file, note, common: {...this.common(agent, note ?? ''), model: agent.model, rules: this.rules.scout}, say: (text) => this.update(agent, {type: 'text', text}), drive: (stream) => this.drive(agent, stream), mcp: this.saveServer(agent)});
    } catch (e) {
      if (agent.status === 'running') this.update(agent, {type: 'error', text: e.message});
      throw e;
    }
  }

  // ---- the music team: search, download and lay in free, openly licensed tracks ----
  musicTools(agent, {commercial = true} = {}) {
    const fps = () => this.project.fps;
    const tools = [
      tool('search_free_music', 'Search free, openly licensed music (Jamendo, Freesound, ccMixter, Wikimedia via Openverse). Only returns tracks whose license allows use in a video. Use short library-style keywords, two words work best ("cinematic epic", "lofi chill"), never artist or song names.', {
        query: z.string().min(2), min_seconds: z.number().min(0).optional(), max_seconds: z.number().min(1).optional(), instrumental: z.boolean().optional().describe('true = skip tracks tagged with vocals'),
      }, guard(async ({query, min_seconds = 0, max_seconds, instrumental}) => {
        this.update(agent, {type: 'text', text: `Searching free music: "${query}"…`});
        const r = await M.searchMusic(query, {commercial, minSeconds: min_seconds, maxSeconds: max_seconds ?? Infinity, instrumental});
        return r.length ? r : `No open-licensed tracks for "${query}". Try broader words.`;
      })),
      tool('download_track', 'Download a track from search_free_music into the media bin by its id, and record its credit in notes/credits.md. Returns its src and length.', {id: z.string()}, guard(async ({id}) => {
        this.update(agent, {type: 'text', text: 'Downloading the track…'});
        const t = await M.downloadMusic(id, this.dir, {commercial});
        const {media} = await this.importMedia([t.file], {actor: agent});
        const m = this.project.media.find((x) => x.src === media[0]);
        M.addCredit(this.dir, t, m.src);
        return {src: m.src, seconds: +m.duration.toFixed(2), title: t.title, artist: t.creator, license: t.license.toUpperCase(), credit: t.attribution, creditRequired: t.credit};
      })),
      tool('place_music', 'Put a music file from the bin under the video on the Music track, ducked under speech, with fades. start_second skips into the track (to land its drop where you want it); at_second is where it starts on the timeline; seconds is how long it plays (default: to the end of the video). Replaces music already in that stretch. Returns the beat and drop frames.', {
        src: z.string(), start_second: z.number().min(0).optional(), at_second: z.number().min(0).optional(), seconds: z.number().min(1).optional(),
        volume: z.number().min(0).max(1).optional().describe('Level in the gaps, default 0.6'), duck: z.number().min(0).max(1).optional().describe('Level under speech as a fraction of volume, default 0.3'),
        fade_in: z.number().min(0).max(5).optional(), fade_out: z.number().min(0).max(8).optional(),
      }, guard(async ({src, start_second = 0, at_second = 0, seconds, volume = 0.6, duck = 0.3, fade_in = 0.4, fade_out = 1.5}) => {
        const m = this.project.media.find((x) => x.src === src && (x.type === 'audio' || x.hasAudio));
        if (!m) throw new Error(`No audio ${src} in the bin`);
        const at = Math.round(at_second * fps());
        const end = T.projectDuration(this.project);
        const avail = Math.max(1, Math.round((m.duration - start_second) * fps()));
        const len = Math.max(1, Math.min(avail, seconds ? Math.round(seconds * fps()) : Math.max(fps(), end - at)));
        const edit = (label, fn) => this.apply(fn, `${agent.name}: ${label}`, agent);
        const track = this.audioTrack('Music', edit);
        let id;
        edit(`music ${path.basename(src)}`, (p) => {
          const n = {...p, clips: p.clips.filter((c) => !(c.track === track && c.start < at + len && at < c.start + c.duration))};
          const r = T.addClip(n, {type: 'audio', src, name: `Music · ${path.basename(src).replace(/\.\w+$/, '')}`, role: 'music', track, start: at, duration: len, sourceDuration: Math.round(m.duration * fps()), trimBefore: Math.round(start_second * fps()), volume, duck, fadeIn: Math.round(fade_in * fps()), fadeOut: Math.round(fade_out * fps())});
          id = r.clip.id;
          return r.project;
        });
        const peaks = this.peaksOf(src);
        const beats = peaks ? SM.beatsFromPeaks(peaks, {from: start_second, seconds: len / fps()}) : [];
        // the biggest lift in level: where the track "drops"
        const drops = peaks ? dropsIn(peaks, start_second, len / fps()) : [];
        return {id, track, startsAt: at, frames: len, bpm: SM.tempoOf(beats), beatFrames: beats.map((b) => at + Math.round(b * fps())).slice(0, 200), dropFrames: drops.map((d) => at + Math.round(d * fps())), ducked: 'under every spoken word'};
      })),
    ];
    const place = tools.find((t) => t.name === 'place_music');
    const videoOf = (payoff) => ({seconds: T.projectDuration(this.project) / fps(), payoff: payoff ?? this.payoffSecond()});
    tools.push(
      tool('shortlist_music', 'Rank the music already in the media bin (downloaded or imported tracks) for this video: long enough, a drop that can land on the payoff, tempo on the brief, ends on a downbeat, and (with Earshot) how much it sounds like the mood. Returns the top 3 with reasons; ask the user to choose when the top two are close.', {
        srcs: z.array(z.string()).max(20).optional().describe('Default: every audio file in the bin that is not an effect'),
        bpm_min: z.number().min(40).max(220).optional(), bpm_max: z.number().min(40).max(220).optional(),
        mood: z.string().max(120).optional().describe('The feel in words, e.g. "dark driving trap with heavy 808s" (heard with Earshot when installed)'),
        payoff_second: z.number().min(0).optional().describe('Default: the payoff beat of story.json'),
      }, guard(async ({srcs, bpm_min, bpm_max, mood, payoff_second}) => {
        const list = srcs ?? this.project.media.filter((m) => m.type === 'audio' && !/^media\/(sfx|es-)/.test(m.src) && m.duration >= 8).map((m) => m.src);
        const video = videoOf(payoff_second);
        const rows = [];
        for (const src of list) {
          const t = this.trackFacts(src);
          if (!t) continue;
          let matchZ;
          if (mood && this.earshot?.available) matchZ = (await this.earshot.call('match', {path: path.join(this.dir, 'public', src), query: mood}).catch(() => null))?.z;
          rows.push({src, ...MF.scoreTrack(t, video, {bpmMin: bpm_min, bpmMax: bpm_max, matchZ})});
        }
        rows.sort((a, b) => b.score - a.score);
        return {video: {seconds: +video.seconds.toFixed(2), payoff: video.payoff}, top: rows.slice(0, 3).map(({src, score, why, plan}) => ({src, score, why, fit: plan})), considered: rows.length};
      })),
      tool('fit_music', 'Lay a track so its drop lands on the payoff (story.json, or payoff_second) and the music lets go on a bar line at the last frame: works out the skip into the track, a late entry if the drop comes early, and the fade-out from the last downbeat. Replaces music already there. Use it instead of place_music whenever the video has a payoff moment.', {
        src: z.string(), payoff_second: z.number().min(0).optional(),
        volume: z.number().min(0).max(1).optional(), duck: z.number().min(0).max(1).optional(),
      }, guard(async ({src, payoff_second, volume, duck}) => {
        const t = this.trackFacts(src);
        if (!t) throw new Error(`No waveform for ${src} yet: it must be an audio file in the bin`);
        const plan = MF.fitPlan(t, videoOf(payoff_second));
        const r = await place.handler({src, start_second: plan.start_second, at_second: plan.at_second, seconds: plan.seconds, fade_out: plan.fade_out, fade_in: plan.at_second > 0 ? 0.15 : 0.4, ...(volume !== undefined && {volume}), ...(duck !== undefined && {duck})});
        if (r.isError) throw new Error(r.content?.[0]?.text?.replace(/^Error: /, '') ?? 'place_music failed');
        const placed = JSON.parse(r.content?.[0]?.text ?? '{}');
        const snap = plan.endSnap != null ? ` The video ends ${Math.abs(plan.endSnap * 1000).toFixed(0)}ms ${plan.endSnap > 0 ? 'before' : 'after'} a downbeat: ${plan.endSnap > 0 ? 'extending' : 'trimming'} the last clip by ${Math.round(Math.abs(plan.endSnap) * fps())} frames ends the music on the beat.` : '';
        return {...placed, plan, summary: `${plan.drop != null ? `Drop lands at ${plan.dropOnTimeline}s.` : 'No drop aligned.'} ${plan.endsOnBeat ? 'Ends on a downbeat.' : `Fades out over ${plan.fade_out}s from the last bar line.`}${snap}`, notes: plan.notes};
      })),
    );
    return tools;
  }

  // The music team as one step: the Music Researcher writes a brief, the Soundtrack Finder gets the track and lays it in.
  async soundtrack(args) {
    return this.iterated({}, () => this.soundtrackRun(args));
  }

  async soundtrackRun({task, directions = [], parent, commercial = true}) {
    // inside a job the Director has already decided what the music should do, so the Finder starts at once
    if (parent) return this.findTrack({task, parent, commercial, brief: this.musicBrief(task)});
    // 1. research
    const researcher = this.spawn('music', 'Music Researcher', {parent, purpose: task.slice(0, 4000)});
    this.retryable(researcher, () => this.soundtrack({task, directions, commercial}), {kind: 'soundtrack', args: {task, directions, commercial}});
    const look = this.withUser(researcher, [
      tool('get_timeline', 'Tracks, clips and media on the timeline now.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), seconds: +(T.projectDuration(this.project) / this.project.fps).toFixed(2)}))),
      ...this.visionTools(researcher).filter((t) => ['inspect_media', 'transcribe_media', 'watch_timeline', 'find_moments'].includes(t.name)),
    ]);
    const lookServer = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools: look});
    const r = await this.drive(researcher, musicResearcher({...this.common(researcher, task), model: researcher.model, rules: this.rules.music, task, directions, timeline: T.describe(this.project), mcpServers: {studio: lookServer}, mcpTools: look.map((t) => `mcp__studio__${t.name}`)}));
    const brief = r.output;
    if (!brief?.queries?.length) throw new Error('The Music Researcher did not return a music brief');
    this.log({agent: 'Music Researcher', role: 'music', kind: 'note', detail: `Brief: ${brief.summary} (${brief.genres.join(', ')}, ${brief.bpm.min}-${brief.bpm.max} BPM)`});
    // 2. find and place
    return this.findTrack({task, commercial, brief});
  }

  // A music brief from what is already known: the Director's words, the length and the moments of the story plan.
  musicBrief(task) {
    const story = SP.readStory(this.dir);
    const seconds = +(T.projectDuration(this.project) / this.project.fps).toFixed(2) || story?.length || 30;
    return {summary: task, seconds, drops: story?.payoff?.at != null ? [story.payoff.at] : [], ...(story && {premise: story.premise, arc: story.beats.map((b) => `${b.at}s ${b.name} ${b.intensity}`).join(', ')})};
  }

  async findTrack({task, brief, parent, commercial = true}) {
    const finder = this.spawn('soundtrack', 'Soundtrack Finder', {parent, purpose: brief.summary});
    const finishing = [...this.finishTools(finder), ...this.timelineTools(finder, {pending: []})].filter((t) => ['compose_music', 'duck_music', 'beat_sync', 'get_timeline', 'delete_clips', 'sound_pass', 'add_sfx'].includes(t.name));
    const tools = this.withUser(finder, [...this.musicTools(finder, {commercial}), ...finishing]);
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools});
    try {
      const f = await this.drive(finder, soundtrackFinder({...this.common(finder, task ?? ''), model: finder.model, rules: this.rules.soundtrack, brief, task, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}));
      return {brief, report: f?.text ?? ''};
    } finally {
      await P.commit(this.dir, `Soundtrack: ${brief.summary.slice(0, 60)}`);
    }
  }

  // ---- frame treatments: impact frames, main-character aura, blank frames, slides, 3D titles ----
  // Every frame here is a timeline frame; clip.fx stores them from the clip start (core/timeline.mjs FX_TYPES).
  visualTools(agent) {
    const edit = (label, fn) => this.apply(fn, `${agent.name}: ${label}`, agent);
    const fps = () => this.project.fps;
    const clipAt = (id) => this.project.clips.find((c) => c.id === id) ?? (() => {
      throw new Error(`No clip ${id}`);
    })();
    const inClip = (c, at, frames) => {
      const local = at - c.start;
      if (local < 0 || local + frames > c.duration) throw new Error(`Frames ${at}-${at + frames} fall outside clip ${c.id} (${c.start}-${c.start + c.duration})`);
      return local;
    };
    // add one treatment, replacing any of the same kind it overlaps
    const addFx = (c, entry) => {
      const keep = (c.fx ?? []).filter((f) => f.type !== entry.type || f.at + f.frames <= entry.at || entry.at + entry.frames <= f.at);
      edit(`${entry.type} on ${c.id} at ${c.start + entry.at}`, (p) => T.updateClip(p, c.id, {fx: [...keep, entry].sort((a, b) => a.at - b.at)}));
      this.update(agent, {type: 'focus', clipId: c.id});
    };
    // the subject cut-out of a video clip, made on first use (AI matting of the clip's frames)
    const cutOut = async (c, subject) => {
      if (c.alpha) return c;
      const have = this.project.clips.find((x) => x.matteOf === c.id);
      if (have) return have;
      if (c.type !== 'video') throw new Error('Aura and blank frames need a video clip of the character (or its cut-out)');
      if (c.duration / fps() > 30) throw new Error('That clip is long; split out the few seconds you need first (cutting out takes about 0.3 s per frame)');
      const r = await this.subjectMatte(c.id, {subject, actor: agent, say: (text) => this.update(agent, {type: 'text', text})});
      return clipAt(r.subjectClip);
    };
    // a clip on the top-most video track that is free there, or on a new track on top
    const onTop = (clip, label) => {
      let id;
      edit(label, (p) => {
        for (const t of p.tracks.filter((x) => x.kind === 'video')) {
          try {
            const r = T.addClip(p, {...clip, track: t.id});
            id = r.clip.id;
            return r.project;
          } catch {}
        }
        const nt = T.addTrack(p, 'video');
        const r = T.addClip(nt.project, {...clip, track: nt.track.id});
        id = r.clip.id;
        return r.project;
      });
      this.update(agent, {type: 'focus', clipId: id});
      return id;
    };
    const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
    // light drawn on a clip is hidden by anything opaque on a track above it: name those clips so the agent can move it
    const coveredBy = (c, at, frames) => {
      // tracks are listed top layer first
      const order = this.project.tracks.map((t) => t.id);
      const above = this.project.clips.filter((x) => x.id !== c.id && ['video', 'image', 'scene'].includes(x.type) && !x.alpha && x.matteOf == null && order.indexOf(x.track) < order.indexOf(c.track) && x.start < at + frames && x.start + x.duration > at);
      return above.length ? {warning: `Clips on higher tracks cover these frames and may hide it: ${above.map((x) => `${x.id} (${x.type}${x.scene ? ` ${x.scene}` : ''})`).join(', ')}. If one of them is opaque, put the treatment on it instead.`} : {};
    };
    return [
      tool('impact_frames', 'A hit on a real moment (a beat drop, a punch-in, a reveal), 2-5 times per 30 s, and each style only once per video. The high-contrast look, tint and speed lines go on the room behind the person: the person keeps their real colours (subject keep, the default). Styles: mono, invert and tint are anime impact frames (2-4 frames of high-contrast picture, radial speed lines, a shake, and a white flash on the first frame unless flash is false). punch is the clean, premium hit: only an eased scale 1.0 → 1+amount → 1.0 over 6-12 frames, no flash, no filter, no lines; use it for luxury, editorial and brand work. Applied to the clip and to its subject cut-out if there is one.', {
        clipId: z.string(), at: z.number().int().min(0).describe('Timeline frame where the hit lands'), frames: z.number().int().min(1).max(20).optional().describe('Default 3 (8 for punch); at most 8 for mono, invert, tint'),
        style: z.enum(T.IMPACT_STYLES).optional().describe('mono (default), invert (alternates negative), tint (mono washed with a colour), punch (clean scale hit only)'), color: hex.optional(),
        lines: z.boolean().optional().describe('Speed lines, default true'), shake: z.number().min(0).max(1).optional(),
        flash: z.boolean().optional().describe('White flash on the first frame (mono/invert/tint), default true'),
        subject: z.enum(['keep', 'hit']).optional().describe('keep (default): the person keeps their real colours and only the room behind them takes the look (their cut-out is made if missing). hit: the whole picture, person included'),
        amount: z.number().min(0.01).max(0.25).optional().describe('punch: how far it scales, default 0.06 (1.0 → 1.06 → 1.0)'),
      }, guard(async ({clipId, at, frames, style = 'mono', color, lines, shake, flash, amount, subject = 'keep'}) => {
        let c = clipAt(clipId);
        const n = frames ?? (style === 'punch' ? 8 : 3);
        if (style !== 'punch' && n > 8) throw new Error('mono, invert and tint last at most 8 frames');
        const entry = style === 'punch'
          ? {type: 'impact', at: inClip(c, at, n), frames: n, style, ...(amount && {amount})}
          : {type: 'impact', at: inClip(c, at, n), frames: n, style, ...(color && {color}), ...(lines === false && {lines: false}), ...(shake !== undefined && {shake}), ...(flash === false && {flash: false}), ...(subject === 'hit' && {subject})};
        frames = n;
        // a look that recolours the picture stays behind the person: their cut-out sits on top with its real colours
        let kept = null;
        if (style !== 'punch' && subject === 'keep' && c.type === 'video' && !c.alpha && !c.ramp) {
          try {
            await cutOut(c, 'person');
            c = clipAt(clipId);
            kept = true;
          } catch (e) {
            kept = `the person could not be separated (${String(e.message).slice(0, 120)}), so the look covers them too`;
          }
        }
        addFx(c, entry);
        // the footage and its cut-out move together
        const twin = c.matteOf ? this.project.clips.find((x) => x.id === c.matteOf) : this.project.clips.find((x) => x.matteOf === c.id);
        if (twin && at >= twin.start && at + frames <= twin.start + twin.duration) addFx(twin, {...entry, at: at - twin.start});
        return {clip: clipId, frames: [at, at + frames], alsoOn: twin?.id ?? null, ...(kept && {subject: kept === true ? 'kept natural' : kept}), ...coveredBy(c, at, frames)};
      })),
      tool('light_streak', 'An anamorphic light streak: a hot horizontal line with a wide soft flare that opens fast and decays, drawn on the clip you give: use the topmost clip visible at that moment (a motion graphic over footage hides light drawn on the footage). For a reveal, a logo hit or a hairline in the design. 6-14 frames is typical; 1-3 per video.', {
        clipId: z.string(), at: z.number().int().min(0).describe('Timeline frame where it starts'), frames: z.number().int().min(4).max(30).optional().describe('Default 10'),
        y: z.number().min(0).describe('Vertical position in frame pixels (e.g. 1600 on a 1920-high frame)'), x: z.number().min(0).optional().describe('Centre in frame pixels, default the middle'),
        color: hex.optional().describe('Default the theme accent'), strength: z.number().min(0).max(1).optional().describe('Default 0.85'),
      }, guard(async ({clipId, at, frames = 10, y, x, color, strength}) => {
        const c = clipAt(clipId);
        addFx(c, {type: 'streak', at: inClip(c, at, frames), frames, y, ...(x !== undefined && {x}), ...(color && {color}), ...(strength !== undefined && {strength})});
        return {clip: clipId, frames: [at, at + frames], ...coveredBy(c, at, frames)};
      })),
      tool('glow_ring', 'A glow ring around a point, such as behind a logo or product: it blooms in on the hit, settles to a soft hold and fades. The centre stays clear, so the logo stays crisp. Put it on the topmost clip visible at that moment, usually the end-card scene. 20-45 frames is typical; once or twice per video.', {
        clipId: z.string(), at: z.number().int().min(0), frames: z.number().int().min(8).max(90).optional().describe('Default 30'),
        x: z.number().min(0).describe('Centre in frame pixels'), y: z.number().min(0).describe('Centre in frame pixels'),
        radius: z.number().min(10).max(2000).describe('Ring radius in pixels: a little larger than the logo\'s half-width'),
        color: hex.optional().describe('Default the theme accent'), strength: z.number().min(0).max(1).optional().describe('Default 0.8'),
      }, guard(async ({clipId, at, frames = 30, x, y, radius, color, strength}) => {
        const c = clipAt(clipId);
        addFx(c, {type: 'glow', at: inClip(c, at, frames), frames, x, y, radius, ...(color && {color}), ...(strength !== undefined && {strength})});
        return {clip: clipId, frames: [at, at + frames], ...coveredBy(c, at, frames)};
      })),
      tool('matte_background', `Replace the room behind the speaker with a clean matte studio surface: the speaker is cut out (made on first use) and stands on it with a soft shadow. Styles: seamless (a paper sweep with soft light from above, the default), flat (one flat colour), spot (a pool of light with dark edges), room (the real room kept, blurred and washed with the colour), grid (a dark canvas of softly glowing lines, boxes of light that drift slowly: give a near-black colour and a line colour; the tech / product look). Pick a matte colour that belongs to the palette and flatters the skin: warm off-whites, clay, sand, sage, slate, ink, deep green or oxblood; never a saturated neon and never a gradient. Use it for a section, not the whole video (a claim, a list, a definition), so the return to the real room reads as a change; type and objects then sit on the clean surface beside the speaker. at / frames (timeline frame and length) limit it to part of the clip; without them it covers the clip. color "none" removes it.`, {
        clipId: z.string().describe('The video clip of the speaker'), color: z.string().describe('#rrggbb, or "none" to remove'), style: z.enum(T.BACKDROP_STYLES).optional(), line: hex.optional().describe('grid only: the colour of the glowing lines (default the theme accent)'),
        shadow: z.number().min(0).max(1).optional().describe('The speaker\'s shadow on the surface, default 0.3; 0 for none'),
        at: z.number().int().min(0).optional().describe('Timeline frame where it starts'), frames: z.number().int().min(6).optional(),
      }, guard(async ({clipId, color, style, line, shadow, at, frames}) => {
        let c = clipAt(clipId);
        if (c.matteOf) c = clipAt(c.matteOf);
        if (color === 'none') {
          if (c.backdrop) edit(`remove matte backdrop on ${c.id}`, (p) => T.updateClip(p, c.id, {backdrop: null}));
          return 'ok';
        }
        if (at != null && (at < c.start || at >= c.start + c.duration)) throw new Error(`at must be inside the clip (${c.start}-${c.start + c.duration})`);
        await cutOut(c, 'person');
        const local = at != null ? at - c.start : undefined;
        edit(`matte backdrop on ${c.id}`, (p) => T.updateClip(p, c.id, {backdrop: {color, ...(style && {style}), ...(line && {line}), ...(shadow !== undefined && {shadow}), ...(local != null && {at: local}), ...(frames != null && {frames: Math.min(frames, c.duration - (local ?? 0))})}}));
        return {clip: c.id, backdrop: clipAt(c.id).backdrop, subject: this.project.clips.find((x) => x.matteOf === c.id)?.id ?? null};
      })),
      tool('main_character_aura', 'Main-character aura: a glowing outline that follows the person, the background dimmed, optional light rays behind them. For the hero\'s strongest moments (a reveal, a power pose, the payoff), 1-3 times per video, 0.5-2 s each. Cuts the subject out of the clip first if it has no cut-out yet (slow on first use).', {
        clipId: z.string().describe('The video clip of the character (or its cut-out)'), at: z.number().int().min(0), frames: z.number().int().min(6).max(90),
        color: hex.optional().describe('Default: theme accent'), strength: z.number().min(0).max(1).optional(), rays: z.boolean().optional(), dim: z.number().min(0).max(1).optional(),
        subject: z.enum(['person', 'object']).optional(),
      }, guard(async ({clipId, at, frames, color, strength, rays, dim, subject = 'person'}) => {
        const m = await cutOut(clipAt(clipId), subject);
        addFx(m, {type: 'aura', at: inClip(m, at, frames), frames, ...(color && {color}), ...(strength !== undefined && {strength}), ...(rays && {rays}), ...(dim !== undefined && {dim})});
        return {cutout: m.id, frames: [at, at + frames]};
      })),
      tool('blank_frames', 'The character as a silhouette: one flat colour in their exact shape. Three uses. (1) A blink: 2-8 frames on a plain background, between an impact and a reveal or on a drop. (2) A silhouette of light: fill #ffffff, glow 0.7-1, room "keep", held 0.4-1.5 s: the person becomes pure glowing light in the real room, then snaps back (a "wait" moment, a reveal). (3) An ink cut-out: fill #000000 on a designed plate (bg a paper or brand colour) held 1-3 s, so a scene with type, arcs or tracking marks can sit around the shape. Once per video each. Cuts the subject out first if needed.', {
        clipId: z.string(), at: z.number().int().min(0), frames: z.number().int().min(1).max(90).optional().describe('Default 4'),
        fill: hex.optional().describe('Silhouette colour, default #ffffff'), bg: hex.optional().describe('Background colour, default #000000'), outline: z.boolean().optional(),
        room: z.enum(['keep', 'replace']).optional().describe('keep: the real room stays behind the silhouette; replace (default): the plain bg colour'), glow: z.number().min(0).max(1).optional().describe('Light blooming off the silhouette'),
        subject: z.enum(['person', 'object']).optional(),
      }, guard(async ({clipId, at, frames = 4, fill, bg, outline, room, glow, subject = 'person'}) => {
        const m = await cutOut(clipAt(clipId), subject);
        addFx(m, {type: 'blank', at: inClip(m, at, frames), frames, ...(fill && {fill}), ...(room === 'keep' ? {bg: 'none'} : bg && {bg}), ...(glow && {glow}), ...(outline && {outline})});
        return {cutout: m.id, frames: [at, at + frames]};
      })),
      tool('slide_between', 'A smooth slide into this clip from the clip right before it on the same track: slide (horizontal, both shots travel together), slide-up (vertical) or panel (the next shot slides in as an inset card, then opens to full frame). For related shots: a list, a sequence, before/after.', {
        clipId: z.string().describe('The incoming clip'), type: z.enum(['slide', 'slide-up', 'panel']).optional(), frames: z.number().int().min(6).max(30).optional().describe('Default 16'),
      }, guard(async ({clipId, type = 'slide', frames = 16}) => {
        const c = clipAt(clipId);
        if (!T.transitionPartner(this.project, {...c, transitionIn: {type, frames}})) throw new Error('No clip ends exactly where this one starts on its track; a slide needs two touching clips');
        edit(`${type} into ${clipId}`, (p) => T.updateClip(p, clipId, {transitionIn: {type, frames}}));
        return {clip: clipId, transition: type, frames};
      })),
      tool('title_text', 'Flat text on the top layer, in front of everything: any font from the font guide, any weight, any colour, placed anywhere. For a hook word, a key word, a label or a stat when the brief wants clean flat type (no 3D, no chrome). 1-4 words per call; call again for a second word in another size or place. For words that sit behind the person use text_behind_subject.', {
        text: z.string().min(1).max(60), at: z.number().int().min(0).describe('Timeline frame where it appears'), duration: z.number().int().min(3),
        font: z.string().describe('Font from the font guide or the user\'s own fonts, e.g. Archivo'), fontWeight: z.number().int().min(100).max(900).optional().describe('Default 800'),
        fontSize: z.number().min(20).max(600).optional().describe('Default about 12% of the frame width'), color: z.string().optional().describe('Default the theme text colour'),
        background: z.string().optional().describe('A solid chip behind the words; omit for none'),
        align: z.enum(['top', 'center', 'bottom']).optional().describe('Default top'),
        x: z.number().optional().describe('Offset in px from the horizontal centre (positive = right)'), y: z.number().optional().describe('Offset in px from the aligned position (positive = down)'),
        fadeIn: z.number().int().min(0).max(60).optional(), fadeOut: z.number().int().min(0).max(60).optional(),
        transition: z.enum(['fade', 'slide', 'zoom', 'wipe']).optional().describe('How the fadeIn/fadeOut frames animate; zoom over 3-5 frames is a pop. Omit both fades for a hard cut in and out'),
      }, guard(async ({text, at, duration, font, fontWeight = 800, fontSize, color, background, align = 'top', x = 0, y = 0, fadeIn, fadeOut, transition}) => {
        this.knownFont(font);
        const id = onTop({type: 'text', text, start: at, duration, font, fontWeight, fontSize: fontSize ?? Math.round(this.project.width * 0.12), color: color ?? this.project.theme?.text ?? '#ffffff', align, x, y, name: `Text · ${text}`,
          ...(background && {background}), ...(fadeIn && {fadeIn}), ...(fadeOut && {fadeOut}), ...(transition && {transition})}, `text "${text}"`);
        return {id, note: 'Check it with watch_timeline. Move or restyle it with update_clip, remove it with delete_clips.'};
      })),
      this.behindTool(agent),
      tool('title_3d', 'Extruded 3D sparkle text on the top layer: chrome, gold, candy, ice or the theme accent, with a glint and twinkling sparkles. For the hook word, a title or the payoff word only (1-3 words), at most 2-3 times per video. For flat type use title_text.', {
        text: z.string().min(1).max(30), at: z.number().int().min(0), duration: z.number().int().min(10),
        face: z.enum(['chrome', 'gold', 'candy', 'ice', 'accent']).optional(), font: z.string().optional().describe('Heavy display font, default Bowlby One'),
        fontSize: z.number().min(60).max(400).optional(), align: z.enum(['top', 'center', 'bottom']).optional(), y: z.number().optional().describe('Offset in px from the aligned position'),
      }, guard(async ({text, at, duration, face = 'chrome', font = 'Bowlby One', fontSize, align = 'top', y = 0}) => {
        const id = onTop({type: 'text', text, start: at, duration, font, fontSize: fontSize ?? Math.round(this.project.width * 0.16), align, y, textFx: `3d-${face}`, name: `3D · ${text}`}, `3D title "${text}"`);
        return {id};
      })),
      tool('clear_fx', 'Remove frame treatments from a clip (all, or one kind).', {clipId: z.string(), type: z.enum(T.FX_TYPES).optional()}, guard(async ({clipId, type}) => {
        const c = clipAt(clipId);
        const fx = (c.fx ?? []).filter((f) => type && f.type !== type);
        edit(`clear fx on ${clipId}`, (p) => T.updateClip(p, clipId, {fx: fx.length ? fx : undefined}));
        return {remaining: fx.length};
      })),
    ];
  }

  // The Visual Director: looks at the whole cut and decides which frames get which treatment.
  // every top-level visual ends with the Slop Killer's check (afterJob skips nested runs)
  async visualDirect(args = {}) {
    const r = await this.iterated({}, () => this.visualDirectRun(args));
    await this.afterJob('visual', args);
    return r;
  }

  async visualDirectRun({task, directions = [], parent}) {
    const agent = this.spawn('visual', 'Visual Director', {parent, purpose: task.slice(0, 4000)});
    this.retryable(agent, () => this.visualDirect({task, directions}), {kind: 'visual', args: {task, directions}});
    const look = ['inspect_media', 'transcribe_media', 'watch_timeline', 'find_moments', 'pick_highlights'];
    const tools = this.withUser(agent, [
      tool('get_timeline', 'Tracks, clips (with their fx), media, theme and locked characters.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), seconds: +(T.projectDuration(this.project) / this.project.fps).toFixed(2), media: this.project.media.map(({src, type, duration}) => ({src, type, seconds: duration}))}))),
      ...this.visionTools(agent).filter((t) => look.includes(t.name)),
      ...this.visualTools(agent),
      // to move, restyle or remove the type it placed
      ...this.timelineTools(agent, {pending: []}).filter((t) => ['update_clip', 'delete_clips', 'animate_clip', 'speed_ramp', 'gaze_camera'].includes(t.name)),
      ...this.characterTools(agent),
    ]);
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools});
    try {
      const r = await this.drive(agent, visualDirector({...this.common(agent, task), model: agent.model, rules: this.rules.visual, task, directions, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}));
      const moments = r.output?.moments ?? [];
      for (const m of moments) this.log({agent: agent.name, agentId: agent.id, role: 'visual', kind: 'note', detail: `${m.seconds}s ${m.treatment}: ${m.why}`});
      return {moments, report: r.output?.summary ?? r.text ?? ''};
    } finally {
      await P.commit(this.dir, `Visual Director: ${task.slice(0, 60)}`);
    }
  }

  // The workshop for planners: build a move the studio lacks as an add-on, once, and use it from then on.
  addonTools(agent, say = () => {}) {
    const guard = (fn) => async (args) => {
      try {
        const r = await fn(args);
        return {content: [{type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r)}]};
      } catch (err) {
        return {content: [{type: 'text', text: `Error: ${err.message}`}], isError: true};
      }
    };
    return [
      tool('list_addons', 'The add-ons the studio has built from the user\'s reference reels (reusable scene blocks: what each shows, when to use it, what it needs on the timeline), and the moves found in the reels that are not built yet.', {query: z.string().max(300).optional()}, guard(async ({query}) => {
        const addons = AD.readAddons();
        return {addons: query ? AD.lookupAddons(addons, {query, k: 8}) : addons.map(AD.compactAddon), notBuiltYet: AD.openGaps(TB.readCards(), addons).slice(0, 8).map((g) => ({reel: g.reel, at: g.at, name: g.name, what: g.what, missing: g.gap}))};
      })),
      tool('create_addon', 'Have the Toolsmith build a move the studio cannot make yet as an add-on: a reusable scene block, written, checked against the render contract and compared with the reference frames, then saved for this and every later video. Use it when the plan needs a move from the reference reels that taste_lookup lists under canBeBuilt, or a move you can describe exactly and no block, add-on or tool covers. Takes a few minutes; at most two per video. Afterwards name the add-on in the scene brief that uses it.', {
        reel: z.string().max(120).optional().describe('The reel the move comes from, as taste_lookup names it'), at: z.number().min(0).optional().describe('Its time in that reel, as listed'),
        name: z.string().min(3).max(60).describe('2-5 words a designer would call the move'),
        what: z.string().max(1200).optional().describe('Exactly what is on screen and how it moves (not needed when reel and at point at a listed move)'),
        seconds: z.number().min(1.5).max(6).optional(),
      }, guard(async ({reel, at, name, what, seconds}) => {
        if ((this.addonsMade = (this.addonsMade ?? 0) + 1) > 2) throw new Error('Two add-ons were already built for this video: plan the rest with what exists');
        const cards = TB.readCards();
        const card = reel ? cards.find((c) => String(c.title).toLowerCase() === reel.toLowerCase()) : null;
        const m = card?.moves?.filter((x) => at == null || Math.abs(x.at - at) < 0.6).sort((a, b) => (a.name === name ? -1 : 0) - (b.name === name ? -1 : 0))[0];
        if (!m && !what) throw new Error('Describe the move in "what", or point at a listed move with reel and at');
        const move = m ? {...m, reel: card.title, strip: m.strip ? TB.stripFile(card.id, m.strip) : null, name: m.name ?? name, ...(what && {build: what})} : {name, what};
        say(`The Toolsmith is building "${move.name}"…`);
        const stop = new AbortController();
        this.runSignal().addEventListener('abort', () => stop.abort(), {once: true});
        const a = await AD.buildAddon({move, seconds, auth: this.auth, model: this.models.builder ?? this.models.worker, abortController: stop, say});
        return {built: AD.compactAddon(a), howClose: a.matches, next: `Name "${a.name}" in the brief of the scene that uses it.`};
      })),
    ];
  }

  // What the Taste Base knows about a kind of video: exemplar reels, moves, add-ons and targets, and the pictures to show.
  taste({query, niche, archetype, k = 5, style, kind}) {
    const cards = TB.readCards();
    if (!cards.length) return null;
    const exemplars = TB.lookup(cards, {query, niche, archetype, k});
    const styleRefs = TB.lookupStyles(cards, {query: `${style ?? ''} ${query}`, k: 4});
    const moves = TB.lookupMoves(cards, {query: `${style ?? ''} ${query}`, kind, k: kind ? 12 : 8});
    const addons = AD.readAddons();
    const summary = {exemplars, moves, addons: AD.lookupAddons(addons, {query: `${style ?? ''} ${query}`, k: 6}), canBeBuilt: AD.openGaps(cards, addons).slice(0, 5).map((g) => ({reel: g.reel, at: g.at, name: g.name, what: g.what})), typeProfile: TB.typeProfile(cards), moveMixPerReel: TB.moveMix(cards), styleRefs, targets: TB.nicheTargets(cards, niche ?? exemplars[0]?.niche), all: TB.nicheTargets(cards)};
    // the best exemplar's hook and payoff screenshots, then the style references, then other exemplars' stills
    const best = exemplars[0]?.frames ?? [];
    const key = [best.find((f) => /^hook/.test(f.label)), best.find((f) => /^payoff/.test(f.label))].filter(Boolean).map((f) => f.file);
    const pics = [...new Set([...key, ...moves.slice(0, 3).map((m) => m.strip), ...styleRefs.map((r) => r.image), ...exemplars.slice(key.length ? 1 : 0, 3).map((e) => e.thumb)])].filter(Boolean).slice(0, 8);
    return {summary, pics};
  }

  tasteTool(agent, say = () => {}) {
    return tool('taste_lookup', `${TB.TASTE_RULES} Returns exemplar reels (story spine, techniques, craft on beats, measured pacing) and the niche's targets, plus the user's style references (screenshots of fonts, text treatments and effects they want, each with a rebuild recipe). The stills and reference images come back as images you can see. Pass a style reference's recipe and image path into the briefs of the scenes that should look like it.`, {
      query: z.string().max(400).describe('The brief or what the footage is about, in words'),
      niche: z.string().max(40).optional(), archetype: z.enum(TB.ARCHETYPES).optional(), k: z.number().int().min(1).max(8).optional(),
      style: z.string().max(200).optional().describe('What look to find style references for, e.g. "chrome headline", "glitch transition", "serif italic captions"'),
      kind: z.enum(TB.MOVE_KINDS).optional().describe('Only moves of this kind (transition, type, subject-effect, object, infographic, camera…)'),
    }, guard(async (args) => {
      say(`Looking up ${args.niche ?? 'top'} reels in the Taste Base…`);
      const found = this.taste(args);
      if (!found) return {exemplars: [], styleRefs: [], note: 'The Taste Base is empty: the user has not added reference reels or images yet. Plan from the brief and the library.'};
      const {summary, pics} = found;
      const images = [];
      for (const f of pics) {
        try {
          images.push({type: 'image', data: fs.readFileSync(await IM.viewable(f)).toString('base64'), mimeType: 'image/jpeg'});
        } catch {}
      }
      return images.length ? {summary: {...summary, images: `in order: ${pics.map((f) => path.basename(f)).join(', ')}`}, images} : summary;
    }));
  }

  // What is said in the footage, for whoever plans from it. Clips that were not transcribed yet get a short while; one
  // that takes longer is left out here and can still be heard with transcribe_media.
  async heard(srcs, ms = 20 * 1000) {
    const speaking = this.speaking(srcs).slice(0, 12);
    await within(Promise.allSettled(speaking.map((m) => transcribe(this.dir, m.src))), ms, this.runSignal()).catch(() => {});
    const out = [];
    for (const m of speaking) {
      const words = cachedWords(this.dir, m.src);
      if (words?.length) out.push({src: m.src, lines: (await transcribe(this.dir, m.src)).phrases});
    }
    return out;
  }

  // The Story Architect as one step: looks at the footage and the user's top reels, writes story.json.
  async storyPlan({brief, directions = [], parent, assets: srcs = []}) {
    const architect = this.spawn('director', 'Story Architect', {parent, purpose: brief.slice(0, 4000), model: this.models.director});
    const look = this.withUser(architect, [
      tool('get_timeline', 'Tracks, clips and media on the timeline now.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), seconds: +(T.projectDuration(this.project) / this.project.fps).toFixed(2)}))),
      ...this.visionTools(architect).filter((t) => ['inspect_media', 'transcribe_media', 'find_moments', 'pick_highlights', 'match_script'].includes(t.name)),
      this.tasteTool(architect, (text) => this.update(architect, {type: 'text', text})),
    ]);
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools: look});
    const existing = SP.readStory(this.dir);
    // everything it would ask for first comes with the brief: what is said in the footage, and the reels to learn from
    this.update(architect, {type: 'text', text: 'Reading the footage and the Taste Base…'});
    const heard = await this.heard();
    const taste = this.taste({query: brief.slice(0, 400), k: 3});
    const media = this.project.media.filter((m) => ['video', 'audio', 'image'].includes(m.type) && !/^media\/(sfx|es-|music-)/.test(m.src)).slice(0, 60);
    const common = this.common(architect, brief);
    // on the clock it has what it needs in its brief: looking up a playbook took a quarter of the preparation
    if (this.iter) delete common.extra.skills;
    const r = await this.drive(architect, SY.storyArchitect({...common, model: architect.model, rules: this.rules.director, brief, directions, media, existing, heard, taste, assets: this.resolveAssets(srcs), timeline: this.project.clips.length ? T.describe(this.project) : null, mcpServers: {studio: server}, mcpTools: look.map((t) => `mcp__studio__${t.name}`)}));
    if (!r.output?.beats) throw new Error('The Story Architect returned no plan');
    const {plan, fixed} = SY.normalizeStory(r.output);
    SY.saveStory(this.dir, plan);
    this.log({agent: 'Story Architect', agentId: architect.id, role: 'director', kind: 'note', detail: `Story: ${plan.premise} (${plan.archetype}, ${plan.beats.length} beats, payoff at ${plan.payoff.at}s)`});
    this.update(architect, {type: 'text', text: SY.storyCard(plan)});
    this.emit('story', plan);
    return {plan, fixed};
  }

  // What is said on the timeline, in seconds of the video: from the transcripts of the clips, so nothing is heard twice.
  async spokenWords() {
    const fps = this.project.fps;
    return (await captionWords(this.dir, this.project)).map((w) => ({word: w.text, start: +(w.start / fps).toFixed(2), end: +(w.end / fps).toFixed(2)}));
  }

  // ahead: a plan the job already started writing from the user's goal; the first call collects it.
  storyTool(agent, say = () => {}, attach = () => {}, srcs = () => [], ahead = null) {
    return tool('plan_story', `${SY.STORY_RULES} Returns the plan as a card plus the full JSON (also saved as story.json in the project).`, {
      brief: z.string().min(10).max(8000).describe('The goal in the user\'s words, the format, the platform and anything known about the footage'),
      change: z.string().max(2000).optional().describe('To revise the existing plan: what changed and why'),
    }, guard(async ({brief, change}) => {
      say('The Story Architect is writing the story plan…');
      const started = change ? null : ahead;
      ahead = null;
      const early = await started?.catch(() => null);
      // it was stopped by the clock: the video is being made by now, and a plan from zero would come too late for it
      if (started && !early && this.iter?.n) throw new Error('The story plan did not finish in time: go on with the brief');
      const {plan, fixed} = early ?? (await this.storyPlan({brief: change ? `${brief}\n\nRevise the plan: ${change}` : brief, parent: agent, assets: srcs()}));
      attach([{title: 'Story plan (story.json)', prompt: SY.storyCard(plan)}]);
      return {card: SY.storyCard(plan), fixed, plan};
    }));
  }

  // The Critic for the agents that sign off: render, measure against the Taste Base and the story plan, score story
  // first, return fix tasks. Each critique starts the job's next iteration, so the loop always ends.
  criticTool(agent, say = () => {}) {
    return tool('critique_render', `${CR.CRITIC_RULES} niche helps it pick the right exemplars (e.g. fitness, tech, food).`, {
      niche: z.string().max(40).optional(), focus: z.string().max(300).optional().describe('What the video is about, in words, to find the exemplars'),
    }, guard(async ({niche, focus}) => {
      const it = this.iter;
      if (it?.passed) throw new Error('The cut already passed: finish with your report');
      if (it?.last) throw new Error('This is the last iteration: carry out the fixes you have and report the last scorecard');
      // what the last one took counts, not only the usual time: on a busy Mac a critique took 150 s, and the next one was
      // started with 109 s left and stopped halfway, with the time for the fixes gone
      if (it && it.ahead() < Math.max(CRITIQUE_MS, it.critiqueMs ?? 0)) throw new Error('No time is left for another critique: carry out the fixes you have, then write your report with the last scorecard');
      it?.next();
      const began = Date.now();
      const round = it ? it.n - 1 : 0;
      const signal = this.runSignal();
      say('Rendering the cut for the Critic…');
      await this.sceneFootage({say}).catch(() => {});
      const [out, words] = await Promise.all([renderProject(this.dir, this.project, {quality: 'small', preview: true, signal}), this.spokenWords().catch(() => undefined)]);
      const file = path.join(this.dir, '.cache', 'critic', path.basename(out));
      fs.mkdirSync(path.dirname(file), {recursive: true});
      fs.renameSync(out, file);
      // its own card and stop switch: on the caller's card its end marked the caller finished, and nothing could stop it
      const critic = this.spawn('reviewer', 'Critic', {parent: agent, purpose: `${it?.label() ?? 'One'} critique`, model: agent.model});
      const {abortController} = this.common(critic, '');
      try {
        await SP.master(file).catch(() => {});
        if (signal.aborted) throw new Error('Stopped');
        const r = await CR.critique(file, {dir: this.dir, project: this.project, story: SP.readStory(this.dir), niche, query: focus ?? this.project.title, earshot: this.earshot, auth: this.auth, model: critic.model, round, words, say: (text) => this.update(critic, {type: 'text', text}), abortController, drive: (st) => this.drive(critic, st)});
        if (it) (it.passed = r.pass), (it.critiqueMs = Date.now() - began);
        this.judgedClean = r.pass && r.scores.slop >= 8;
        this.log({agent: 'Critic', agentId: agent.id, role: 'reviewer', kind: 'note', detail: `Round ${round}: story ${r.scores.story}, overall ${r.scores.overall} → ${r.pass ? 'pass' : 'fix'}`});
        return {pass: r.pass, scores: r.scores, story: r.story, iterationsLeft: it ? it.max - it.n : 0, fixes: CR.fixBrief(r), report: `notes/critic-${r.at}.json`};
      } catch (err) {
        if (critic.status === 'running') this.update(critic, {type: 'error', text: err.message});
        throw err;
      } finally {
        fs.rmSync(file, {force: true});
      }
    }));
  }

  // The tool the Orchestrator and the Director use to ask the Librarian; its direction joins the job's directions.
  librarianTool(agent, say, attach) {
    return tool('ask_librarian', 'The Librarian searches the whole library (the user\'s studied styles and saved briefs, built-in presets, about 230 motion prompts with previews, installed and installable skills, motion graphics from the user\'s other projects, pipeline templates), looks at the best candidates and returns creative direction and inspiration, attached for you and the whole team. With apply it also uses its picks: builds motion graphics from prompts or styles, reuses scenes from other projects, attaches skill recipes.', {
      brief: z.string().describe('What the video is, its mood, format and platform, and what you need from the library (a look, a moment such as the hook or end card, a technique); in per-scene mode, the scenes or beats'),
      per_scene: z.boolean().optional().describe('A pick for each scene or beat (at most 3 different looks) instead of one direction'),
      apply: z.boolean().optional().describe('Also use the picks on the timeline (build or reuse scenes). Default: direction only'),
    }, guard(async ({brief, per_scene = false, apply = false}) => {
      say(apply ? 'Asking the Librarian to find and use material from the library…' : 'Asking the Librarian for direction from the library…');
      const r = await this.askLibrarian({brief, perScene: per_scene, apply, parent: agent});
      attach(r.directions);
      return {direction: r.direction, picks: r.picks.map(({id, title, covers, fit, take, adapt, why}) => ({id, title, covers, fit, take, adapt, why})), used: r.used, summary: r.summary, attached: r.directions.map((d) => d.title)};
    }));
  }

  // ---- Librarian: searches the whole library (styles, briefs, presets, prompts, skills, scenes from other projects,
  // pipelines), turns it into direction for the Director, and in apply mode builds or reuses what it picks ----
  async askLibrarian({brief, perScene = false, apply = false, parent}) {
    const agent = this.spawn('specialist', 'Librarian', {parent, purpose: brief.slice(0, 4000), model: MODELS.librarian});
    const index = LB.libraryIndex({currentDir: this.dir});
    const byId = (id) => index.find((i) => i.id === id) ?? index.find((i) => i.title.toLowerCase() === String(id).trim().toLowerCase()) ?? (() => {
      throw new Error(`No library item "${id}"; use search_library`);
    })();
    const img = (file) => ({type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: file.endsWith('.png') ? 'image/png' : 'image/jpeg'});
    const edit = (label, fn) => this.apply(fn, `${agent.name}: ${label}`, agent);
    const pending = [];
    const used = [];
    const attached = [];
    const freeName = (want) => {
      let n = String(want).replace(/[^A-Za-z0-9]/g, '').replace(/^[^A-Z]+/, '') || 'LibraryScene';
      n = n[0].toUpperCase() + n.slice(1);
      for (let i = 2; this.project.clips.some((c) => c.scene === n) || fs.existsSync(P.sceneFile(this.dir, n)); i++) n = `${n.replace(/\d+$/, '')}${i}`;
      return n;
    };
    const place = {start: z.number().int().min(0).describe('Timeline frame'), duration: z.number().int().min(1).optional(), track: z.string().optional()};
    const applyOnly = () => {
      if (!apply) throw new Error('Direction mode: recommend it in your answer instead of changing the timeline');
    };
    const tools = this.withUser(agent, [
      tool('get_timeline', 'Tracks, clips and scenes on the timeline now.', {}, guard(async () => JSON.parse(T.describe(this.project)))),
      tool('search_library', `Search the whole library in plain words (mood, format, subject, motion, type, a moment like "logo end card"). Ranked, free: search as often as you like. Kinds: ${LB.KINDS.join(', ')}. Counts now: ${JSON.stringify(LB.libraryCounts(index))}.`, {
        query: z.string().min(2),
        kinds: z.array(z.enum(LB.KINDS)).optional().describe('Only these kinds'),
        limit: z.number().int().min(1).max(25).optional(),
      }, guard(async ({query, kinds, limit = 10}) => LB.searchLibrary(index, query, {kinds, limit}))),
      tool('read_item', 'The full text of a library item: a prompt or brief, a style with its breakdown, a skill\'s recipe, a past scene\'s brief and code.', {id: z.string()}, guard(async ({id}) => {
        const i = byId(id);
        const text = i.text();
        return {id: i.id, kind: i.kind, title: i.title, by: i.by, text: text.length > 24000 ? `${text.slice(0, 24000)}\n…(cut)` : text};
      })),
      tool('look_item', 'See a library item: the preview frame of a prompt or style, or the stills of a past scene.', {id: z.string()}, async ({id}) => {
        try {
          const i = byId(id);
          if (!i.images.length) return {content: [{type: 'text', text: `${i.title} has no image; judge it by its text`}]};
          return {content: [{type: 'text', text: `${i.title} (${i.kind}):`}, ...i.images.slice(0, 3).map(img)]};
        } catch (e) {
          return {content: [{type: 'text', text: e.message}], isError: true};
        }
      }),
      tool('build_from_library', 'Apply mode. Build a new motion graphic from a prompt, brief, style or preset, adapted to this video. A Builder gets the item\'s full text plus your adaptation. Returns the clip id; the scene appears when built.', {
        id: z.string(), name: z.string().describe('PascalCase scene name'), adapt: z.string().min(10).describe('This video\'s content (words, subject, brand, media paths) and what to change from the item'), ...place,
      }, guard(async ({id, name, adapt, start, duration = 90, track}) => {
        applyOnly();
        const i = byId(id);
        if (!['prompt', 'brief', 'style', 'preset'].includes(i.kind)) throw new Error(`Build from a prompt, brief, style or preset; ${i.kind} items use ${i.kind === 'scene' ? 'reuse_scene' : 'use_skill'}`);
        const scene = freeName(name);
        const sceneBrief = `${adapt}\n\nBuild it in the craft of the library ${i.kind} "${i.title}" (by ${i.by}). Keep its look and motion; the content above replaces its subject, words and brand.\n\n---\n${i.text().slice(0, 12000)}`;
        const r = edit(`motion graphic ${scene} from "${i.title}"`, (p) => T.addClip(p, {type: 'scene', scene, name: scene, brief: sceneBrief, start, duration, track}));
        pending.push(this.buildScene({name: scene, brief: sceneBrief, clipId: r.clip.id, durationInFrames: duration}, this.project.style, undefined, this.sceneAssets([], adapt)));
        used.push({id: i.id, did: `built ${scene} (${r.clip.id})`});
        return {id: r.clip.id, scene, status: 'building'};
      })),
      tool('reuse_scene', 'Apply mode. Put a motion graphic from another project on this timeline: its code and the media it uses are copied in. Give change to have a Builder adapt it (new words, colours, timing); without it the scene is used as it is.', {
        id: z.string().describe('A scene item id'), name: z.string().optional(), change: z.string().optional(), ...place,
      }, guard(async ({id, name, change, start, duration, track}) => {
        applyOnly();
        const i = byId(id);
        const scene = freeName(name ?? i.scene);
        const {media} = LB.copyScene(i, this.dir, scene);
        P.syncScenes(this.dir);
        const len = duration ?? i.duration ?? 90;
        const r = edit(`reuse ${i.scene} as ${scene}`, (p) => T.addClip(p, {type: 'scene', scene, name: scene, brief: i.brief, start, duration: len, track}));
        if (change) pending.push(this.buildScene({name: scene, brief: i.brief, clipId: r.clip.id, durationInFrames: len}, this.project.style, change, this.sceneAssets([], `${i.brief} ${change}`)));
        used.push({id: i.id, did: `reused as ${scene} (${r.clip.id})${change ? ', adapting' : ''}`});
        return {id: r.clip.id, scene, media, status: change ? 'adapting' : 'placed'};
      })),
      tool('use_skill', 'Attach an installed skill\'s recipe for the team (the Director and Builders get it with your direction).', {id: z.string(), why: z.string()}, guard(async ({id, why}) => {
        const i = byId(id);
        if (i.kind !== 'skill') throw new Error(i.kind === 'motion-skill' ? 'Not installed yet: install_skill first' : `${i.title} is not a skill`);
        attached.push({title: `Skill: ${i.title}`, prompt: `${why}\n\n${i.text().slice(0, 12000)}`});
        used.push({id: i.id, did: 'recipe attached'});
        return {attached: i.title};
      })),
      tool('install_skill', 'Install a prompt-motion skill from its GitHub repo into the studio, so agents can use it. Asks the user first.', {id: z.string(), why: z.string()}, guard(async ({id, why}) => {
        const i = byId(id);
        if (i.kind !== 'motion-skill' || !i.repo) throw new Error(`${i.title} has no repo to install from`);
        const answer = await this.ask(agent, `Install the skill "${i.title}" by ${i.by} from ${i.repo}? ${why}`, ['Install', 'Skip']);
        if (!/^install|^yes/i.test(String(answer).trim())) return {installed: false, note: `The user said: ${answer}`};
        const added = await addSkillRepo(i.repo);
        return {installed: added.map((a) => a.name ?? a), note: 'Installed; use_skill can attach it now under kind skill (search again)'};
      })),
    ]);
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 60 * 60 * 1000, tools});
    try {
      const r = await this.drive(agent, librarian({...this.common(agent, brief), model: agent.model, rules: this.rules.specialist, brief, perScene, apply, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}));
      await Promise.all(pending);
      const picks = (r.output?.picks ?? []).filter((p) => index.some((i) => i.id === p.id));
      for (const p of picks) this.log({agent: agent.name, agentId: agent.id, role: 'specialist', kind: 'note', detail: `Picked "${p.title}" for ${p.covers} (${p.fit}/10): ${p.why}`});
      // direction for the Director: the Librarian's paragraph, each pick's full text with what to take and change, and attached skills
      const directions = [
        ...(r.output?.direction ? [{title: 'Library direction', prompt: r.output.direction}] : []),
        ...picks.filter((p) => !['scene', 'skill', 'motion-skill', 'pipeline'].includes(index.find((i) => i.id === p.id).kind)).map((p) => ({title: `${p.title} (${p.covers})`, prompt: `Take: ${p.take}${p.adapt ? `\nAdapt for this video: ${p.adapt}` : ''}\n\n${index.find((i) => i.id === p.id).text().slice(0, 12000)}`})),
        ...picks.filter((p) => index.find((i) => i.id === p.id).kind === 'scene').map((p) => ({title: `Reference scene: ${p.title}`, prompt: `Take: ${p.take}${p.adapt ? `\nAdapt: ${p.adapt}` : ''}\n\n${index.find((i) => i.id === p.id).brief}`})),
        ...attached,
      ];
      return {picks, direction: r.output?.direction ?? '', directions, used, summary: r.output?.summary ?? r.text ?? ''};
    } finally {
      if (used.length) await P.commit(this.dir, `Librarian: ${brief.slice(0, 60)}`);
    }
  }

  // ---- AI Slop Killer: the free lint, then (when needed) an agent that looks and fixes at once ----
  slopLint() {
    return lintProject(this.dir, this.project);
  }

  // After a top-level job: always lint; run the agent when the lint finds slop, or after big jobs to check by eye.
  async afterJob(kind, {parent} = {}) {
    if (parent || !this.slopAuto || this.slopRunning || this.closed || this.abort.signal.aborted) return;
    if (!this.project.clips.length) return;
    const findings = this.slopLint();
    // the Critic has just looked at every part of this cut and found it clean: no need to look again
    if (!findings.length && (!DEEP_CHECK.has(kind) || this.judgedClean)) return void this.log({agent: 'Slop Killer', role: 'slop', kind: 'note', detail: `Clean after ${kind} (${this.judgedClean ? 'Critic and lint' : 'lint'})`});
    try {
      await this.slopKill({reason: `${kind} finished`, findings, ms: FINAL_CHECK_MS});
    } catch {
      // shown on its card; a failed check never fails the job it followed
    }
  }

  // one iteration: it looks, fixes and ends. After a job it gets the last minute of that job's ten.
  async slopKill({ms = ITERATION_MS[0], ...args} = {}) {
    return this.iterated({max: 1, ms}, () => this.slopKillRun(args));
  }

  async slopKillRun({reason = 'a manual check', findings, parent} = {}) {
    if (this.slopRunning) return {findings: [], summary: 'A slop check is already running'};
    this.slopRunning = true;
    const agent = this.spawn('slop', 'Slop Killer', {parent, purpose: reason});
    this.retryable(agent, () => this.slopKill({reason}), {kind: 'slop', args: {reason}});
    const found = findings ?? this.slopLint();
    if (found.length) this.update(agent, {type: 'text', text: `Lint found ${found.length}: ${[...new Set(found.map((f) => f.rule))].join(', ')}`});
    const pending = [];
    const pick = (list, names) => list.filter((t) => names.includes(t.name));
    const tools = this.withUser(agent, [
      ...pick(this.timelineTools(agent, {pending}), ['get_timeline', 'update_clip', 'delete_clips']),
      ...pick(this.motionTools(agent, {pending}), ['get_scene_text', 'edit_scene_text', 'revise_motion_graphic']),
      ...pick(this.finishTools(agent), ['set_look', 'clean_footage']),
      ...pick(this.visualTools(agent), ['clear_fx']),
      ...pick(this.visionTools(agent), ['watch_timeline']),
    ]);
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools});
    try {
      const r = await this.drive(agent, slopKiller({...this.common(agent, reason), model: agent.model, rules: this.rules.slop, reason, findings: found, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}), (e) => {
        // scene files it edits directly reach the preview at once
        if (/^(Edit|Write)$/.test(e.tool) && /scenes\//.test(e.file)) (P.syncScenes(this.dir), this.emit('scenes'));
      });
      const out = r.output ?? {findings: [], summary: r.text ?? ''};
      for (const f of out.findings) this.log({agent: agent.name, agentId: agent.id, role: 'slop', kind: 'note', detail: `${f.action}: ${f.where} — ${f.slop}${f.how ? ` (${f.how})` : ''}`});
      return out;
    } finally {
      await Promise.allSettled(pending);
      P.syncScenes(this.dir);
      this.emit('scenes');
      await P.commit(this.dir, `Slop Killer: ${reason.slice(0, 60)}`);
      this.slopRunning = false;
    }
  }

  // The Director in charge of the reel: it makes the creative calls and runs the Editor, the Builders and the music team.
  // every top-level direct ends with the Slop Killer's check (afterJob skips nested runs)
  async directReel(args = {}) {
    const r = await this.iterated({}, () => this.directReelRun(args));
    await this.afterJob('direct', args);
    return r;
  }

  async directReelRun({brief, tasks = [], directions = [], assets: srcs = [], parent}) {
    const agent = this.spawn('director', 'Director', {parent, purpose: brief.slice(0, 4000)});
    this.retryable(agent, () => this.directReel({brief, tasks, directions, assets: srcs}), {kind: 'direct', args: {brief, tasks, directions, assets: srcs}});
    const assets = this.resolveAssets(srcs);
    const say = (text) => this.update(agent, {type: 'text', text});
    const made = new Set(srcs);
    const allSrcs = () => [...made];
    const shot = z.object({name: z.string(), durationInFrames: z.number().int().min(15), start: z.number().int().min(0).optional().describe('Timeline frame where this scene comes in (its beat in the story plan). Default: right after the one before'), brief: z.string()});
    const keep = (t) => (t.name === 'generate_voiceover' ? {...t, handler: async (a) => {
      const r = await t.handler(a);
      const src = r.content?.[0]?.text && !r.isError && JSON.parse(r.content[0].text).src;
      if (src) made.add(src);
      return r;
    }} : t);
    const tools = [
      tool('get_timeline', 'Tracks, clips, scenes and media on the timeline now.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), media: this.project.media.map(({src, type, duration, width, height, hasAudio}) => ({src, type, seconds: duration, width, height, hasAudio}))}))),
      ...this.visionTools(agent).filter((t) => t.name !== 'export_still'),
      ...this.finishTools(agent).filter((t) => t.name !== 'compose_music'),
      ...this.audioTools(agent).map(keep),
      // the soundtrack is the Director's call: it places, removes and mixes audio itself instead of sending it to a builder
      ...this.musicTools(agent).filter((t) => ['place_music', 'fit_music', 'shortlist_music'].includes(t.name)),
      ...this.timelineTools(agent, {pending: []}).filter((t) => ['add_clip', 'update_clip', 'delete_clips'].includes(t.name)),
      tool('build_plan', 'Builders make every shot you write at the same time, and each looks at its own frames before it finishes. Give each shot its start frame from the story plan: over footage the scenes sit on their own Graphics layer above the cut, so it can run next to edit_timeline and soundtrack.', {
        title: z.string(), style: z.string().describe('The unified style: palette (hex), fonts, motion language, finish'), shots: z.array(shot).min(1), at: z.number().int().min(0).optional().describe('Timeline frame for shots without a start (default: the end)'),
      }, guard(async ({title, style, shots, at}) => {
        // builders write motion graphics; a shot that is only a mix job (music, effects, ducking) can't be built
        const AUDIO = /\b(duck(ing|s)?|loudness|lufs|sfx|sound effects?|music (track|clip)s?|audio clips?|mix(ing)?|dB)\b/gi;
        const VISUAL = /\b(text|title|logo|graphic|animat\w*|background|colou?r|font|typography|layout|shape|card)\b/i;
        const mixOnly = shots.filter((s) => {
          const n = (`${s.name} ${s.brief}`.match(AUDIO) ?? []).length;
          return n >= 4 || (n >= 2 && !VISUAL.test(s.brief));
        });
        if (mixOnly.length) throw new Error(`${mixOnly.map((s) => s.name).join(', ')} ${mixOnly.length > 1 ? 'are' : 'is'} audio work, not a motion graphic. Do it yourself: delete_clips for old audio, place_music for the track, add_sfx (search or src) for effects, duck_music for the mix, inspect_media to check loudness.`);
        say(`Briefing Builders on ${shots.length} scenes…`);
        const left = [];
        await this.build({plan: {title, style, shots, assets: allSrcs()}, at, parent: agent, left});
        const note = await this.checkpoint(agent, 'graphics', 'The motion graphics', 'the next step');
        return {built: shots.length - left.length, ...(left.length && {notBuilt: left, next: 'These scenes are on the timeline without a finished graphic. Call build_plan again with only these names, or delete their clips.'}), ...this.reviewed(note), timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('edit_timeline', 'The Editor cuts and assembles the timeline to your brief (moments, trims, order, text, transitions, effects, voice-over placement, fillers, beat sync, reframing) and watches its own cut.', {instruction: z.string()}, guard(async ({instruction}) => {
        say('Handing the cut to the Editor…');
        const r = await this.edit({instruction, directions, assets: allSrcs(), parent: agent});
        const note = await this.checkpoint(agent, 'cut', 'The cut', 'graphics and effects');
        return {report: r?.text ?? '', ...this.reviewed(note), timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('visual_direction', 'The Visual Director: watches the whole cut and decides which frames get which treatment (impact frames on hits, main-character aura, blank character frames, smooth slides, 3D sparkle titles), applies them within a budget and checks the result. Call it once, after the cut and the music are locked and before captions.', {
        brief: z.string().describe('The look you want, the hero, the moments that matter (seconds), how hard to push it'),
      }, guard(async ({brief: task}) => {
        say('Handing the frames to the Visual Director…');
        const r = await this.visualDirect({task, directions, parent: agent});
        const note = await this.checkpoint(agent, 'effects', 'The effects pass', 'the finish');
        return {moments: r.moments, report: r.report, ...this.reviewed(note), timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('soundtrack', 'The Soundtrack Finder gets a free, openly licensed track that matches your words, lays it under the video ducked under the voice and lines its drop up with the payoff of the story plan. Name the mood, genre, tempo and instruments, vocals or not, and the seconds where the music must hit. It can run next to build_plan and edit_timeline.', {
        brief: z.string(), commercial: z.boolean().optional().describe('false only when the user says the video is non-commercial (allows NC licenses)'),
      }, guard(async ({brief: task, commercial = true}) => {
        say('Briefing the music team…');
        const r = await this.soundtrack({task, directions, parent: agent, commercial});
        const note = await this.checkpoint(agent, 'music', 'The music', 'the next step');
        return {brief: r.brief, finder: r.report, ...this.reviewed(note), timeline: JSON.parse(T.describe(this.project))};
      })),
    ];
    tools.push(this.librarianTool(agent, say, (d) => (directions = [...directions, ...d])));
    tools.push(this.tasteTool(agent, say));
    tools.push(...this.addonTools(agent, say));
    tools.push(this.storyTool(agent, say, (d) => (directions = [...directions, ...d]), allSrcs));
    tools.push(this.criticTool(agent, say));
    tools.push(...this.savers(agent));
    tools.splice(0, tools.length, ...this.withUser(agent, tools));
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools});
    try {
      const r = await this.drive(agent, directorLead({...this.common(agent, brief, {generate: true}), model: agent.model, rules: this.rules.director, brief, tasks, directions, assets, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}));
      return r?.text ?? '';
    } finally {
      P.syncScenes(this.dir);
      await P.commit(this.dir, `Director: ${brief.slice(0, 60)}`);
    }
  }

  // Orchestrate: one master agent drives the whole team toward a goal, with no approval steps.
  // It can look at media and its own cut, and create any specialist it needs on the fly.
  // every top-level orchestrate ends with the Slop Killer's check (afterJob skips nested runs)
  async orchestrate(args = {}) {
    const r = await this.iterated({prep: true}, () => this.orchestrateRun(args));
    await this.afterJob('orchestrate', args);
    return r;
  }

  async orchestrateRun({goal, directions = [], assets: srcs = []}) {
    const agent = this.spawn('orchestrator', 'Orchestrator', {purpose: goal.slice(0, 4000)});
    this.retryable(agent, () => this.orchestrate({goal, directions, assets: srcs}), {kind: 'orchestrate', args: {goal, directions, assets: srcs}});
    const assets = this.resolveAssets(srcs);
    const say = (text) => this.update(agent, {type: 'text', text});
    // media made along the way (cutouts, voice-overs) travels with the team's briefs
    const made = new Set(srcs);
    const allSrcs = () => [...made];
    const caps = ['research', 'vision'];
    let board = [];
    // the story is written from the user's own words while the Orchestrator reads them, instead of after it
    const ahead = SP.readStory(this.dir) ? null : this.storyPlan({brief: goal, directions, parent: agent, assets: srcs});
    let story = null, waiting = null; // waiting: takes the plan when the Director had to start without it
    ahead?.then(({plan}) => ((story = plan), waiting?.(plan)), () => {});
    // and the footage is measured now, so the Editor's first look at it is instant
    (async () => {
      for (const m of this.project.media.filter((x) => x.type === 'video').slice(0, 8)) if (!this.runSignal().aborted) await measureMedia(this.dir, m).catch(() => {});
    })();
    const tools = [
      tool('get_timeline', 'Tracks, clips, scenes and media on the timeline now.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), media: this.project.media.map(({src, type, duration, width, height, hasAudio}) => ({src, type, seconds: duration, width, height, hasAudio}))}))),
      tool('set_canvas', 'Change the project frame size, e.g. 1080x1920 for a vertical 9:16 reel, 1920x1080 for 16:9, 1080x1080 for square.', {width: z.number().int().min(144).max(4096), height: z.number().int().min(144).max(4096)}, guard(async ({width, height}) => {
        this.apply((p) => T.setCanvas(p, {width, height}), `${agent.name}: canvas ${width}x${height}`, agent);
        return {width: this.project.width, height: this.project.height};
      })),
      // read only: the Orchestrator understands the material and checks results, it does not edit
      ...this.visionTools(agent).filter((t) => ['inspect_media', 'transcribe_media', 'match_script', 'watch_timeline', 'find_moments', 'pick_highlights', 'extract_frames'].includes(t.name)).map((t) => (t.name === 'extract_frames' ? {...t, handler: async (a) => {
        const r = await t.handler(a);
        if (!r.isError) for (const f of JSON.parse(r.content[0].text).stills ?? []) made.add(f.src);
        return r;
      }} : t)),
      ...this.characterTools(agent),
      ...this.productTools(agent).map((t) => ({...t, handler: async (a) => {
        const r = await t.handler(a);
        const j = !r.isError && JSON.parse(r.content[0].text);
        if (j?.cutout) made.add(j.cutout);
        for (const c of j?.cutouts ?? []) if (c.cutout) made.add(c.cutout);
        return r;
      }})),
      tool('study_reference', 'Scout breaks a video link down frame by frame (soundtrack, beat drops, scene-by-scene transitions and effects, a recipe) and returns it as a style direction for the team.', {url: z.string().url(), focus: z.string().optional()}, guard(async ({url, focus}) => {
        say(`Asking Scout to break down the ${P.platformOf(url)} reference…`);
        const ref = await this.inspire({url, note: focus});
        directions = [...directions, {title: ref.title, prompt: ref.prompt}];
        return {title: ref.title, direction: ref.prompt};
      })),
      this.librarianTool(agent, say, (d) => (directions = [...directions, ...d])),
      this.tasteTool(agent, say),
      ...this.addonTools(agent, say),
      this.storyTool(agent, say, (d) => (directions = [...directions, ...d]), allSrcs, ahead),
      this.criticTool(agent, say),
      tool('set_tasks', 'Publish or update the task board: every task with its owner and status. Call it after dividing the goal and again as tasks finish.', {
        tasks: z.array(z.object({title: z.string(), owner: z.enum(['director', 'editor', 'builders', 'music', 'visual', 'specialist', 'orchestrator']), detail: z.string().optional(), status: z.enum(['todo', 'doing', 'done', 'blocked']).optional()})).min(1).max(20),
      }, guard(async ({tasks}) => {
        board = tasks.map((t) => ({...t, status: t.status ?? 'todo'}));
        const mark = {todo: '[ ]', doing: '[~]', done: '[x]', blocked: '[!]'};
        const md = `# Task board\n\n${goal.slice(0, 300)}\n\n${board.map((t) => `- ${mark[t.status]} **${t.owner}**: ${t.title}${t.detail ? `. ${t.detail}` : ''}`).join('\n')}\n`;
        fs.mkdirSync(path.join(this.dir, 'notes'), {recursive: true});
        fs.writeFileSync(path.join(this.dir, 'notes', 'tasks.md'), md);
        say(`Tasks:\n${board.map((t) => `${mark[t.status]} ${t.owner}: ${t.title}`).join('\n')}`);
        return {saved: 'notes/tasks.md', tasks: board.length};
      })),
      tool('hand_to_director', 'Give the reel to the Director, who is in charge of it: it makes the creative calls and runs the Editor, the Builders and the music team (Music Researcher, Soundtrack Finder), then reports back. Include the full brief, the tasks it owns and everything you gathered.', {
        brief: z.string().describe('The goal in the user\'s words, format, length, platform, research findings, reference breakdown, asset paths'),
        tasks: z.array(z.object({title: z.string(), owner: z.string(), detail: z.string().optional()})).optional().describe('Default: every open task on the board'),
      }, guard(async ({brief, tasks}) => {
        // the preparation waits for the plan; once it is over the Director starts, and gets the plan when it is there
        if (ahead && !story && this.iter?.n === 0) {
          const {signal} = this.iter;
          await Promise.race([ahead.catch(() => {}), new Promise((res) => (signal.aborted ? res() : signal.addEventListener('abort', res, {once: true})))]);
        }
        const plan = story;
        if (!plan) waiting = (late) => {
          const lead = [...this.agents.values()].find((a) => a.name === 'Director' && a.parent === agent.id && a.status === 'running');
          if (lead) (lead.news ??= []).push(`The Story Architect has finished the story plan. Keep what is already made, and use the plan for the order, the payoff and your next fixes:\n${SY.storyCard(late)}`);
        };
        if (plan && !directions.some((d) => d.title.startsWith('Story plan'))) directions = [...directions, {title: 'Story plan (story.json)', prompt: SY.storyCard(plan)}];
        if (this.iter?.n === 0) this.iter.next(); // preparation is over
        say('Handing the reel to the Director…');
        const open = tasks ?? board.filter((t) => t.status !== 'done');
        const report = await this.directReel({brief, tasks: open, directions, assets: allSrcs(), parent: agent});
        return {report: report || '(no report)', timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('spawn_agent', `Create a research specialist for prep work and get its report (it can research and look, not edit). Capabilities: ${caps.map((c) => `${c} (${CAPABILITIES[c]})`).join('; ')}.`, {
        name: z.string().regex(/^[A-Za-z][A-Za-z0-9 &'-]{1,31}$/).describe('Short role name shown to the user, e.g. "Hook Researcher"'),
        expertise: z.string().describe('Who it is and how it judges: background, standards, what great looks like'),
        task: z.string().describe('The concrete job and exactly what to return'),
        capabilities: z.array(z.enum(caps)).describe('Only what the job needs'),
      }, guard(async ({name, expertise, task, capabilities}) => {
        say(`Creating ${name}…`);
        const text = await this.specialist({name, brief: expertise, task, capabilities, directions, assets: allSrcs(), parent: agent});
        return {agent: name, report: text || '(no report)'};
      })),
    ];
    tools.push(...this.savers(agent));
    tools.splice(0, tools.length, ...this.withUser(agent, tools));
    // a build runs several agents and any of them may wait on the user; let it finish
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 24 * 60 * 60 * 1000, tools});
    try {
      await this.drive(agent, orchestrator({...this.common(agent, goal, {generate: true}), model: agent.model, rules: this.rules.orchestrator, goal, directions, assets, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}));
    } finally {
      P.syncScenes(this.dir);
      await P.commit(this.dir, `Orchestrate: ${goal.slice(0, 60)}`);
    }
  }

  async export(onProgress, opts = {}) {
    // the stop switch exists from the first moment, so Cancel works even while the version is being saved
    this.exportAbort = new AbortController();
    const mine = this.exportAbort;
    P.syncScenes(this.dir);
    await this.sceneFootage().catch(() => {});
    await P.commit(this.dir, 'Export');
    if (mine.signal.aborted) throw new Error('Export stopped');
    this.log({agent: 'You', role: 'user', kind: 'export', detail: `Export ${opts.format ?? 'mp4'}`});
    // its own stop switch, so cancelling an export leaves running agents alone (and Stop all still ends it)
    // every export leaves without metadata: no encoder, tool or creation tags, no encoder notes in the streams
    return renderProject(this.dir, this.project, {onProgress, signal: AbortSignal.any([this.abort.signal, this.exportAbort.signal]), ...opts})
      .then(async (out) => {
        if (mine.signal.aborted) throw new Error('Export stopped');
        onProgress({progress: 1, stage: 'muxing', cleaning: true});
        // the Sound Pass's last step: social loudness (-14 LUFS, -1 dBTP), video copied untouched
        if (opts.master !== false) {
          onProgress({progress: 1, stage: 'mastering', cleaning: true});
          try {
            const m = await SP.master(out);
            this.log({agent: 'Sound Pass', role: 'soundtrack', kind: 'note', detail: m.skipped ? `master skipped: ${m.skipped}` : `mastered ${m.before} → ${m.after} LUFS, true peak ${m.truePeak} dBTP`});
          } catch (err) {
            this.log({agent: 'Sound Pass', role: 'soundtrack', kind: 'error', detail: err.message});
          }
        }
        await cleanMetadata(out);
        return out;
      })
      .finally(() => (this.exportAbort = null));
  }

  stopExport() {
    this.exportAbort?.abort();
  }

  async restore(sha) {
    await P.restore(this.dir, sha);
    this.log({agent: 'You', role: 'user', kind: 'restore', detail: `Restore version ${sha}`});
    this.undoStack.push({project: this.project, label: `Restore ${sha}`});
    this.project = {media: [], ...P.readProject(this.dir)};
    this.emit('project', this.snapshot());
    this.emit('scenes');
  }
}
