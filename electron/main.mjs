import {app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, safeStorage, session, shell} from 'electron';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {cleanMetadata} from '../core/clean.mjs';
import {FONTS, FONT_GROUPS} from '../core/fonts.mjs';
import {fileURLToPath} from 'node:url';
import {Studio, ROLE_MODELS} from '../core/studio.mjs';
import * as P from '../core/project.mjs';
import {ping, AVAILABLE_MODELS, PERSONAS, setFablePlan} from '../core/agent.mjs';
import {MODEL_MAP, TASK_MODELS, MAP_VERSION, savedModels, upgradeModel} from '../core/models.mjs';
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
import {Epidemic} from '../core/epidemic.mjs';
import {startPreview} from '../core/preview.mjs';
import * as M from '../core/migrate.mjs';
import {ensureStrip} from '../core/strips.mjs';
import {makingOf, savePlaybook} from '../core/makingof.mjs';
import {Earshot} from '../core/earshot.mjs';
import * as TB from '../core/taste.mjs';
import * as AD from '../core/addons.mjs';

// The Mac must not fall asleep while agents or renders are working: an idle sleep on battery freezes the whole
// session (cut-outs, renders and the model's replies) until someone opens the lid again. The screen may still dim.
let awake = null;
setInterval(() => {
  let busy = false;
  try {
    // a run that is waiting for the user's answer is not working: the Mac may sleep until they are back
    const all = [...(studio?.agents?.values() ?? [])];
    busy = !!studio && ((all.some((a) => a.status === 'running') && !all.some((a) => a.question)) || (studio.queue?.jobs ?? []).some((j) => j.status === 'running'));
  } catch {}
  if (busy && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!busy && awake != null) (powerSaveBlocker.stop(awake), (awake = null));
}, 5000);
// one local Earshot process for the whole app (its listening models load once)
const earshot = new Earshot();

const here = path.dirname(fileURLToPath(import.meta.url));
// GUI apps on macOS don't get the shell PATH; agents, git and ffmpeg need it.
process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':');
// A packaged app starts in "/" (read-only). Renders keep scratch files relative to the working folder,
// so work from a folder in userData instead.
if (app.isPackaged) {
  const work = path.join(app.getPath('userData'), 'render');
  fs.mkdirSync(work, {recursive: true});
  process.chdir(work);
}

let win;
let studio;
let preview;
let thumbsStarted = false;
let tasteRun = null;
let addonRun = null;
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
// ---- Epidemic Sound: an MCP Server API key (Epidemic allows OAuth only for a fixed list of clients), encrypted the same way ----
const esFile = () => path.join(app.getPath('userData'), 'epidemic.json');
let esReady = null;
function epidemic() {
  return (esReady ??= (async () => {
    let data = null;
    if (fs.existsSync(esFile())) {
      try {
        data = JSON.parse((await safeStorage.decryptStringAsync(Buffer.from(fs.readFileSync(esFile(), 'utf8'), 'base64'))).result);
      } catch {}
    }
    const store = {
      load: () => data,
      save: (d) => {
        data = d;
        if (!d) return fs.rmSync(esFile(), {force: true});
        safeStorage.encryptStringAsync(JSON.stringify(d)).then((b) => fs.writeFileSync(esFile(), b.toString('base64'), {mode: 0o600})).catch((err) => logAction({agent: 'Epidemic Sound', kind: 'error', detail: `Could not save the key: ${err.message}`}));
      },
    };
    const es = new Epidemic({store});
    if (es.connected) es.refresh().catch(() => {});
    return es;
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
  if (['director', 'editor', 'scout', 'builder', 'reviewer', 'orchestrator', 'specialist', 'music', 'soundtrack', 'visual', 'slop', 'library', 'librarian'].includes(name.toLowerCase())) throw new Error(`@${name} is a built-in agent`);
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
  // saved choices are read with the routing map they were made under (core/models.mjs)
  const models = savedModels(s);
  return {concurrency: s.concurrency ?? 5, models, modelMap: MAP_VERSION, fablePlan: s.fablePlan === true, customAgents: (s.customAgents ?? []).map((a) => ({...a, model: upgradeModel(a.model, s.modelMap)})), disabledSkills: s.disabledSkills ?? [], rules: s.rules ?? {}, slopAuto: s.slopAuto !== false, stepByStep: s.stepByStep === true};
}
function applySettings() {
  const s = readSettings();
  setFablePlan(s.fablePlan);
  if (!studio) return;
  studio.concurrency = s.concurrency;
  studio.disabledSkills = s.disabledSkills;
  studio.rules = s.rules;
  studio.slopAuto = s.slopAuto;
  studio.stepByStep = s.stepByStep;
  for (const r of ROLES) studio.models[r] = s.models[r] ?? ROLE_MODELS[r];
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
    // coming back to the project that is still open (agents may still be working): reuse it; tearing the studio
    // down under running agents is what froze the window
    if (studio && preview && !studio.closed && path.basename(studio.dir) === name) {
      return {name, dir: studio.dir, previewUrl: preview.url, ...studio.snapshot(), history: await P.history(studio.dir), agents: studio.agentCards(), pendingConversion: studio.pendingConversion()};
    }
    studio?.close();
    studio?.removeAllListeners();
    await preview?.close();
    const dir = await P.openProject(name);
    // projects from before HyperFrames: old scenes move to legacy/scenes, the old renderer's files go
    await M.prepare(dir);
    studio = new Studio(dir, await readAuth());
    studio.higgsfield = await higgsfield();
    studio.epidemic = await epidemic();
    studio.earshot = earshot;
    applySettings();
    for (const ev of ['project', 'agent', 'agents-cleared', 'scenes', 'plan', 'gesture', 'ask', 'queue', 'library-changed', 'canvas', 'story', 'clock']) studio.on(ev, (d) => send(ev, d));
    // a question from an agent should reach the user even when Storyforge is in the background
    studio.on('ask', () => alive() && !win.isFocused() && (app.dock?.bounce('critical'), win.flashFrame(true)));
    preview = await startPreview(dir, {getProject: () => studio.project});
    return {name, dir, previewUrl: preview.url, ...studio.snapshot(), history: await P.history(dir), agents: studio.agentCards(), pendingConversion: studio.pendingConversion()};
  },
  'project:pending': () => need().pendingConversion(),
  'scene:edit': (scene, id, patch) => need().editSceneElement(scene, id, patch),
  'scene:anim': (scene, edits) => need().setSceneAnimation(scene, edits),
  'scene:vars': (clipId) => need().sceneVars(clipId),
  'media:strip': (src) => ensureStrip(need().dir, src),
  'makingof:get': () => makingOf(need().dir),
  'makingof:save': (pb) => savePlaybook(need().dir, pb),
  'project:convert': () => need().convertScenes(),
  op: (name, args) => need().op(name, args),
  undo: () => need().undo(),
  redo: () => need().redo(),
  'media:pick': async (opts) => {
    const r = await dialog.showOpenDialog(win, {properties: ['openFile', 'multiSelections'], filters: [{name: 'Media', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg']}]});
    return r.canceled ? {clips: [], media: []} : importJob(r.filePaths, opts);
  },
  'media:import': (paths, opts) => importJob(paths, opts),
  // reference images for a prompt: picked, dropped (paths) or pasted (bytes); agents see them, the video doesn't use them
  'attach:add': async ({paths, data, pick} = {}) => {
    let list = Array.isArray(paths) ? paths.map(String) : [];
    if (pick) {
      const r = await dialog.showOpenDialog(win, {title: 'Attach reference images', properties: ['openFile', 'multiSelections'], filters: [{name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'heif', 'avif', 'tiff', 'bmp']}]});
      if (r.canceled) return [];
      list = r.filePaths;
    }
    return need().attach({paths: list, data: Array.isArray(data) ? data : []});
  },
  'attach:use': (src) => need().attachToBin(String(src)),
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
      for await (const e of runAgent({cwd: app.getPath('temp'), auth: await readAuth(), abortController, model: TASK_MODELS.writing.model, system, tools: [], prompt: `Mode: ${mode}. ${String(context ?? '').slice(0, 600)}\n\nText so far:\n${t}`})) {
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
  // @library: search the whole library; with words like use/build/reuse it also puts its picks on the timeline
  'agent:library': ({brief} = {}) => agentJob(`Librarian: ${clip(brief || 'library direction')}`, () => need().askLibrarian({brief: String(brief || 'Find direction and inspiration in the library for this video.'), apply: /\b(use|apply|build|make|add|reuse|put|place|insert)\b/i.test(String(brief ?? ''))})),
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
      taste: TB.readCards().length,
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
  // ---- the Taste Base: reference reels studied into story + craft cards ----
  // whole cards (the detail view draws the beats on a time line) plus the still as a data URL
  'taste:list': () => TB.readCards().sort((a, b) => b.addedAt - a.addedAt).map((c) => {
    const thumb = path.join(TB.tasteDir(), 'thumbs', `${c.id}.jpg`);
    return {...c, tier: c.tier ?? null, poster: fs.existsSync(thumb) ? `data:image/jpeg;base64,${fs.readFileSync(thumb).toString('base64')}` : null};
  }),
  'taste:failed': () => {
    try {
      return Object.values(JSON.parse(fs.readFileSync(path.join(TB.tasteDir(), 'cards', '_failed.json'), 'utf8')));
    } catch {
      return [];
    }
  },
  'taste:stop': () => (tasteRun?.abort(), true),
  // a reel's beat screenshots, loaded when its pop-up opens
  'taste:frames': (id) => (TB.readCard(String(id))?.frames ?? []).map((f) => {
    const file = TB.frameFile(String(id), f.file);
    return fs.existsSync(file) ? {at: f.at, label: f.label, src: `data:image/jpeg;base64,${fs.readFileSync(file).toString('base64')}`} : null;
  }).filter(Boolean),
  'taste:targets': (niche) => TB.nicheTargets(TB.readCards(), niche || undefined),
  'taste:tier': ({id, tier} = {}) => TB.compact(TB.setTier(String(id), tier ?? null)),
  'taste:remove': (id) => TB.removeCard(String(id)),
  // ---- the workshop: moves found in the reels, and the add-ons the Toolsmith built from them ----
  'addons:list': () => {
    const img = (f) => (fs.existsSync(f) ? `data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}` : null);
    const cards = TB.readCards();
    const addons = AD.readAddons();
    return {
      busy: !!addonRun,
      addons: addons.map((a) => ({...a, previews: a.previews.map((p) => img(AD.previewFile(a.name, p))).filter(Boolean), reference: a.reference ? img(AD.previewFile(a.name, a.reference)) : null})),
      gaps: AD.openGaps(cards, addons).slice(0, 40).map((g) => {
        const card = cards.find((c) => c.title === g.reel);
        const m = card?.moves?.find((x) => x.at === g.at && x.name === g.name);
        return {key: AD.gapKey(g), reel: g.reel, at: g.at, kind: g.kind, name: g.name, what: g.what, gap: g.gap, signature: !!m?.signature, strip: m?.strip ? img(TB.stripFile(card.id, m.strip)) : null};
      }),
      moves: cards.reduce((n, c) => n + (c.moves?.length ?? 0), 0),
      studied: cards.filter((c) => c.moves?.length).length, reels: TB.reelsOf(cards).length,
    };
  },
  'addons:remove': (name) => AD.removeAddon(String(name)),
  'addons:stop': () => (addonRun?.abort(), true),
  // build one gap (by key), a move described in words, or the most wanted open gaps
  'addons:build': async ({key, name, what, top} = {}) => {
    if (addonRun) throw new Error('The workshop is already building: wait for it or stop it');
    const s = readSettings();
    const abortController = new AbortController();
    addonRun = abortController;
    const auth = await readAuth();
    const model = s.models.builder ?? ROLE_MODELS.builder;
    const onEvent = (e) => send('addons', e);
    let job;
    if (key || what) {
      const cards = TB.readCards();
      const g = key ? AD.openGaps(cards).find((x) => AD.gapKey(x) === key) : null;
      if (key && !g) throw ((addonRun = null), new Error('That move is no longer in the list'));
      const card = g && cards.find((c) => c.title === g.reel);
      const m = card?.moves?.find((x) => x.at === g.at && x.name === g.name);
      const move = g ? {...g, ...(m ?? {}), reel: g.reel, strip: m?.strip ? TB.stripFile(card.id, m.strip) : null} : {name: String(name || what).slice(0, 60), what: String(what)};
      onEvent({type: 'start', name: move.name});
      job = AD.buildAddon({move, auth, model, abortController, say: (text) => onEvent({type: 'step', name: move.name, text})}).then((a) => (onEvent({type: 'done', name: a.name, title: a.title}), {built: [a.name], failed: []}), (err) => (onEvent({type: 'error', name: move.name, text: err.message}), {built: [], failed: [{name: move.name, error: err.message}]}));
    } else job = AD.buildFromGaps({limit: Math.max(1, Math.min(5, top ?? 3)), auth, model, onEvent, abortController});
    logAction({project: null, agent: 'Toolsmith', role: 'builder', kind: 'note', detail: key || what ? 'Building an add-on' : 'Building add-ons for the most wanted moves'});
    job.then((r) => (send('addons', {type: 'finished', ...r}), logAction({project: null, agent: 'Toolsmith', role: 'builder', kind: 'done', detail: `Built ${r.built.length} add-on${r.built.length === 1 ? '' : 's'}${r.failed.length ? `, ${r.failed.length} failed` : ''}`})))
      .catch((err) => send('addons', {type: 'error', text: err.message}))
      .finally(() => (addonRun = null));
    return {started: true};
  },
  // links pasted, or a file (Instagram's data export JSON/HTML, a list): every reel link in it is studied in turn
  'taste:ingest': async ({text, pick, tier, note, cookies} = {}) => {
    if (tasteRun) throw new Error('Reels are already being studied: wait for that batch or stop it');
    let body = String(text ?? '');
    if (pick) {
      const r = await dialog.showOpenDialog(win, {title: 'Choose your Instagram export or a list of links', properties: ['openFile', 'multiSelections'], filters: [{name: 'Links', extensions: ['json', 'html', 'txt', 'csv', 'md']}]});
      if (r.canceled) return null;
      body += r.filePaths.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    }
    const urls = TB.parseLinks(body);
    if (!urls.length) throw new Error('No Instagram, TikTok or YouTube Shorts links found');
    const s = readSettings();
    const abortController = new AbortController();
    spaceRuns.add(abortController);
    tasteRun = abortController;
    logAction({project: null, agent: 'Taste Base', role: 'scout', kind: 'note', detail: `Studying ${urls.length} reels`});
    TB.ingest(urls, {tier: tier ?? null, note, auth: await readAuth(), model: s.models.scout ?? ROLE_MODELS.scout, abortController, cookiesFrom: cookies || undefined, onEvent: (e) => send('taste', e)})
      .then(async (r) => {
        send('taste', {type: 'finished', ...r});
        logAction({project: null, agent: 'Taste Base', role: 'scout', kind: 'done', detail: `Studied ${r.studied.length}, skipped ${r.skipped}, failed ${r.failed.length}`});
        // new reels may show moves the studio cannot make: the Toolsmith builds the most wanted ones right away
        if (r.studied.length && !addonRun && readSettings().autoAddons !== false && AD.openGaps().some((g) => g.weight >= 2)) {
          const ac = new AbortController();
          addonRun = ac;
          AD.buildFromGaps({limit: 2, auth: await readAuth(), model: s.models.builder ?? ROLE_MODELS.builder, abortController: ac, onEvent: (e) => send('addons', e)})
            .then((b) => send('addons', {type: 'finished', ...b}), (err) => send('addons', {type: 'error', text: err.message}))
            .finally(() => (addonRun = null));
        }
      })
      .catch((err) => send('taste', {type: 'error', text: err.message}))
      .finally(() => (spaceRuns.delete(abortController), (tasteRun = null)));
    return {queued: urls.length};
  },
  // style references: screenshots of fonts, text treatments and effects (picked, dropped or pasted)
  'taste:add-images': async ({paths, data, pick, tier, note} = {}) => {
    if (tasteRun) throw new Error('The Taste Base is already studying: wait for that batch or stop it');
    let list = Array.isArray(paths) ? paths.map(String) : [];
    if (pick) {
      const r = await dialog.showOpenDialog(win, {title: 'Add style references', properties: ['openFile', 'multiSelections'], filters: [{name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'heif', 'avif', 'tiff', 'bmp']}]});
      if (r.canceled) return null;
      list = r.filePaths;
    }
    const items = list.map((f) => ({file: f, name: path.basename(f)}));
    const inbox = path.join(TB.tasteDir(), 'work', 'inbox');
    for (const [i, d] of (Array.isArray(data) ? data : []).slice(0, 40).entries()) {
      const buf = Buffer.from(String(d?.base64 ?? ''), 'base64');
      if (!buf.length || buf.length > 25e6) continue;
      fs.mkdirSync(inbox, {recursive: true});
      const ext = /png/.test(d.type ?? '') ? '.png' : /webp/.test(d.type ?? '') ? '.webp' : '.jpg';
      const f = path.join(inbox, `pasted-${Date.now()}-${i}${ext}`);
      fs.writeFileSync(f, buf);
      items.push({file: f, name: d.name || 'Pasted image'});
    }
    if (!items.length) throw new Error('No images to add');
    const s = readSettings();
    const abortController = new AbortController();
    spaceRuns.add(abortController);
    tasteRun = abortController;
    TB.ingestImages(items.slice(0, 40), {tier: tier ?? null, note, auth: await readAuth(), model: s.models.scout ?? ROLE_MODELS.scout, abortController, onEvent: (e) => send('taste', e)})
      .then((r) => send('taste', {type: 'finished', ...r}))
      .catch((err) => send('taste', {type: 'error', text: err.message}))
      .finally(() => (spaceRuns.delete(abortController), (tasteRun = null), fs.rmSync(inbox, {recursive: true, force: true})));
    return {queued: Math.min(40, items.length)};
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
  'agent:message': ({agentId, text} = {}) => (need().message(String(agentId), text), true),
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
  export: ({format, scale, quality, motionBlur} = {}) => {
    const s = need();
    return s.enqueue('export', `Export ${FORMATS[format]?.label ?? format ?? 'video'}${Number(scale) > 1 ? ` ${scale}×` : ''}`, async (job) => {
      // every export reports its end, whoever started it, so the progress card never waits on a promise it does not own
      try {
        const out = await s.export((p) => job.status === 'running' && !job.cancelled && (job.setProgress(p.progress), send('export:progress', {...p, job: job.id})), {format, scale: Number(scale) || 1, quality, motionBlur: !!motionBlur});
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
    for await (const e of runAgent({cwd: P.projectsRoot, auth: await readAuth(), system, tools: [], model: TASK_MODELS.draft.model, schema: CV.DRAFT_SCHEMA, prompt: `Goal:\n${goal.slice(0, 4000)}${media ? `\n\nMedia in the project:\n${media}` : ''}`})) {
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
  'export:formats': () => ({formats: Object.fromEntries(Object.entries(FORMATS).map(([k, f]) => [k, {label: f.label, note: f.note, audio: !!f.audio, quality: !!f.crf || !!f.hevc}])), scales: SCALES}),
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
  'job:clock': () => studio?.iter?.face() ?? null,
  'settings:get': () => {
    const s = readSettings();
    return {...s, models: {...ROLE_MODELS, ...s.models}, available: AVAILABLE_MODELS, recommended: MODEL_MAP, tasks: TASK_MODELS};
  },
  'settings:set': ({concurrency, models, slopAuto, fablePlan, stepByStep} = {}) => {
    const s = readSettings();
    if (typeof slopAuto === 'boolean') s.slopAuto = slopAuto;
    if (typeof fablePlan === 'boolean') s.fablePlan = fablePlan;
    if (typeof stepByStep === 'boolean') s.stepByStep = stepByStep;
    if (Number.isInteger(concurrency)) s.concurrency = Math.min(8, Math.max(1, concurrency));
    // only real choices are saved; a role left on the recommended model follows the map when it changes
    if (models && typeof models === 'object') for (const r of ROLES) if (AVAILABLE_MODELS.includes(models[r])) models[r] === ROLE_MODELS[r] ? delete s.models[r] : (s.models[r] = models[r]);
    writeSettings(s);
    applySettings();
    return s;
  },
  'open:external': (url) => /^https:\/\//.test(url) && shell.openExternal(url),
  'usage:summary': (days) => usageSummary({days: Number(days) || 7}),
  'earshot:status': async () => earshot.status(),
  'epidemic:status': async () => (await epidemic()).status(),
  'epidemic:connect': async (key) => (await epidemic()).login(key),
  'epidemic:refresh': async () => (await epidemic()).refresh(),
  'epidemic:disconnect': async () => (await epidemic()).logout(),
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
  // HyperFrames packages must never report usage: block their analytics hosts for every page the app opens
  session.defaultSession.webRequest.onBeforeRequest({urls: ['*://*.posthog.com/*', '*://*.heygen.com/*', '*://*.hyperframes.dev/*']}, (_d, cb) => cb({cancel: true}));
  applySettings();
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

// Our own child processes (Claude Code agents, ffmpeg, the render engine's headless Chrome, yt-dlp, say),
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
  earshot.close();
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
  // also for a second quit while the first is still saving: letting that one through ended the app halfway through
  // the save. shutdown() ends it itself, with app.exit, which does not come through here.
  e.preventDefault();
  if (quitting) return;
  quitting = true;
  if (alive()) win.hide();
  shutdown().catch((err) => console.error('Shutdown:', err)).finally(() => app.exit(0));
});
app.on('window-all-closed', () => app.quit());
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => app.quit());
// a stray error from a stopping agent or render must never pop Electron's crash dialog
process.on('uncaughtException', (err) => console.error('Uncaught:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
