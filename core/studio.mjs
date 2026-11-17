// One open project: the source of truth for the timeline, undo/redo, and the agent team.
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {createSdkMcpServer, tool} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';
import * as T from './timeline.mjs';
import * as P from './project.mjs';
import {director, worker, reviewer, editor, orchestrator, specialist, MODELS} from './agent.mjs';
import {inspectMedia, watchTimeline} from './analyze.mjs';
import {voiceover, listVoices} from './voice.mjs';
import {prepareProduct} from './visuals.mjs';
import {logAction} from './activity.mjs';
import {studyReference} from './inspire.mjs';
import {skillOptions} from './skills.mjs';
import {renderClipFrames, renderProject} from './render.mjs';

// role -> model id; Builders use the agent module's 'worker' default
export const ROLE_MODELS = {orchestrator: MODELS.orchestrator, director: MODELS.director, reviewer: MODELS.reviewer, builder: MODELS.worker, editor: MODELS.editor, scout: MODELS.reviewer, specialist: MODELS.specialist};

const ROLE_COLORS = {orchestrator: '#f783ac', director: '#ff6b6b', reviewer: '#22b8cf', editor: '#4dabf7', scout: '#51cf66'};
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
  vision: 'looks at media and at the rendered cut',
  audio: 'makes voice-over and judges sound',
  timeline: 'edits the timeline',
  motion: 'has motion graphics built and revised',
  product: 'lifts products off their backdrop and integrates them into scenes',
};
const COLORS = ['#fcc419', '#ff922b', '#ffd43b', '#f59f00', '#ffa94d', '#fab005']; // builders: yellows, like the Builders avatar

async function pool(items, limit, fn) {
  const queue = [...items];
  await Promise.all(Array.from({length: Math.min(limit, queue.length)}, async () => {
    for (let item; (item = queue.shift()); ) await fn(item);
  }));
}

export class Studio extends EventEmitter {
  constructor(dir, auth) {
    super();
    this.dir = dir;
    this.auth = auth;
    this.project = P.readProject(dir);
    this.project.media ??= [];
    this.undoStack = [];
    this.redoStack = [];
    this.agents = new Map();
    this.retries = new Map(); // agent id -> re-runs that agent's exact job
    this.colorIndex = 0;
    this.concurrency = 3;
    this.models = {...ROLE_MODELS};
    this.disabledSkills = []; // skill ids switched off in Settings
    this.rules = {}; // role -> the user's extra rules for that built-in agent
    this.abort = new AbortController();
    this.projectName = path.basename(dir);
    this.visualProvider = 'local'; // where product/generated visuals come from (core/visuals.mjs)
  }

  // ---- timeline state ----
  snapshot() {
    return {project: this.project, canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0};
  }

  apply(fn, label = 'Edit', actor) {
    const before = this.project;
    const result = fn(before);
    const next = result.project ?? result;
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

  // UI ops, by name, so the renderer can't call arbitrary functions
  op(name, args) {
    const ops = {
      addClip: (p) => T.addClip(p, args.clip),
      updateClip: (p) => T.updateClip(p, args.id, args.patch),
      trimClip: (p) => T.trimClip(p, args.id, args.edges),
      splitClip: (p) => T.splitClip(p, args.id, args.frame),
      deleteClips: (p) => T.deleteClips(p, args.ids, {ripple: args.ripple}),
      duplicateClip: (p) => T.duplicateClip(p, args.id),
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

  // ---- agents ----
  spawn(role, name, {parent, purpose} = {}) {
    const id = `${role}-${Date.now().toString(36)}-${this.agents.size}`;
    // fixed colours match the roster and @tags (ui/api.ts agentColor); builders vary so parallel cursors stay apart
    const custom = role === 'editor' && name !== 'Editor';
    const color = custom || role === 'specialist' ? CUSTOM_COLORS[nameHash(name) % CUSTOM_COLORS.length] : role === 'builder' ? COLORS[this.colorIndex++ % COLORS.length] : ROLE_COLORS[role];
    const agent = {id, role, name, model: this.models[role], color, status: 'running', log: [], focus: null, startedAt: Date.now(), ...(parent && {parent: parent.id, parentName: parent.name}), ...(purpose && {purpose})};
    this.agents.set(id, agent);
    this.log({agent: name, agentId: id, role, kind: 'start', detail: purpose ?? (parent ? `Started by ${parent.name}` : `${role} started`), ...(parent && {parent: parent.name})});
    this.emit('agent', {...agent});
    return agent;
  }

  // Remember how to redo an agent's job so a failed card can offer Retry.
  retryable(agent, fn) {
    agent.retryable = true;
    this.retries.set(agent.id, fn);
  }

  // Replaces the failed card with a fresh run of the same job.
  async retry(id) {
    const fn = this.retries.get(id);
    const a = this.agents.get(id);
    if (!fn || !a) throw new Error('This agent can no longer be retried');
    if (a.status === 'running') throw new Error('This agent is still running');
    this.retries.delete(id);
    this.agents.delete(id);
    this.emit('agents-cleared', [...this.agents.keys()]);
    return fn();
  }

  update(agent, event) {
    if (event.type === 'focus') agent.focus = event.clipId;
    else agent.log.push({...event, at: Date.now()});
    const base = {agent: agent.name, agentId: agent.id, role: agent.role};
    if (event.type === 'tool') this.log({...base, kind: 'tool', detail: `${event.tool.replace(/^mcp__\w+?__/, '')}${event.file ? ` ${event.file}` : ''}`});
    if (event.type === 'text') this.log({...base, kind: 'note', detail: event.text});
    if (event.type === 'done') this.log({...base, kind: 'done', detail: `Finished${event.ms ? ` in ${Math.round(event.ms / 1000)}s` : ''}`, ...(event.cost && {cost: event.cost})});
    if (event.type === 'error') this.log({...base, kind: 'error', detail: event.text});
    if (event.type === 'done') agent.status = 'done';
    if (event.type === 'error') agent.status = 'error';
    this.emit('agent', {...agent, log: agent.log.slice(-60)});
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
      if (agent.status === 'running') this.update(agent, {type: 'error', text: this.abort.signal.aborted ? 'Stopped' : err.message});
      throw err;
    }
  }

  stopAll() {
    this.abort.abort();
    this.abort = new AbortController();
    for (const a of this.agents.values()) if (a.status === 'running') this.update(a, {type: 'error', text: 'Stopped'});
  }

  clearFinished() {
    for (const [id, a] of this.agents) if (a.status !== 'running') (this.agents.delete(id), this.retries.delete(id));
    this.emit('agents-cleared', [...this.agents.keys()]);
  }

  common() {
    return {cwd: this.dir, auth: this.auth, abortController: this.abort, extra: skillOptions(this.disabledSkills)};
  }

  // Director (Fable) turns a brief + blended directions into a shot list for the user to approve.
  // Only media that is really in this project's bin can be handed to agents.
  resolveAssets(srcs = []) {
    return srcs.map((src) => this.project.media.find((m) => m.src === src)).filter(Boolean).map(({src, type, width, height, duration}) => ({src, type, width, height, duration}));
  }

  async plan({brief, directions = [], assets = []}) {
    const agent = this.spawn('director', 'Director');
    // a retried plan reaches the UI as an event, since the original request already returned
    this.retryable(agent, () => this.plan({brief, directions, assets}).then((plan) => (this.emit('plan', plan), plan)));
    const r = await this.drive(agent, director({...this.common(), model: agent.model, rules: this.rules[agent.role], brief, directions, assets: this.resolveAssets(assets), project: JSON.parse(T.describe(this.project))}));
    // the plan carries its assets so the Builders get them when it is approved
    return {...r.output, assets};
  }

  // Builders (Opus) make the approved shots in parallel, the Reviewer (Fable) audits them, builders fix once.
  async build({plan, at}) {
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
    this.retryable(agent, () => this.buildScene(shot, style, notes, assets).then(() => P.commit(this.dir, `Retry: ${shot.name}`)));
    this.update(agent, {type: 'focus', clipId: shot.clipId});
    const clip = this.project.clips.find((c) => c.id === shot.clipId);
    const {fps, width, height} = this.project;
    try {
      const run = (extraNotes) => this.drive(agent, worker({...this.common(), model: agent.model, rules: this.rules[agent.role], style, shot: {...shot, durationInFrames: clip?.duration ?? shot.durationInFrames}, fps, width, height, notes: [notes, extraNotes].filter(Boolean).join('\n\n'), assets}));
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

  async review(shots, style) {
    const built = shots.filter((s) => fs.existsSync(path.join(this.dir, 'scenes', `${s.name}.tsx`)));
    if (!built.length) return;
    const agent = this.spawn('reviewer', 'Reviewer');
    this.retryable(agent, () => this.review(shots, style).then(() => P.commit(this.dir, 'Retry: review')));
    try {
      this.update(agent, {type: 'text', text: 'Rendering frames to inspect…'});
      P.syncScenes(this.dir);
      const clips = built.map((s) => this.project.clips.find((c) => c.id === s.clipId)).filter(Boolean);
      await renderClipFrames(this.dir, this.project, clips);
      const r = await this.drive(agent, reviewer({...this.common(), model: agent.model, rules: this.rules[agent.role], style, shots: built}), (e) => {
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
      tool('delete_clips', 'Delete clips. ripple closes the gaps.', {ids: z.array(z.string()), ripple: z.boolean().optional()}, guard(async ({ids, ripple}) => {
        if (ids[0]) focus(ids[0]);
        const before = ids.map((id) => [id, place(id)]);
        edit(`delete ${ids.join(', ')}${ripple ? ' (ripple)' : ''}`, (p) => T.deleteClips(p, ids, {ripple}));
        for (const [id, b] of before) gesture('delete', id, b);
        return 'ok';
      })),
      tool('add_track', 'Add a video (top layer) or audio track.', {kind: z.enum(['video', 'audio'])}, guard(async ({kind}) => ({id: edit(`add ${kind} track`, (p) => T.addTrack(p, kind)).track.id}))),
      ...this.motionTools(agent, {assets, pending, edit, focus, gesture}),
    ];
  }

  motionTools(agent, {assets = [], pending, edit, focus, gesture}) {
    edit ??= (label, fn) => this.apply(fn, `${agent.name}: ${label}`, agent);
    focus ??= (clipId) => this.update(agent, {type: 'focus', clipId});
    return [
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
      tool('watch_timeline', 'Render the current cut and look at it: frames on both sides of every cut plus regular samples, the shot list and mechanical problems (black frames, flash frames, clipped words, black bars, unreadable text, jump cuts, no sound). from/to in seconds.', {
        from: z.number().min(0).optional(), to: z.number().min(0).optional(), max: z.number().int().min(4).max(24).optional(),
      }, guard(async ({from, to, max}) => {
        this.update(agent, {type: 'text', text: 'Rendering the cut to watch it…'});
        P.syncScenes(this.dir);
        const fps = this.project.fps;
        return watchTimeline(this.dir, this.project, {from: from !== undefined ? Math.round(from * fps) : 0, to: to !== undefined ? Math.round(to * fps) : undefined, max});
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
    ];
  }

  // Editor (Opus) edits the timeline through tools, sees the media and its own cut, and can spawn builders for new motion graphics.
  async edit({instruction, selection = [], directions = [], persona, assets: srcs = [], parent}) {
    const assets = this.resolveAssets(srcs);
    const agent = this.spawn('editor', persona?.name ?? 'Editor', {parent, purpose: instruction.slice(0, 300)});
    if (persona?.model) agent.model = persona.model;
    this.retryable(agent, () => this.edit({instruction, selection: selection.filter((id) => this.project.clips.some((c) => c.id === id)), directions, persona, assets: srcs}));
    const pending = [];
    const tools = [...this.timelineTools(agent, {assets, pending}), ...this.visionTools(agent), ...this.audioTools(agent)];
    const server = createSdkMcpServer({name: 'timeline', version: '1.0.0', timeout: 20 * 60 * 1000, tools});
    try {
      return await this.drive(agent, editor({...this.common(), model: agent.model, rules: this.rules.editor, persona, assets, instruction, selection, directions, timeline: T.describe(this.project), mcpServers: {timeline: server}, mcpTools: tools.map((t) => `mcp__timeline__${t.name}`)}));
    } finally {
      await Promise.allSettled(pending);
      P.syncScenes(this.dir);
      await P.commit(this.dir, `Edit: ${instruction.slice(0, 60)}`);
    }
  }

  // A specialist the Orchestrator creates on the fly, with only the capabilities it asked for.
  async specialist({name, brief, task, capabilities = [], directions = [], assets: srcs = [], parent}) {
    const agent = this.spawn('specialist', name, {parent, purpose: task.slice(0, 300)});
    agent.capabilities = capabilities;
    this.emit('agent', {...agent});
    this.retryable(agent, () => this.specialist({name, brief, task, capabilities, directions, assets: srcs, parent}));
    const assets = this.resolveAssets(srcs);
    const pending = [];
    const has = (c) => capabilities.includes(c);
    const tools = [];
    if (has('timeline')) tools.push(...this.timelineTools(agent, {assets, pending}));
    else tools.push(tool('get_timeline', 'Tracks, clips, scenes and media on the timeline now.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), media: this.project.media.map(({src, type, duration, width, height, hasAudio}) => ({src, type, seconds: duration, width, height, hasAudio}))}))));
    if (has('motion') && !has('timeline')) tools.push(...this.motionTools(agent, {assets, pending}));
    if (has('vision') || has('audio') || has('timeline') || has('product')) tools.push(...this.visionTools(agent));
    if (has('audio')) tools.push(...this.audioTools(agent));
    if (has('product')) tools.push(...this.productTools(agent));
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 20 * 60 * 1000, tools});
    try {
      const r = await this.drive(agent, specialist({...this.common(), model: agent.model, rules: this.rules.specialist, name, brief, task, tools: has('research') ? ['WebSearch', 'WebFetch'] : [], assets, directions, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}));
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
    this.retryable(agent, () => this.inspire({url, file, note}));
    try {
      return await studyReference({dir: this.dir, url, file, note, common: {...this.common(), model: agent.model, rules: this.rules.scout}, say: (text) => this.update(agent, {type: 'text', text}), drive: (stream) => this.drive(agent, stream)});
    } catch (e) {
      if (agent.status === 'running') this.update(agent, {type: 'error', text: e.message});
      throw e;
    }
  }

  // Orchestrate: one master agent drives the whole team toward a goal, with no approval steps.
  // It can look at media and its own cut, and create any specialist it needs on the fly.
  async orchestrate({goal, directions = [], assets: srcs = []}) {
    const agent = this.spawn('orchestrator', 'Orchestrator', {purpose: goal.slice(0, 300)});
    this.retryable(agent, () => this.orchestrate({goal, directions, assets: srcs}));
    const assets = this.resolveAssets(srcs);
    const say = (text) => this.update(agent, {type: 'text', text});
    // media made along the way (cutouts, voice-overs) travels with the team's briefs
    const made = new Set(srcs);
    const allSrcs = () => [...made];
    const shot = z.object({name: z.string(), durationInFrames: z.number().int().min(15), brief: z.string()});
    const caps = Object.keys(CAPABILITIES);
    const tools = [
      tool('get_timeline', 'Tracks, clips, scenes and media on the timeline now.', {}, guard(async () => ({...JSON.parse(T.describe(this.project)), media: this.project.media.map(({src, type, duration, width, height, hasAudio}) => ({src, type, seconds: duration, width, height, hasAudio}))}))),
      ...this.visionTools(agent),
      ...this.audioTools(agent).map((t) => (t.name === 'generate_voiceover' ? {...t, handler: async (a) => {
        const r = await t.handler(a);
        const src = r.content?.[0]?.text && JSON.parse(r.content[0].text).src;
        if (src) made.add(src);
        return r;
      }} : t)),
      ...this.productTools(agent).map((t) => ({...t, handler: async (a) => {
        const r = await t.handler(a);
        const cut = !r.isError && JSON.parse(r.content[0].text).cutout;
        if (cut) made.add(cut);
        return r;
      }})),
      tool('study_reference', 'Scout studies a video link and returns a reusable style direction.', {url: z.string().url(), focus: z.string().optional()}, guard(async ({url, focus}) => {
        say(`Asking Scout to study ${P.platformOf(url)} reference…`);
        const ref = await this.inspire({url, note: focus});
        directions = [...directions, {title: ref.title, prompt: ref.prompt}];
        return {title: ref.title, direction: ref.prompt};
      })),
      tool('plan_video', 'The Director turns a brief into a shot list. Returns the plan; nothing is built yet.', {brief: z.string()}, guard(async ({brief}) => {
        say('Briefing the Director…');
        return this.plan({brief, directions, assets: allSrcs()});
      })),
      tool('build_plan', 'Builders make every shot in parallel and the Reviewer audits them. at = timeline frame to insert at (default: the end).', {
        title: z.string(), style: z.string(), shots: z.array(shot).min(1), at: z.number().int().min(0).optional(),
      }, guard(async ({title, style, shots, at}) => {
        say(`Building ${shots.length} scenes…`);
        await this.build({plan: {title, style, shots, assets: allSrcs()}, at});
        return {built: shots.map((s) => s.name), timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('edit_timeline', 'The Editor cuts and changes the timeline: picking moments from footage, trims, order, text, transitions, music and voice-over placement, new or revised motion graphics. It watches its own cut before finishing.', {instruction: z.string()}, guard(async ({instruction}) => {
        say('Handing an edit to the Editor…');
        const r = await this.edit({instruction, directions, assets: allSrcs(), parent: agent});
        return {report: r?.text ?? '', timeline: JSON.parse(T.describe(this.project))};
      })),
      tool('spawn_agent', `Create a specialist agent for a job the team needs, run it now and get its report. Capabilities: ${caps.map((c) => `${c} (${CAPABILITIES[c]})`).join('; ')}.`, {
        name: z.string().regex(/^[A-Za-z][A-Za-z0-9 &'-]{1,31}$/).describe('Short role name shown to the user, e.g. "Hook Finder"'),
        expertise: z.string().describe('Who it is and how it judges: background, standards, what great looks like'),
        task: z.string().describe('The concrete job and exactly what to return'),
        capabilities: z.array(z.enum(caps)).describe('Only what the job needs'),
      }, guard(async ({name, expertise, task, capabilities}) => {
        say(`Creating ${name}…`);
        const text = await this.specialist({name, brief: expertise, task, capabilities, directions, assets: allSrcs(), parent: agent});
        return {agent: name, report: text || '(no report)', timeline: capabilities.some((c) => ['timeline', 'motion'].includes(c)) ? JSON.parse(T.describe(this.project)) : undefined};
      })),
    ];
    const server = createSdkMcpServer({name: 'studio', version: '1.0.0', timeout: 45 * 60 * 1000, tools}); // a build runs several agents; let it finish
    try {
      await this.drive(agent, orchestrator({...this.common(), model: agent.model, rules: this.rules.orchestrator, goal, directions, assets, timeline: T.describe(this.project), mcpServers: {studio: server}, mcpTools: tools.map((t) => `mcp__studio__${t.name}`)}));
    } finally {
      P.syncScenes(this.dir);
      await P.commit(this.dir, `Orchestrate: ${goal.slice(0, 60)}`);
    }
  }

  async export(onProgress, opts = {}) {
    P.syncScenes(this.dir);
    await P.commit(this.dir, 'Export');
    this.log({agent: 'You', role: 'user', kind: 'export', detail: `Export ${opts.format ?? 'mp4'}`});
    return renderProject(this.dir, this.project, {onProgress, signal: this.abort.signal, ...opts});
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
