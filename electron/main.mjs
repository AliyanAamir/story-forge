import {app, BrowserWindow, dialog, ipcMain, safeStorage, shell} from 'electron';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {cleanMetadata} from '../core/clean.mjs';
import {FONTS, FONT_GROUPS} from '../core/fonts.mjs';
import {fileURLToPath} from 'node:url';
import {Studio, ROLE_MODELS} from '../core/studio.mjs';
import * as P from '../core/project.mjs';
import {ping, AVAILABLE_MODELS, PERSONAS} from '../core/agent.mjs';
import {loadLibrary, syncLibrary, removeReference, ensureThumbs} from '../core/library.mjs';
import * as S from '../core/skills.mjs';
import * as Space from '../core/space.mjs';
import {FORMATS, SCALES} from '../core/render.mjs';
import {saveTools} from '../core/saves.mjs';
import * as CV from '../core/canvas.mjs';
import {runAgent} from '../core/agent.mjs';
import {GRADES} from '../core/timeline.mjs';
import {MOOD_NAMES} from '../core/sound.mjs';
import {createSdkMcpServer} from '@anthropic-ai/claude-agent-sdk';
import {studyReference, drain} from '../core/inspire.mjs';
import {listActions, actionFacets, logAction, usageSummary} from '../core/activity.mjs';
import {Higgsfield} from '../core/higgsfield.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// GUI apps on macOS don't get the shell PATH; agents, git and ffmpeg need it.
process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':');
// A packaged app starts in "/", and Remotion keeps its headless browser in <cwd>/.remotion (read-only "/" -> ENOENT on export).
// Work from a folder in userData instead: writable, and it survives reinstalls so the browser downloads once.
if (app.isPackaged) {
  const work = path.join(app.getPath('userData'), 'render');
  fs.mkdirSync(work, {recursive: true});
  process.chdir(work);
}

let win;
let studio;
let preview;
let thumbsStarted = false;
const spaceRuns = new Set(); // Scout runs started from the Space (no project open)
const inflight = new Set(); // IPC jobs still running (agent runs, exports, imports)
let quitting = false;
const MAX_BRIEF = 100000; // characters in one Orchestrator brief
const alive = () => win && !win.isDestroyed() && !win.webContents.isDestroyed();
const send = (ch, data) => {
  if (alive()) win.webContents.send(ch, data);
};

// ---- auth: secrets are encrypted with the macOS Keychain-backed safeStorage, never written in plain text ----
const authFile = () => path.join(app.getPath('userData'), 'auth.json');
// The sync safeStorage calls block the main process on the macOS Keychain (and its access prompt), freezing the app.
// Use the async API and decrypt at most once per session.
const readAuthFile = () => {
  try {
    return JSON.parse(fs.readFileSync(authFile(), 'utf8'));
  } catch {
    return {mode: 'local'};
  }
};
let authCache = null;
async function readAuth() {
  if (authCache) return authCache;
  const a = readAuthFile();
  let secret;
  if (a.secret) {
    try {
      secret = (await safeStorage.decryptStringAsync(Buffer.from(a.secret, 'base64'))).result;
    } catch {}
  }
  return (authCache = {mode: a.mode ?? 'local', secret});
}
async function writeAuth({mode, secret}) {
  if (!['local', 'token', 'apiKey'].includes(mode)) throw new Error('Unknown auth mode');
  const prev = readAuthFile();
  let enc;
  if (secret) {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Keychain encryption is not available');
    enc = (await safeStorage.encryptStringAsync(secret)).toString('base64');
  } else if (prev.mode === mode) enc = prev.secret; // keep the saved secret without touching the Keychain
  fs.writeFileSync(authFile(), JSON.stringify({mode, secret: enc}), {mode: 0o600});
  authCache = secret ? {mode, secret} : mode === 'local' ? {mode} : null;
  if (studio) studio.auth = await readAuth();
}

// ---- Higgsfield: the user's own account over OAuth. Tokens are encrypted with safeStorage like the auth secret ----
const hfFile = () => path.join(app.getPath('userData'), 'higgsfield.json');
let hfReady = null;
function higgsfield() {
  return (hfReady ??= (async () => {
    let data = null;
    if (fs.existsSync(hfFile())) {
      try {
        data = JSON.parse((await safeStorage.decryptStringAsync(Buffer.from(fs.readFileSync(hfFile(), 'utf8'), 'base64'))).result);
      } catch {}
    }
    let writing = Promise.resolve();
    const store = {
      load: () => data,
      save: (d) => {
        data = d;
        writing = writing.then(async () => {
          if (!d) return fs.rmSync(hfFile(), {force: true});
          fs.writeFileSync(hfFile(), (await safeStorage.encryptStringAsync(JSON.stringify(d))).toString('base64'), {mode: 0o600});
        }).catch((err) => logAction({agent: 'Higgsfield', kind: 'error', detail: `Could not save the sign-in: ${err.message}`}));
      },
    };
    const hf = new Higgsfield({store, openUrl: (url) => shell.openExternal(url)});
    if (hf.connected) hf.refresh().then(dumpHiggsfieldTools).catch(() => {});
    return hf;
  })());
}
// the tool list (names and schemas only, no tokens), for checking what agents are offered
const dumpHiggsfieldTools = async () => {
  const hf = await higgsfield();
  if (hf.tools.length) fs.writeFileSync(path.join(app.getPath('userData'), 'higgsfield-tools.json'), JSON.stringify(hf.tools.map(({name, description, inputSchema}) => ({name, description, inputSchema})), null, 1));
};

// A user-made @agent, checked: a handle, instructions, a model and optionally the tool groups it may use.
const AGENT_CAPS = ['research', 'vision', 'audio', 'timeline', 'motion', 'product', 'generate'];
function cleanAgent({name, instructions, model, capabilities} = {}) {
  if (!/^[A-Za-z][\w-]{1,23}$/.test(name ?? '')) throw new Error('Agent names start with a letter and use letters, numbers, - or _ (2-24 characters)');
  if (['director', 'editor', 'scout', 'builder', 'reviewer', 'orchestrator', 'specialist', 'music', 'soundtrack', 'visual', 'slop'].includes(name.toLowerCase())) throw new Error(`@${name} is a built-in agent`);
  if (!String(instructions ?? '').trim()) throw new Error('Describe what the agent should do');
  if (!AVAILABLE_MODELS.includes(model)) throw new Error('Pick a model');
  const caps = Array.isArray(capabilities) ? [...new Set(capabilities.filter((c) => AGENT_CAPS.includes(c)))] : undefined;
  return {name, instructions: String(instructions).trim().slice(0, 4000), model, ...(caps && {capabilities: caps})};
}

// ---- settings: parallelism and the model each agent role runs on ----
const ROLES = ['orchestrator', 'director', 'builder', 'reviewer', 'editor', 'scout', 'specialist', 'music', 'soundtrack', 'visual', 'slop'];
const writeSettings = (s) => fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {}
  return {concurrency: s.concurrency ?? 3, models: s.models ?? {}, customAgents: s.customAgents ?? [], disabledSkills: s.disabledSkills ?? [], rules: s.rules ?? {}, slopAuto: s.slopAuto !== false};
}
function applySettings() {
  if (!studio) return;
  const s = readSettings();
  studio.concurrency = s.concurrency;
  studio.disabledSkills = s.disabledSkills;
  studio.rules = s.rules;
  studio.slopAuto = s.slopAuto;
  for (const r of ROLES) if (s.models[r]) studio.models[r] = s.models[r];
}

const need = () => studio ?? (() => {
  throw new Error('Open a project first');
})();

// Scout in the Space (no project open) saves presets to the Library and files to library/notes
const spaceSaves = () => {
  const tools = saveTools({root: path.join(P.projectsRoot, 'library'), by: 'Scout', onSaved: (s) => send('library-changed', s)});
  return {mcpServers: {saves: createSdkMcpServer({name: 'saves', version: '1.0.0', tools})}, mcpTools: tools.map((t) => `mcp__saves__${t.name}`)};
};

// work fired from the UI runs through the project's queue (core/queue.mjs)
const clip = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 48) + (String(t ?? '').length > 48 ? '…' : '');
let suggestRun = null;
const agentJob = (label, run) => need().enqueue('agents', label, run, () => need().stopAll());
const importJob = (paths, opts) => {
  const list = Array.isArray(paths) ? paths : [];
  return need().enqueue('import', `Import ${list.length === 1 ? path.basename(String(list[0])) : `${list.length} files`}`, () => need().importMedia(list, opts));
};

const handlers = {
  'projects:list': () => P.listProjectInfo(),
  'project:reveal': (name) => P.listProjects().includes(name) && shell.showItemInFolder(path.join(P.projectsRoot, name, 'project.json')),
  'project:trash': async (name) => {
    if (!P.listProjects().includes(name)) throw new Error('No such project');
    const r = await dialog.showMessageBox(win, {type: 'warning', buttons: ['Move to Trash', 'Cancel'], defaultId: 1, cancelId: 1, message: `Move "${name}" to the Trash?`, detail: 'Its timeline, scenes, media copies and exports go to the Trash. You can put it back from there.'});
    if (r.response !== 0) return false;
    // the launcher may still hold the last-opened project in the background; release it first
    if (studio && path.basename(studio.dir) === name) {
      studio.close();
      studio.removeAllListeners();
      studio = null;
      await preview?.close();
      preview = null;
    }
    await shell.trashItem(path.join(P.projectsRoot, name));
    return true;
  },
  'project:open': async (name) => {
    studio?.close();
    studio?.removeAllListeners();
    await preview?.close();
    const dir = await P.openProject(name);
    studio = new Studio(dir, await readAuth());
    studio.higgsfield = await higgsfield();
    applySettings();
    for (const ev of ['project', 'agent', 'agents-cleared', 'scenes', 'plan', 'gesture', 'ask', 'queue', 'library-changed', 'canvas']) studio.on(ev, (d) => send(ev, d));
    // a question from an agent should reach the user even when Storyforge is in the background
    studio.on('ask', () => alive() && !win.isFocused() && (app.dock?.bounce('critical'), win.flashFrame(true)));
    preview = await P.startPreview(dir);
    return {name, dir, previewUrl: preview.url, ...studio.snapshot(), history: await P.history(dir), agents: studio.agentCards()};
  },
  op: (name, args) => need().op(name, args),
  undo: () => need().undo(),
  redo: () => need().redo(),
  'media:pick': async (opts) => {
    const r = await dialog.showOpenDialog(win, {properties: ['openFile', 'multiSelections'], filters: [{name: 'Media', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg']}]});
    return r.canceled ? {clips: [], media: []} : importJob(r.filePaths, opts);
  },
  'media:import': (paths, opts) => importJob(paths, opts),
  'media:remove': ({srcs, withClips} = {}) => need().removeMedia((Array.isArray(srcs) ? srcs : []).map(String), {withClips: !!withClips}),
  'clip:behind-text': ({id, text, subject} = {}) => need().enqueue('cutout', `Subject cut-out${text ? `: "${String(text).slice(0, 24)}"` : ''}`, () => need().subjectMatte(String(id), {subject: ['person', 'object', 'best'].includes(subject) ? subject : 'person', text: text ? {text: String(text).slice(0, 40)} : undefined})),
  'media:cutout': ({srcs, subject} = {}) => {
    const list = (Array.isArray(srcs) ? srcs : []).map(String);
    return need().enqueue('cutout', `Cut out ${list.length} image${list.length === 1 ? '' : 's'}`, async () => (await need().cutout(list, {subject: ['person', 'object', 'fast'].includes(subject) ? subject : 'person'})).filter((o) => o.width).map((o) => o.src));
  },
  'clip:freeze': (args) => need().freezeFrame(args ?? {}),
  'media:reveal': (src) => shell.showItemInFolder(need().mediaPath(src)),
  'media:open': (src) => shell.openPath(need().mediaPath(src)),
  'agent:plan': (args) => agentJob(`Director: plan "${clip(args?.brief)}"`, () => need().plan(args)),
  'agent:build': (args) => agentJob(`Build ${args?.plan?.shots?.length ?? ''} scenes`, () => need().build(args)),
  // a named @agent runs as the Editor with the saved persona; the UI only sends its name
  'agent:edit': ({agent, ...args}) => {
    const persona = agent ? readSettings().customAgents.find((a) => a.name === agent) : undefined;
    if (agent && !persona) throw new Error(`No agent @${agent}`);
    return agentJob(`${agent ? `@${agent}` : 'Editor'}: ${clip(args.instruction)}`, () => need().edit({...args, persona}));
  },
  // inline prompt completion (ghost text) when the local suggestions have nothing: a fast model, cancelled by the next keystroke
  'suggest:complete': async ({text, mode, context} = {}) => {
    const t = String(text ?? '');
    if (t.trim().length < 10 || t.length > 1500) return '';
    suggestRun?.abort();
    const abortController = (suggestRun = new AbortController());
    const system = 'You autocomplete prompts typed into an AI video editing app (agents that cut footage, add captions, music, transitions, motion graphics, voice-over). Continue the user\'s text naturally with the most useful next words, like an IDE inline completion. Reply with ONLY the continuation (2 to 14 words), no quotes, no explanation, never repeat what they typed. Start with a space if the next word needs one. If the text already reads complete, reply with nothing.';
    let out = '';
    try {
      for await (const e of runAgent({cwd: app.getPath('temp'), auth: await readAuth(), abortController, model: 'claude-haiku-5-5', system, tools: [], prompt: `Mode: ${mode}. ${String(context ?? '').slice(0, 600)}\n\nText so far:\n${t}`})) {
        if (e.type === 'text') out = e.text;
        if (e.type === 'error') return '';
      }
    } catch {
      return '';
    } finally {
      if (suggestRun === abortController) suggestRun = null;
    }
    out = out.replace(/^["']|["']$/g, '').replace(/\n[\s\S]*$/, '');
    if (!out.trim() || out.length > 120) return '';
    return /^[\s.,!?;:]/.test(out) || /\s$/.test(t) ? out : ` ${out}`;
  },
  // the music team on its own: research the soundtrack, find a free licensed track, lay it in
  'agent:soundtrack': ({brief, directions, commercial} = {}) => agentJob(`Soundtrack: ${clip(brief || 'find the right track')}`, () => need().soundtrack({task: String(brief || 'Research and lay in the right soundtrack for this video.'), directions: Array.isArray(directions) ? directions : [], commercial: commercial !== false})),
  // the Visual Director on its own: signature frame treatments across the current cut
  'agent:slop': ({note} = {}) => agentJob('Slop Killer', () => need().slopKill({reason: note?.trim() ? `the user asked: ${String(note).slice(0, 2000)}` : 'a manual check by the user'})),
  'agent:visual': ({brief, directions} = {}) => agentJob(`Visual Director: ${clip(brief || 'signature frames')}`, () => need().visualDirect({task: String(brief || 'Pick and apply the signature frames for this cut.'), directions: Array.isArray(directions) ? directions : []})),
  // the words inside a motion graphic, edited in place
  'scene:texts': (clipId) => need().sceneTexts(String(clipId)),
  'scene:set-texts': ({clipId, edits} = {}) => need().setSceneTexts(String(clipId), Array.isArray(edits) ? edits.slice(0, 50) : []),
  'agent:orchestrate': ({goal, directions, assets} = {}) => {
    if (!goal?.trim()) throw new Error('Describe the goal for the Orchestrator');
    // never cut a brief silently: scripts usually sit at the end of it
    if (goal.length > MAX_BRIEF) throw new Error(`The brief is ${goal.length.toLocaleString()} characters; the limit is ${MAX_BRIEF.toLocaleString()}`);
    return agentJob(`Orchestrator: ${clip(goal)}`, () => need().orchestrate({goal, directions: Array.isArray(directions) ? directions : [], assets: Array.isArray(assets) ? assets.map(String) : []}));
  },
  // a link, a file picked from disk, or a video already in the project's media (src)
  'agent:inspire': async ({url, note, pick, src} = {}) => {
    let file;
    if (src) file = need().mediaPath(String(src));
    else if (pick) {
      const r = await dialog.showOpenDialog(win, {title: 'Choose a reference video', properties: ['openFile'], filters: [{name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv']}]});
      if (r.canceled) return null;
      file = r.filePaths[0];
    } else if (!/^https?:\/\/\S+$/.test(url ?? '')) throw new Error('Give Scout a video link, or tag or attach a video');
    return need().enqueue('scout', `Scout: study ${file ? path.basename(file) : url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)}`, () => need().inspire({url: file ? undefined : url, file, note: typeof note === 'string' ? note.slice(0, 2000) : undefined}));
  },
  'library:remove-ref': (id) => removeReference(String(id)),
  'space:exports': () => Space.listExports(),
  'space:open': (p) => {
    const f = Space.insideProjects(p);
    if (!f) throw new Error('File not found');
    return shell.openPath(f);
  },
  'space:reveal': (p) => {
    const f = Space.insideProjects(p);
    if (f) shell.showItemInFolder(f);
  },
  'space:links': () => Space.listLinks(),
  // counts for the section tiles; cheap (no probing or thumbnails)
  // ---- fonts: the curated list by mood, and the user's own files ----
  'fonts:list': () => ({groups: FONT_GROUPS, user: P.listUserFonts().map((f) => {
    const file = path.join(P.userFontsDir(), f.file);
    const ext = path.extname(f.file).slice(1).toLowerCase();
    // a data URL so the Space can preview the font without a server (small files only)
    return {...f, preview: f.size < 3e6 ? `data:font/${ext === 'otf' ? 'otf' : ext === 'ttf' ? 'ttf' : ext};base64,${fs.readFileSync(file).toString('base64')}` : null};
  })}),
  'fonts:add': async () => {
    const r = await dialog.showOpenDialog(win, {title: 'Add fonts', properties: ['openFile', 'multiSelections'], filters: [{name: 'Fonts', extensions: ['ttf', 'otf', 'woff', 'woff2']}]});
    if (r.canceled) return [];
    const added = P.addUserFonts(r.filePaths);
    if (studio) (P.syncUserFonts(studio.dir), studio.emit('scenes'));
    return added;
  },
  'fonts:remove': (file) => {
    P.removeUserFont(file);
    if (studio) (P.syncUserFonts(studio.dir), studio.emit('scenes'));
  },
  'space:summary': () => {
    const lib = loadLibrary();
    const s = readSettings();
    return {
      videos: P.listProjects().reduce((n, p) => n + (fs.existsSync(path.join(P.projectsRoot, p, 'out')) ? fs.readdirSync(path.join(P.projectsRoot, p, 'out')).filter((f) => /\.(mp4|mov|webm|gif|mp3|wav)$/i.test(f)).length : 0), 0),
      inspiration: lib.filter((i) => i.source === 'reference').length + Space.listLinks().filter((l) => !l.refId).length,
      libraries: lib.length,
      skills: S.listSkills().length,
      fonts: FONTS.length + P.listUserFonts().length,
      agents: 7 + s.customAgents.length,
      actions: actionFacets().total,
    };
  },
  'space:save-link': (l) => Space.saveLink(l ?? {}),
  // the action directory: every step agents and you took, across projects
  'space:actions': ({project, agent, kind, q, before} = {}) => listActions({project: project || undefined, agent: agent || undefined, kind: kind || undefined, q: typeof q === 'string' ? q.slice(0, 200) : undefined, before: Number(before) || undefined, limit: 300}),
  'space:action-facets': () => actionFacets(),
  'space:remove-link': (id) => Space.removeLink(String(id)),
  // Scout from the Space: no project needed; frames are cached in the library folder
  'space:study': async ({url, pick, note} = {}) => {
    let file;
    if (pick) {
      const r = await dialog.showOpenDialog(win, {title: 'Choose a reference video', properties: ['openFile'], filters: [{name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv']}]});
      if (r.canceled) return null;
      file = r.filePaths[0];
    } else if (!/^https?:\/\/\S+$/.test(url ?? '')) throw new Error('Give Scout a video link or a file');
    const dir = path.join(P.projectsRoot, 'library', 'scout');
    fs.mkdirSync(dir, {recursive: true});
    const s = readSettings();
    const abortController = new AbortController();
    spaceRuns.add(abortController);
    const ref = await studyReference({dir, url: file ? undefined : url, file, note, common: {cwd: dir, auth: await readAuth(), abortController, model: s.models.scout ?? ROLE_MODELS.scout, rules: s.rules.scout, extra: S.skillOptions(s.disabledSkills, {role: 'scout', topic: note ?? ''})}, drive: drain, mcp: spaceSaves()}).finally(() => spaceRuns.delete(abortController));
    if (url) Space.markStudied(url, ref.id);
    logAction({project: null, agent: 'Scout', role: 'scout', kind: 'done', detail: `Studied ${url ?? path.basename(file)}: saved "${ref.title}"`});
    return ref;
  },
  'agents:save': (a) => {
    const agent = cleanAgent(a);
    const s = readSettings();
    s.customAgents = [...s.customAgents.filter((x) => x.name.toLowerCase() !== agent.name.toLowerCase()), agent].slice(0, 30);
    writeSettings(s);
    return agent;
  },
  // share agents as a JSON file: export all (or some), import merges by name
  'agents:export': async (names) => {
    const list = readSettings().customAgents.filter((a) => !Array.isArray(names) || !names.length || names.includes(a.name));
    if (!list.length) throw new Error('No agents to export');
    const r = await dialog.showSaveDialog(win, {title: 'Export agents', defaultPath: list.length === 1 ? `${list[0].name}.agents.json` : 'my-agents.agents.json', filters: [{name: 'Agents', extensions: ['json']}]});
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, JSON.stringify({storyforgeAgents: 1, agents: list}, null, 2));
    return {file: r.filePath, count: list.length};
  },
  'agents:import': async () => {
    const r = await dialog.showOpenDialog(win, {title: 'Import agents', properties: ['openFile'], filters: [{name: 'Agents', extensions: ['json']}]});
    if (r.canceled || !r.filePaths[0]) return null;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    } catch {
      throw new Error('That file is not an agents file');
    }
    const incoming = Array.isArray(raw) ? raw : Array.isArray(raw?.agents) ? raw.agents : [raw];
    const added = [], skipped = [];
    const s = readSettings();
    for (const a of incoming.slice(0, 30)) {
      try {
        // a model this app does not have falls back to the Editor's
        const agent = cleanAgent({...a, model: AVAILABLE_MODELS.includes(a?.model) ? a.model : s.models.editor ?? ROLE_MODELS.editor});
        s.customAgents = [...s.customAgents.filter((x) => x.name.toLowerCase() !== agent.name.toLowerCase()), agent];
        added.push(agent.name);
      } catch (e) {
        skipped.push(`${a?.name ?? '?'}: ${e.message}`);
      }
    }
    s.customAgents = s.customAgents.slice(-30);
    writeSettings(s);
    return {added, skipped};
  },
  'agents:personas': () => PERSONAS,
  'agents:rules': (role, text) => {
    if (!ROLES.includes(role)) throw new Error('Unknown agent');
    const s = readSettings();
    s.rules = {...s.rules, [role]: String(text ?? '').slice(0, 4000)};
    writeSettings(s);
    applySettings();
  },
  'agents:delete': (name) => {
    const s = readSettings();
    s.customAgents = s.customAgents.filter((a) => a.name !== name);
    writeSettings(s);
  },
  'skills:list': () => {
    const off = readSettings().disabledSkills;
    return S.listSkillsWithRoles().map((k) => ({...k, enabled: !off.includes(k.id)}));
  },
  'skills:toggle': (id, on) => {
    const s = readSettings();
    s.disabledSkills = on ? s.disabledSkills.filter((x) => x !== id) : [...new Set([...s.disabledSkills, String(id)])];
    writeSettings(s);
    applySettings();
  },
  'skills:add-folder': async () => {
    const r = await dialog.showOpenDialog(win, {title: 'Choose a skill folder (it contains SKILL.md)', properties: ['openDirectory']});
    return r.canceled ? [] : [S.addSkillFolder(r.filePaths[0])];
  },
  'skills:add-repo': (url) => S.addSkillRepo(String(url)),
  'skills:remove': (id) => {
    if (!String(id).startsWith(`${S.PLUGIN}:`)) throw new Error('Built-in skills can be switched off but not removed');
    S.removeSkill(String(id).slice(S.PLUGIN.length + 1));
  },
  // Stop all also drops agent runs still waiting in the queue
  'agent:stop': () => (need().queue.cancelQueued('agents'), need().stopAll()),
  // Run again / Continue go through the agents lane like any other run
  'agent:retry': (arg) => {
    const {id, mode} = typeof arg === 'string' ? {id: arg, mode: 'again'} : arg ?? {};
    const s = need();
    const a = s.agents.get(String(id));
    const m = mode === 'continue' ? 'continue' : 'again';
    s.markQueued(String(id), m);
    return agentJob(`${m === 'continue' ? 'Continue' : 'Run again'}: ${a?.name ?? 'agent'}`, () => s.retry(String(id), {mode: m})).finally(() => s.unqueue(String(id)));
  },
  'agent:answer': ({id, text} = {}) => need().answer(String(id), text),
  'agent:message': ({agentId, text} = {}) => need().message(String(agentId), text),
  'agent:log': (id) => need().agentLog(String(id)),
  'agents:clear': () => need().clearFinished(),
  'agents:remove': (id) => need().removeAgent(String(id)),
  'agent:stop-one': (id) => need().stopAgent(String(id)),
  // marks the running export job cancelled too, so its late progress events are dropped
  // strip any video or audio file of its metadata; saved next to it as <name>-clean.<ext>
  'media:clean': async () => {
    const r = await dialog.showOpenDialog(win, {title: 'Choose videos to clean', properties: ['openFile', 'multiSelections'], filters: [{name: 'Video and audio', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mp3', 'wav', 'm4a']}]});
    if (r.canceled) return [];
    const out = [];
    for (const f of r.filePaths) {
      const ext = path.extname(f);
      out.push(await cleanMetadata(f, {out: path.join(path.dirname(f), `${path.basename(f, ext)}-clean${ext}`)}));
    }
    if (out.length) shell.showItemInFolder(out[0]);
    return out;
  },
  'export:stop': () => {
    const s = need();
    const job = s.queue.jobs.find((j) => j.lane === 'export' && j.status === 'running');
    if (!job || !s.queue.cancel(job.id)) s.stopExport();
  },
  export: ({format, scale, quality} = {}) => {
    const s = need();
    return s.enqueue('export', `Export ${FORMATS[format]?.label ?? format ?? 'video'}${Number(scale) > 1 ? ` ${scale}×` : ''}`, async (job) => {
      // every export reports its end, whoever started it, so the progress card never waits on a promise it does not own
      try {
        const out = await s.export((p) => job.status === 'running' && !job.cancelled && (job.setProgress(p.progress), send('export:progress', {...p, job: job.id})), {format, scale: Number(scale) || 1, quality});
        send('export:end', {job: job.id, out});
        return out;
      } catch (e) {
        send('export:end', {job: job.id, error: String(e?.message ?? e)});
        throw e;
      }
    }, () => s.stopExport());
  },
  'window:fullscreen': () => !!win?.isFullScreen(),
  // ---- Canvas ----
  'canvas:meta': () => ({types: CV.NODE_TYPES, tools: CV.CANVAS_TOOLS, grades: GRADES, moods: MOOD_NAMES, captionStyles: ['pop', 'karaoke', 'boxed', 'stack', 'minimal'], cutStyles: ['energetic', 'smooth', 'minimal'], agents: readSettings().customAgents.map((a) => a.name)}),
  'canvas:list': () => CV.listCanvases(need().dir),
  'canvas:get': (id) => ({...CV.readCanvas(need().dir, String(id)), run: need().canvasState(String(id))}),
  'canvas:save': (g) => CV.saveCanvas(need().dir, g),
  'canvas:delete': (id) => CV.deleteCanvas(need().dir, String(id)),
  'canvas:run': ({graph, from} = {}) => {
    const s = need();
    const g = CV.saveCanvas(s.dir, graph);
    return agentJob(`Canvas: ${g.title}${from ? ' (from a step)' : ''}`, () => s.runCanvas(g, {from: from ? String(from) : undefined, personas: readSettings().customAgents, onExport: (p) => send('export:progress', p)}));
  },
  'canvas:state': (id) => need().canvasState(String(id)),
  'canvas:templates': () => CV.listTemplates(path.join(here, '..', 'presets', 'pipelines.json'), path.join(P.projectsRoot, 'library', 'pipelines')),
  'canvas:save-template': (g) => CV.saveTemplate(path.join(P.projectsRoot, 'library', 'pipelines'), g),
  'canvas:delete-template': (id) => CV.deleteTemplate(path.join(P.projectsRoot, 'library', 'pipelines'), String(id)),
  // an agent lays out a pipeline from a plain-language goal; nothing runs until the user presses Run
  'canvas:draft': async ({goal} = {}) => {
    if (!goal?.trim()) throw new Error('Describe what the pipeline should make');
    const s = readSettings();
    const media = studio ? studio.project.media.map((m) => `${m.src} (${m.type}${m.duration ? `, ${m.duration.toFixed(1)}s` : ''})`).join('\n') : '';
    const system = `You design video production pipelines for Storyforge as node graphs. Steps:
- brief: the user's words (text). media: footage/images/audio from the bin. reference: a video link. style: a saved style by title.
- orchestrator: runs the whole team for a goal. director: plans a shot list from a brief. build: builds the planned scenes (must follow a director). editor: cuts and changes the timeline. agent: one of the user's saved agents (name). specialist: a one-off expert (name, expertise, prompt). scout: studies a reference link into a style (follows a reference).
- tool (direct, no agent): ${Object.entries(CV.CANVAS_TOOLS).map(([k, v]) => `${k} (${v.label})`).join(', ')}.
- approve: pauses and asks the user before going on. export: renders the video (last step).
Rules: wires go from earlier to later steps, never in a loop. Mark the inputs the user changes each time with slot true. Give every agent step a concrete prompt. Prefer 4-9 steps. Use tools for mechanical work (silences, captions, music) instead of agents. Put one approve step before expensive or final steps when it helps. The user's saved agents: ${s.customAgents.map((a) => a.name).join(', ') || 'none'}.`;
    let out;
    for await (const e of runAgent({cwd: P.projectsRoot, auth: await readAuth(), system, tools: [], model: 'claude-sonnet-5-5', schema: CV.DRAFT_SCHEMA, prompt: `Goal:\n${goal.slice(0, 4000)}${media ? `\n\nMedia in the project:\n${media}` : ''}`})) {
      if (e.type === 'done') out = e.output;
      if (e.type === 'error') throw new Error(e.text);
    }
    if (!out) throw new Error('The draft came back empty');
    return CV.layout(out);
  },
  'queue:list': () => (studio ? studio.queue.list() : []),
  'queue:cancel': (id) => need().queue.cancel(String(id)),
  'queue:cancel-queued': () => need().queue.cancelQueued(),
  'queue:clear': () => need().queue.clearFinished(),
  'export:formats': () => ({formats: Object.fromEntries(Object.entries(FORMATS).map(([k, f]) => [k, {label: f.label, note: f.note, audio: !!f.audio, quality: !!f.crf}])), scales: SCALES}),
  reveal: (p) => shell.showItemInFolder(p),
  history: (opts) => P.history(need().dir, opts ?? {}),
  'history:files': (sha) => P.versionFiles(need().dir, String(sha)),
  restore: (sha) => need().restore(sha),
  'library:get': () => {
    const items = loadLibrary();
    // first time per session: fill in missing preview-frame thumbnails in the background
    if (!thumbsStarted) {
      thumbsStarted = true;
      ensureThumbs(items.filter((i) => i.source === 'prompt-motion'), (args) => P.ff('ffmpeg', args, {timeout: 30000}), (t) => send('library:thumb', t)).catch(() => {});
    }
    return items;
  },
  'library:sync': async () => {
    const n = await syncLibrary({onProgress: (p) => send('library:progress', p)});
    thumbsStarted = false; // new entries need thumbnails
    return n;
  },
  'auth:get': () => {
    const a = readAuthFile();
    return {mode: a.mode ?? 'local', hasSecret: !!a.secret};
  },
  'auth:set': (a) => writeAuth(a),
  'auth:test': async () => {
    for await (const e of ping({auth: await readAuth()})) {
      if (e.type === 'done') return {ok: true};
      if (e.type === 'error') return {ok: false, error: e.text};
    }
    return {ok: false, error: 'No response'};
  },
  'settings:get': () => {
    const s = readSettings();
    return {...s, models: {...ROLE_MODELS, ...s.models}, available: AVAILABLE_MODELS};
  },
  'settings:set': ({concurrency, models, slopAuto} = {}) => {
    const s = readSettings();
    if (typeof slopAuto === 'boolean') s.slopAuto = slopAuto;
    if (Number.isInteger(concurrency)) s.concurrency = Math.min(8, Math.max(1, concurrency));
    if (models && typeof models === 'object') for (const r of ROLES) if (AVAILABLE_MODELS.includes(models[r])) s.models[r] = models[r];
    writeSettings(s);
    applySettings();
    return s;
  },
  'open:external': (url) => /^https:\/\//.test(url) && shell.openExternal(url),
  'usage:summary': (days) => usageSummary({days: Number(days) || 7}),
  'higgsfield:status': async () => (await higgsfield()).status(),
  'higgsfield:connect': async () => {
    const hf = await higgsfield();
    const s = await hf.login();
    await dumpHiggsfieldTools();
    logAction({agent: 'You', kind: 'note', detail: `Connected Higgsfield (${s.tools.length} tools${s.credits != null ? `, ${s.credits} credits` : ''})`});
    return s;
  },
  'higgsfield:refresh': async () => {
    const hf = await higgsfield();
    const s = await hf.refresh();
    await dumpHiggsfieldTools();
    return s;
  },
  'higgsfield:disconnect': async () => (await higgsfield()).logout(),
};

for (const [ch, fn] of Object.entries(handlers))
  ipcMain.handle(ch, (_e, ...args) => {
    if (quitting) throw new Error('Storyforge is quitting');
    const job = Promise.resolve().then(() => fn(...args));
    inflight.add(job);
    job.finally(() => inflight.delete(job)).catch(() => {});
    return job;
  });

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1200,
    minHeight: 760,
    backgroundColor: '#0e0f13',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: {x: 14, y: 15}, // centred in the 44px top bar
    show: !process.env.VS_HIDDEN, // VS_HIDDEN=1: offscreen window for automated UI checks
    paintWhenInitiallyHidden: true,
    // hidden windows (automated checks, demo recording) must keep animating
    webPreferences: {preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: !process.env.VS_HIDDEN},
  });
  if (process.env.VITE_DEV_URL) win.loadURL(process.env.VITE_DEV_URL);
  else win.loadFile(path.join(here, '..', 'dist', 'index.html'));
  // closing the window quits the app; keep the window object alive (hidden) until shutdown is done
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    app.quit();
  });
  win.on('closed', () => (win = null));
  // the top bar keeps room for the window buttons only while they are shown (not in full screen)
  win.on('enter-full-screen', () => send('window:fullscreen', true));
  win.on('leave-full-screen', () => send('window:fullscreen', false));
  win.webContents.setWindowOpenHandler(({url}) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return {action: 'deny'};
  });
});

// ---- quitting: stop every agent, render and helper process before the app goes away ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Our own child processes (Claude Code agents, ffmpeg, Remotion's headless Chrome, yt-dlp, say),
// found by walking the process tree. Electron's own helpers exit with the app and are left alone.
function descendants() {
  try {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], {encoding: 'utf8'}).trim().split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({pid: +m[1], ppid: +m[2], comm: m[3]}));
    const out = [];
    const walk = (pid) => rows.filter((r) => r.ppid === pid).forEach((r) => (out.push(r), walk(r.pid)));
    walk(process.pid);
    return out.filter((r) => !/Helper|crashpad/i.test(r.comm)).map((r) => r.pid);
  } catch {
    return [];
  }
}
const signal = (pids, sig) => pids.forEach((pid) => {
  try {
    process.kill(pid, sig);
  } catch {}
});

async function shutdown() {
  // 1. ask everything to stop: agents (their Claude Code processes abort), exports, Scout runs from the Space
  studio?.close();
  for (const c of spaceRuns) c.abort();
  // 2. give running jobs a moment to unwind and write their last state
  await Promise.race([Promise.allSettled([...inflight]), sleep(5000)]);
  // 3. save the timeline as a version so nothing done before quitting is lost
  if (studio) await P.commit(studio.dir, 'Quit').catch(() => {});
  studio?.removeAllListeners();
  await Promise.race([preview?.close(), sleep(2000)]).catch(() => {});
  // 4. anything still alive gets TERM, then KILL. Keep sweeping: a renderer may launch a fresh
  //    browser when its old one dies, and that one must not outlive the app either.
  for (let round = 0, quiet = 0; round < 40 && quiet < 3; round++) {
    const left = descendants();
    if (!left.length) {
      quiet++;
      await sleep(100);
      continue;
    }
    quiet = 0;
    signal(left, round < 10 ? 'SIGTERM' : 'SIGKILL');
    await sleep(150);
  }
  signal(descendants(), 'SIGKILL');
}

app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  if (alive()) win.hide();
  shutdown().catch((err) => console.error('Shutdown:', err)).finally(() => app.exit(0));
});
app.on('window-all-closed', () => app.quit());
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => app.quit());
// a stray error from a stopping agent or render must never pop Electron's crash dialog
process.on('uncaughtException', (err) => console.error('Uncaught:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
