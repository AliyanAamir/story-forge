// One open project: the source of truth for the timeline, undo/redo, and the agent team.
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {createSdkMcpServer, tool} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';
import * as T from './timeline.mjs';
import * as P from './project.mjs';
import {director, worker, reviewer, editor, orchestrator, specialist, musicResearcher, soundtrackFinder, directorLead, visualDirector, slopKiller, MODELS} from './agent.mjs';
import {lintProject} from './slop.mjs';
import * as M from './music.mjs';
import {inspectMedia, watchTimeline} from './analyze.mjs';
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
import {readSaved} from './library.mjs';
import {logAction} from './activity.mjs';
import {studyReference} from './inspire.mjs';
import {skillOptions, builtinDir, pluginDir} from './skills.mjs';
import {HIGGSFIELD_RULES} from './higgsfield.mjs';
import {editCaptionWords} from './captionedit.mjs';
import * as ST from './scenetext.mjs';
import {cleanMetadata} from './clean.mjs';
import {matteClip} from './matte.mjs';
import {renderClipFrames, renderProject, exportStill, renderStills} from './render.mjs';

// role -> model id; Builders use the agent module's 'worker' default
export const ROLE_MODELS = {orchestrator: MODELS.orchestrator, director: MODELS.director, reviewer: MODELS.reviewer, builder: MODELS.worker, editor: MODELS.editor, scout: MODELS.reviewer, specialist: MODELS.specialist, music: MODELS.music, soundtrack: MODELS.soundtrack, visual: MODELS.visual, slop: MODELS.slop};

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
    this.concurrency = 3;
    this.models = {...ROLE_MODELS};
    this.disabledSkills = []; // skill ids switched off in Settings
    this.rules = {}; // role -> the user's extra rules for that built-in agent
    this.abort = new AbortController();
    this.projectName = path.basename(dir);
    this.visualProvider = 'local';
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
    this.log({agent: actor?.name ?? 'You', agentId: actor?.id, role: actor?.role ?? 'user', kind: 'edit', detail: label});
    return result;
  }

  log(entry) {
    logAction({project: this.projectName, ...entry});
  }

  set(next) {
    this.project = next;
    P.writeProject(this.dir, next);
    this.emit('project', this.snapshot());
  }

  undo() {
    const step = this.undoStack.pop();
    if (!step) return;
    this.redoStack.push({project: this.project, label: step.label});
    this.set(step.project);
    this.log({agent: 'You', role: 'user', kind: 'edit', detail: `Undo: ${step.label}`});
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return;
    this.undoStack.push({project: this.project, label: step.label});
    this.set(step.project);
    this.log({agent: 'You', role: 'user', kind: 'edit', detail: `Redo: ${step.label}`});
  }

  // ---- the words inside motion-graphic scenes, editable without rebuilding the scene ----
  sceneFile(clipId) {
    const c = this.project.clips.find((x) => x.id === clipId);
    if (!c || c.type !== 'scene') throw new Error('Not a motion-graphic clip');
    const file = path.join(this.dir, 'scenes', `${c.scene}.tsx`);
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
        const list = [...this.agents.values()].slice(-120).map(({inbox, question, queued, ...a}) => ({...a, log: a.log.slice(-3000), savedAt: Date.now()}));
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

  spawn(role, name, {parent, purpose} = {}) {
    if (this.closed) throw new Error('Storyforge is quitting');
    // a Run again / Continue picks the same card back up instead of adding a new one; its earlier runs stay in its log
    const re = this.reuseCard;
    const old = re && re.role === role && this.agents.get(re.id);
    if (old && old.status !== 'running') {
      this.reuseCard = null;
      delete old.queued;
      delete old.question;
      delete old.inbox;
      old.status = 'running';
      old.startedAt = Date.now();
      old.model = this.models[role] ?? old.model;
      old.log.push({type: 'restart', text: re.mode === 'continue' ? 'Continued where it stopped' : 'Run again from the start', at: Date.now()});
      // newest-active order: move it to the end of the map so it lists first
      this.agents.delete(old.id);
      this.agents.set(old.id, old);
      this.saveAgents();
      this.log({agent: old.name, agentId: old.id, role, kind: 'start', model: old.model, detail: re.mode === 'continue' ? 'Continued' : 'Run again'});
      this.emit('agent', {...old, log: old.log.slice(-60)});
      return old;
    }
    const id = `${role}-${Date.now().toString(36)}-${this.agents.size}`;
    // fixed colours match the roster and @tags (ui/api.ts agentColor); builders vary so parallel cursors stay apart
    const custom = role === 'editor' && name !== 'Editor';
    const color = custom || role === 'specialist' ? CUSTOM_COLORS[nameHash(name) % CUSTOM_COLORS.length] : role === 'builder' ? COLORS[this.colorIndex++ % COLORS.length] : ROLE_COLORS[role];
    const agent = {id, role, name, model: this.models[role], color, status: 'running', log: [], focus: null, startedAt: Date.now(), ...(parent && {parent: parent.id, parentName: parent.name}), ...(purpose && {purpose})};
    this.agents.set(id, agent);
    this.saveAgents();
    this.log({agent: name, agentId: id, role, kind: 'start', model: agent.model, detail: purpose ?? (parent ? `Started by ${parent.name}` : `${role} started`), ...(parent && {parent: parent.name})});
    this.emit('agent', {...agent});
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

  // ---- talking with agents ----

  // An agent asks the user and waits; the answer comes back as its tool result. Stop ends the wait.
  ask(agent, question, options = []) {
    const id = `q${Date.now().toString(36)}${this.questions.size}`;
    const signal = this.abort.signal;
    return new Promise((resolve) => {
      const done = (answer) => {
        if (!this.questions.delete(id)) return;
        signal.removeEventListener('abort', stop);
        agent.question = null;
        if (agent.status === 'running') this.update(agent, {type: 'answer', text: answer});
        resolve(answer);
      };
      const stop = () => done('(The user stopped the run before answering.)');
      signal.addEventListener('abort', stop, {once: true});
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
    return [...tools, ask].map((t) => ({...t, handler: async (args, extra) => {
      const r = await t.handler(args, extra);
      const notes = agent.inbox?.splice(0) ?? [];
      return notes.length ? {...r, content: [...(r.content ?? []), {type: 'text', text: `Message from the user while you work (follow it):\n${notes.join('\n')}`}]} : r;
    }}));
  }

  async drive(agent, stream, onTool) {
    let result;
    let said = '';
    try {
      for await (const e of stream) {
        if (e.type === 'tool') onTool?.(e);
        this.update(agent, e);
        if (e.type === 'text') said = e.text;
        if (e.type === 'done') result = {...e, text: said};
        if (e.type === 'error') throw new Error(e.text);
      }
      if (!result) throw new Error('Agent ended without a result');
      return result;
    } catch (err) {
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
    // a locked character reaches every agent, so no shot drifts from the look
    const lock = this.characterNote();
    if (lock) extra.systemAddendum = [extra.systemAddendum, lock].filter(Boolean).join('\n\n');
    return {cwd: this.dir, auth: this.auth, abortController, extra};
  }

  // the locked characters' images, handed to builders like user assets so they can staticFile() them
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
- Motion graphics: use the cut-out (or the reference) via staticFile, never a redrawn version.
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

  // Director (Fable) turns a brief + blended directions into a shot list for the user to approve.
  // Only media that is really in this project's bin can be handed to agents.
  resolveAssets(srcs = []) {
    return srcs.map((src) => this.project.media.find((m) => m.src === src)).filter(Boolean).map(({src, type, width, height, duration}) => ({src, type, width, height, duration}));
  }

  async plan({brief, directions = [], assets = []}) {
    const agent = this.spawn('director', 'Director');
    // a retried plan reaches the UI as an event, since the original request already returned
    this.retryable(agent, () => this.plan({brief, directions, assets}).then((plan) => (this.emit('plan', plan), plan)), {kind: 'plan', args: {brief, directions, assets}});
    const r = await this.drive(agent, director({...this.common(agent, brief), model: agent.model, rules: this.rules[agent.role], brief, directions, assets: this.resolveAssets(assets), project: JSON.parse(T.describe(this.project))}));
    // the plan carries its assets so the Builders get them when it is approved
    return {...r.output, assets};
  }

  // Builders (Opus) make the approved shots in parallel, the Reviewer (Fable) audits them, builders fix once.
  // every top-level build ends with the Slop Killer's check (afterJob skips nested runs)
  async build(args = {}) {
    const r = await this.buildRun(args);
    await this.afterJob('build', args);
    return r;
  }

  async buildRun({plan, at}) {
    // (parent, when a Director started it, is read by build() for the slop check)
    let start = at ?? T.projectDuration(this.project);
    const shots = plan.shots.map((s) => ({...s, name: s.name.replace(/[^A-Za-z0-9]/g, '') || 'Scene'}));
    this.apply((p) => {
      let n = {...p, style: plan.style || p.style};
      for (const s of shots) {
        const existing = n.clips.find((c) => c.type === 'scene' && c.scene === s.name);
        if (existing) {
          n = T.updateClip(n, existing.id, {brief: s.brief});
          s.clipId = existing.id;
        } else {
          const r = T.addClip(n, {type: 'scene', scene: s.name, name: s.name, brief: s.brief, start, duration: s.durationInFrames});
          n = r.project;
          s.clipId = r.clip.id;
          start += s.durationInFrames;
        }
      }
      return n;
    }, `Plan: ${plan.title}`);

    const assets = this.resolveAssets(plan.assets);
    await pool(shots, this.concurrency, (s) => this.buildScene(s, plan.style, undefined, assets));
    await this.review(shots, plan.style);
    P.syncScenes(this.dir);
    return P.commit(this.dir, `Generate: ${plan.title}`);
  }

  async buildScene(shot, style, notes, assets = []) {
    const agent = this.spawn('builder', `Builder · ${shot.name}`);
    this.retryable(agent, () => this.buildScene(shot, style, notes, assets).then(() => P.commit(this.dir, `Retry: ${shot.name}`)), {kind: 'scene', args: {shot, style, notes, assets}});
    this.update(agent, {type: 'focus', clipId: shot.clipId});
    const clip = this.project.clips.find((c) => c.id === shot.clipId);
    const {fps, width, height} = this.project;
    const look = this.sceneEyes(agent, shot);
    try {
      const run = (extraNotes) => this.drive(agent, worker({...this.common(agent, `${shot.brief}\n${notes ?? ''}`), model: agent.model, rules: this.rules[agent.role], style, shot: {...shot, durationInFrames: clip?.duration ?? shot.durationInFrames}, fps, width, height, notes: [notes, extraNotes].filter(Boolean).join('\n\n'), assets: [...assets, ...this.characterAssets(assets)], mcpServers: {scene: look.server}, mcpTools: look.names}));
      await run();
      // a missing package breaks the preview and export: send it straight back once
      const bad = P.badImports(this.dir, shot.name);
      if (bad.length) {
        this.update(agent, {type: 'text', text: `Fixing imports that are not available: ${bad.join(', ')}`});
        await run(`scenes/${shot.name}.tsx imports ${bad.join(', ')}, which are not installed. Remove them: use only react, remotion and @remotion/google-fonts/<FontName>.`);
      }
    } catch {
      return; // already shown on the agent's card; other builders keep going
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
      tool('preview_scene', 'Render 4 frames of your scene as it plays on the timeline (footage under it, captions over it) and look at them. Call it once after writing the scene; fix what looks wrong; call it once more after a fix. Returns the frames, or the render error if the scene does not compile.', {}, async () => {
        if (++looks > 3) return {content: [{type: 'text', text: 'Preview limit for this run reached: finish now.'}]};
        P.syncScenes(this.dir);
        const c = this.project.clips.find((x) => x.id === shot.clipId);
        if (!c) return {content: [{type: 'text', text: 'The scene is not on the timeline (it may have been deleted).'}], isError: true};
        const at = [0.1, 0.4, 0.7, 0.95].map((f) => Math.min(c.start + c.duration - 1, c.start + Math.round(c.duration * f)));
        try {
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

  async review(shots, style) {
    const built = shots.filter((s) => fs.existsSync(path.join(this.dir, 'scenes', `${s.name}.tsx`)));
    if (!built.length) return;
    const agent = this.spawn('reviewer', 'Reviewer');
    this.retryable(agent, () => this.review(shots, style).then(() => P.commit(this.dir, 'Retry: review')), {kind: 'review', args: {shots, style}});
    try {
      this.update(agent, {type: 'text', text: 'Rendering frames to inspect…'});
      P.syncScenes(this.dir);
      const clips = built.map((s) => this.project.clips.find((c) => c.id === s.clipId)).filter(Boolean);
      await renderClipFrames(this.dir, this.project, clips);
      const r = await this.drive(agent, reviewer({...this.common(agent, style), model: agent.model, rules: this.rules[agent.role], style, shots: built}), (e) => {
        const hit = built.find((s) => e.file.includes(s.name));
        if (hit) this.update(agent, {type: 'focus', clipId: hit.clipId});
      });
      const fixes = (r.output?.scenes ?? []).filter((s) => !s.ok && s.fix);
      await pool(fixes, this.concurrency, (f) => {
        const shot = built.find((s) => s.name === f.name);
        return shot && this.buildScene(shot, style, `Reviewer found problems. Fix them:\n${f.fix}`);
      });
    } catch {
      // review is best-effort: a failed review must not lose the built scenes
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
    // Recorded CC0 effects from the pack; each use of a kind takes the next recording, so repeats don't sound identical.
    // The old synthesized effect is only a fallback for a kind the pack lacks.
    const placeSfx = async (kind, frame, volume = 0.5, {file: own, peak: ownPeak, name: ownName} = {}) => {
      const used = this.project.clips.filter((c) => c.role === 'sfx' && c.name === `SFX ${kind}`).length;
      const t = own ? null : FX.take(kind, used);
      let m, peak;
      if (own) (m = await this.soundFile(ownName, (file) => fs.copyFileSync(own, file))), (peak = ownPeak);
      else if (t) (m = await this.soundFile(`sfx-${kind}-${path.basename(t.file, '.mp3')}.mp3`, (file) => fs.copyFileSync(t.path, file))), (peak = t.peak);
      else {
        if (!SFX[kind]) throw new Error(`No ${kind} sound effect; use search for anything else`);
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
      tool('set_look', 'The finish over the footage: colour grade, film grain, vignette. Subtle wins (grain 0.3-0.5, vignette 0.3-0.5).', {
        grade: z.enum(T.GRADES).optional(), grain: z.number().min(0).max(1).optional(), vignette: z.number().min(0).max(1).optional(), contrast: z.number().min(0.5).max(1.6).optional(), saturation: z.number().min(0).max(2).optional(),
      }, guard(async (look) => (edit('look', (p) => T.setLook(p, look)), this.project.look))),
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
      tool('add_captions', 'Word-by-word captions for everything spoken on the timeline, exactly as said and timed to each word (from the transcripts). Replaces earlier captions. Styles: pop (bold viral, the spoken word lifts in the accent colour), karaoke (sentence, spoken words light up), boxed (accent box behind the spoken word), stack (1-2 huge words), minimal (clean sentence case). y = vertical centre as a fraction of the height (0.68-0.75 for vertical video clears the face and the platform UI).', {
        style: z.enum(['pop', 'karaoke', 'boxed', 'stack', 'minimal']).optional(), highlight: z.array(z.string()).optional().describe('Key words always shown in the second accent colour'), y: z.number().min(0.1).max(0.9).optional(),
        font: z.string().optional().describe('Caption font from the font guide, matching the video\'s mood (default: the theme display font)'),
      }, guard(async ({style = 'pop', highlight = [], y = 0.7, font}) => {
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
          const r = T.addClip(n, {type: 'captions', name: 'Captions', track: t.track.id, start, duration: end - start, words: rel, captionStyle: style, highlight, captionY: y, ...(font && {captionFont: font})});
          id = r.clip.id;
          return r.project;
        });
        return {id, words: words.length, from: +(start / fps()).toFixed(2), to: +(end / fps()).toFixed(2), text: words.map((w) => w.text).join(' ').slice(0, 1500)};
      })),
      tool('edit_captions', 'Fix the words inside the captions without re-transcribing: correct misheard words or names (e.g. find "AHS" replace "AI", find "GenVis" replace "ZENVEUS"), merge or split words, remove a word (replace with ""), and stretch words too short to read. A replacement keeps the timing of the words it replaces. find matches a word or a phrase, case and punctuation ignored; near (seconds on the timeline) picks one hit when the word appears more than once, all=true changes every hit. min_word_seconds makes short words stay on screen at least that long, using the pause after them. list=true returns the caption lines with their times (to check spellings first). Also set highlight words, style or height here without rebuilding.', {
        replacements: z.array(z.object({find: z.string().min(1), replace: z.string(), near: z.number().min(0).optional(), all: z.boolean().optional()})).max(60).optional(),
        min_word_seconds: z.number().min(0).max(1.5).optional(), list: z.boolean().optional(),
        highlight: z.array(z.string()).optional(), style: z.enum(['pop', 'karaoke', 'boxed', 'stack', 'minimal']).optional(), y: z.number().min(0.05).max(0.95).optional(), font: z.string().optional().describe('Caption font'), color: z.string().optional().describe('Words colour #rrggbb'), accent: z.string().optional().describe('Spoken/highlight word colour #rrggbb'), box: z.boolean().optional().describe('A box behind the caption line'), id: z.string().optional().describe('Captions clip id (default: the first captions clip)'),
      }, guard(async ({replacements = [], min_word_seconds, list, highlight, style, y, font, color, accent, box, id}) => {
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
      tool('compose_music', `Compose an original music bed for the whole video (or a part), place it on a Music track and duck it under the voice automatically. Moods: ${MOOD_NAMES.join(', ')}. drops = seconds where the track hits full energy (a riser and a drum stop lead into each, land them on a hook or reveal). energy low keeps it sparse under dense talking. Returns the beat grid: cut and pop graphics on beats.`, {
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
          const r = T.addClip(n, {type: 'audio', src: m.src, name: `Music · ${mood}`, role: 'music', track, start, duration: len, sourceDuration: Math.round(m.duration * fps()), trimBefore: 0, volume, duck});
          id = r.clip.id;
          return r.project;
        });
        const toFrame = (s) => start + Math.round(s * fps());
        return {id, src: m.src, bpm: meta?.bpm, seconds: +secs.toFixed(2), beatFrames: meta?.beats.map(toFrame).slice(0, 200), barFrames: meta?.bars.map(toFrame), dropFrames: meta?.drops.map(toFrame), ducked: 'under every spoken word, recomputed whenever the cut changes'};
      })),
      tool('add_sfx', `Lay a recorded sound effect so its hit lands exactly on a timeline frame. Kinds: ${FX.KIND_NAMES.map((k) => `${k} (${FX.KINDS[k].use})`).join('; ')}. Each use of a kind picks a different recording. Or pass search (e.g. "paper rip", "crowd cheer", "cash register") to find a public-domain (CC0) effect online. Taste: sound only real moments (the hook, a reveal, a punch-in, a key word), never every cut; one effect at a time; sit them under the voice (volume 0.3-0.5, impacts up to 0.7); silence before a big hit makes it land.`, {
        kind: z.enum([...new Set([...FX.KIND_NAMES, ...SFX_NAMES])]).optional(), search: z.string().min(2).max(60).optional(), frame: z.number().int().min(0), volume: z.number().min(0).max(1.5).optional(),
      }, guard(async ({kind, search, frame, volume = 0.45}) => {
        if (!kind && !search) throw new Error('Give a kind or a search');
        if (!search) return {id: await placeSfx(kind, frame, volume), kind};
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
              fs.rmSync(raw, {force: true});
              if (!info) continue;
              fs.writeFileSync(`${out}.json`, JSON.stringify(info));
            }
            const info = JSON.parse(fs.readFileSync(`${out}.json`, 'utf8'));
            const name = `sfx-${search.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30)}-${r.id.slice(0, 6)}.mp3`;
            const id = await placeSfx(search.slice(0, 30), frame, volume, {file: out, peak: info.peak, name});
            M.addCredit(this.dir, {title: r.title, creator: r.creator, license: 'cc0', page: r.page, attribution: 'Public domain (CC0).', credit: false}, `sound effect "${search}" (${name})`);
            return {id, title: r.title, seconds: info.dur, license: 'CC0'};
          } catch {
            fs.rmSync(raw, {force: true});
          }
        }
        throw new Error(`No usable CC0 effect for "${search}"; try other words or a kind`);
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
      transitionIn: z.object({type: z.enum(T.TRANSITIONS), frames: z.number().int().min(2).max(60)}).nullable().optional().describe('Real transition from the clip right before this one on the same track, centred on the cut (both clips stay on screen through it). whip/whip-up = fast pan with motion blur, slide/slide-up = smooth in-frame slide (both shots travel together), panel = next shot slides in as an inset card then opens to full frame, zoom = zoom-through, flash = white flash, glitch, blur, push, crossfade, light-leak, dip = through black. 6-12 frames for reels.'),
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
        brief: z.string().describe('Self-contained description: content, layout, motion, timing, colours. Say "transparent background" for overlays. Name any media path it uses.'),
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
      tool('watch_timeline', 'Render the current cut and look at it: frames on both sides of every cut plus regular samples, the shot list and mechanical problems (black frames, flash frames, clipped words, black bars, unreadable text, jump cuts, no sound). from/to in seconds.', {
        from: z.number().min(0).optional(), to: z.number().min(0).optional(), max: z.number().int().min(4).max(24).optional(),
      }, guard(async ({from, to, max}) => {
        this.update(agent, {type: 'text', text: 'Rendering the cut to watch it…'});
        P.syncScenes(this.dir);
        const fps = this.project.fps;
        return watchTimeline(this.dir, this.project, {from: from !== undefined ? Math.round(from * fps) : 0, to: to !== undefined ? Math.round(to * fps) : undefined, max});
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
      tool('text_behind_subject', 'The "text behind the person" effect on a video clip: cuts the main subject out of every frame (AI matting, about 0.3 s per frame, only the part of the clip that is used; keep it to short clips, under ~10 s), then stacks original footage -> text -> cut-out subject, so big words sit behind the head and shoulders. Best for hooks: 1-3 huge words in a heavy condensed font (Anton, Bebas Neue, League Gothic), top band, partly covered by the head, 1-3 s. Without text it only adds the cut-out on top (then place your own text or a motion graphic on the "Behind" track between them). The cut-out follows the clip if it is moved; trimming the clip removes it (run again).', {
        clipId: z.string(), text: z.string().max(40).optional(),
        start: z.number().int().min(0).optional().describe('Text start frame (default: the clip start)'), duration: z.number().int().min(1).optional(),
        font: z.string().optional(), fontSize: z.number().optional().describe('Default about a quarter of the frame width'), color: z.string().optional(), align: z.enum(['top', 'center', 'bottom']).optional(),
        y: z.number().optional().describe('Text offset in px (positive = down)'), subject: z.enum(['person', 'object', 'best']).optional().describe('person (default, fast), object (products, animals), best (finest hair edges, about 30x slower: only for 1-3 s clips)'),
      }, guard(async ({clipId, text, start, duration, font, fontSize, color, align, y, subject = 'person'}) => {
        const c = this.project.clips.find((x) => x.id === clipId);
        if (c && c.duration / this.project.fps > (subject === 'best' ? 4 : 30)) throw new Error('That clip is long; split out the few seconds you want the effect on first (about 1 s of processing per frame)');
        return this.subjectMatte(clipId, {subject, actor: agent, say: (t) => this.update(agent, {type: 'text', text: t}), text: text ? {text, start, duration, font, fontSize, color, align, y} : undefined});
      })),
    ];
  }

  // Editor (Opus) edits the timeline through tools, sees the media and its own cut, and can spawn builders for new motion graphics.
  // every top-level edit ends with the Slop Killer's check (afterJob skips nested runs)
  async edit(args = {}) {
    const r = await this.editRun(args);
    await this.afterJob('edit', args);
    return r;
  }

  async editRun({instruction, selection = [], directions = [], persona, assets: srcs = [], parent}) {
    const assets = this.resolveAssets(srcs);
    const agent = this.spawn('editor', persona?.name ?? 'Editor', {parent, purpose: instruction.slice(0, 4000)});
    if (persona?.model) agent.model = persona.model;
    this.retryable(agent, () => this.edit({instruction, selection: selection.filter((id) => this.project.clips.some((c) => c.id === id)), directions, persona, assets: srcs}), {kind: 'edit', args: {instruction, selection, directions, persona, assets: srcs}});
    const pending = [];
    // a saved @agent the user limited to some abilities gets only those tool groups (like a specialist)
    const caps = Array.isArray(persona?.capabilities) ? persona.capabilities : null;
    const tools = this.withUser(agent, caps ? this.toolsFor(agent, caps, {assets, pending}) : [...this.timelineTools(agent, {assets, pending}), ...this.visionTools(agent), ...this.audioTools(agent), ...this.productTools(agent), ...this.finishTools(agent)]);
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
  async specialist({name, brief, task, capabilities = [], directions = [], assets: srcs = [], parent}) {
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
    return [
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
  }

  // The music team as one step: the Music Researcher writes a brief, the Soundtrack Finder gets the track and lays it in.
  async soundtrack({task, directions = [], parent, commercial = true}) {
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
    const finder = this.spawn('soundtrack', 'Soundtrack Finder', {parent, purpose: brief.summary});
    const finishing = [...this.finishTools(finder), ...this.timelineTools(finder, {pending: []})].filter((t) => ['compose_music', 'duck_music', 'beat_sync', 'get_timeline', 'delete_clips'].includes(t.name));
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
    const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
    return [
      tool('impact_frames', 'Anime impact frames on a hit: 2-4 frames of high-contrast mono (or inverting) picture with radial speed lines, a white flash on the first frame and a shake. Use only on real hits (a beat drop, a punch-in, a reveal), 2-5 times per 30 s. It is applied to the clip and to its subject cut-out if there is one.', {
        clipId: z.string(), at: z.number().int().min(0).describe('Timeline frame where the hit lands'), frames: z.number().int().min(1).max(8).optional().describe('Default 3'),
        style: z.enum(T.IMPACT_STYLES).optional().describe('mono (default), invert (alternates negative), tint (mono washed with a colour)'), color: hex.optional(),
        lines: z.boolean().optional().describe('Speed lines, default true'), shake: z.number().min(0).max(1).optional(),
      }, guard(async ({clipId, at, frames = 3, style = 'mono', color, lines, shake}) => {
        const c = clipAt(clipId);
        const entry = {type: 'impact', at: inClip(c, at, frames), frames, style, ...(color && {color}), ...(lines === false && {lines: false}), ...(shake !== undefined && {shake})};
        addFx(c, entry);
        // the footage and its cut-out flash together
        const twin = c.matteOf ? this.project.clips.find((x) => x.id === c.matteOf) : this.project.clips.find((x) => x.matteOf === c.id);
        if (twin && at >= twin.start && at + frames <= twin.start + twin.duration) addFx(twin, {...entry, at: at - twin.start});
        return {clip: clipId, frames: [at, at + frames], alsoOn: twin?.id ?? null};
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
      tool('blank_frames', 'Blank character frames: for a few frames the character becomes a flat silhouette (one colour) on a plain background. A beat between an impact and a reveal, or on a drop. 2-8 frames, 1-2 times per video. Cuts the subject out first if needed.', {
        clipId: z.string(), at: z.number().int().min(0), frames: z.number().int().min(1).max(12).optional().describe('Default 4'),
        fill: hex.optional().describe('Silhouette colour, default #ffffff'), bg: hex.optional().describe('Background colour, default #000000'), outline: z.boolean().optional(),
        subject: z.enum(['person', 'object']).optional(),
      }, guard(async ({clipId, at, frames = 4, fill, bg, outline, subject = 'person'}) => {
        const m = await cutOut(clipAt(clipId), subject);
        addFx(m, {type: 'blank', at: inClip(m, at, frames), frames, ...(fill && {fill}), ...(bg && {bg}), ...(outline && {outline})});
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
      tool('title_3d', 'Extruded 3D sparkle text on the top layer: chrome, gold, candy, ice or the theme accent, with a glint and twinkling sparkles. For the hook word, a title or the payoff word only (1-3 words), at most 2-3 times per video.', {
        text: z.string().min(1).max(30), at: z.number().int().min(0), duration: z.number().int().min(10),
        face: z.enum(['chrome', 'gold', 'candy', 'ice', 'accent']).optional(), font: z.string().optional().describe('Heavy display font, default Bowlby One'),
        fontSize: z.number().min(60).max(400).optional(), align: z.enum(['top', 'center', 'bottom']).optional(), y: z.number().optional().describe('Offset in px from the aligned position'),
      }, guard(async ({text, at, duration, face = 'chrome', font = 'Bowlby One', fontSize, align = 'top', y = 0}) => {
        const clip = {type: 'text', text, start: at, duration, font, fontSize: fontSize ?? Math.round(this.project.width * 0.16), align, y, textFx: `3d-${face}`, name: `3D · ${text}`};
        let id;
        edit(`3D title "${text}"`, (p) => {
          // the top-most video track that is free there, or a new track on top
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
    const r = await this.visualDirectRun(args);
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

  // ---- AI Slop Killer: the free lint, then (when needed) an agent that looks and fixes at once ----
  slopLint() {
    return lintProject(this.dir, this.project);
  }

  // After a top-level job: always lint; run the agent when the lint finds slop, or after big jobs to check by eye.
  async afterJob(kind, {parent} = {}) {
    if (parent || !this.slopAuto || this.slopRunning || this.closed || this.abort.signal.aborted) return;
    if (!this.project.clips.length) return;
    const findings = this.slopLint();
    if (!findings.length && !DEEP_CHECK.has(kind)) return void this.log({agent: 'Slop Killer', role: 'slop', kind: 'note', detail: `Clean after ${kind} (lint)`});
    try {
      await this.slopKill({reason: `${kind} finished`, findings});
    } catch {
      // shown on its card; a failed check never fails the job it followed
    }
  }

  async slopKill({reason = 'a manual check', findings, parent} = {}) {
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
      ...pick(this.finishTools(agent), ['set_look']),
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
    const r = await this.directReelRun(args);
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
    const shot = z.object({name: z.string(), durationInFrames: z.number().int().min(15), brief: z.string()});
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
      tool('build_plan', 'Builders make every shot you write in parallel and the Reviewer audits them. at = timeline frame to insert at (default: the end).', {
        title: z.string(), style: z.string().describe('The unified style: palette (hex), fonts, motion language, finish'), shots: z.array(shot).min(1), at: z.number().int().min(0).optional(),
      }, guard(async ({title, style, shots, at}) => {
        say(`Briefing Builders on ${shots.length} scenes…`);
        await this.build({plan: {title, style, shots, assets: allSrcs()}, at, parent: agent});
        return {built: shots.map((s) => s.name), timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('edit_timeline', 'The Editor cuts and assembles the timeline to your brief (moments, trims, order, text, transitions, effects, voice-over placement, fillers, beat sync, reframing) and watches its own cut.', {instruction: z.string()}, guard(async ({instruction}) => {
        say('Handing the cut to the Editor…');
        const r = await this.edit({instruction, directions, assets: allSrcs(), parent: agent});
        return {report: r?.text ?? '', timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('visual_direction', 'The Visual Director: watches the whole cut and decides which frames get which treatment (impact frames on hits, main-character aura, blank character frames, smooth slides, 3D sparkle titles), applies them within a budget and checks the result. Call it once, after the cut and the music are locked and before captions.', {
        brief: z.string().describe('The look you want, the hero, the moments that matter (seconds), how hard to push it'),
      }, guard(async ({brief: task}) => {
        say('Handing the frames to the Visual Director…');
        const r = await this.visualDirect({task, directions, parent: agent});
        return {moments: r.moments, report: r.report, timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('soundtrack', 'The music team: the Music Researcher decides the soundtrack (trends, reference tracks, BPM, drops), the Soundtrack Finder gets a free openly licensed track that matches, lays it under the video ducked under the voice and lines up the drops. Describe the feel and the seconds where the music must hit.', {
        brief: z.string(), commercial: z.boolean().optional().describe('false only when the user says the video is non-commercial (allows NC licenses)'),
      }, guard(async ({brief: task, commercial = true}) => {
        say('Briefing the music team…');
        const r = await this.soundtrack({task, directions, parent: agent, commercial});
        return {brief: r.brief, finder: r.report, timeline: JSON.parse(T.describe(this.project))};
      })),
    ];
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
    const r = await this.orchestrateRun(args);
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
    await P.commit(this.dir, 'Export');
    if (mine.signal.aborted) throw new Error('Export stopped');
    this.log({agent: 'You', role: 'user', kind: 'export', detail: `Export ${opts.format ?? 'mp4'}`});
    // its own stop switch, so cancelling an export leaves running agents alone (and Stop all still ends it)
    // every export leaves without metadata: no encoder, tool or creation tags, no encoder notes in the streams
    return renderProject(this.dir, this.project, {onProgress, signal: AbortSignal.any([this.abort.signal, this.exportAbort.signal]), ...opts})
      .then(async (out) => {
        if (mine.signal.aborted) throw new Error('Export stopped');
        onProgress({progress: 1, stage: 'muxing', cleaning: true});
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
