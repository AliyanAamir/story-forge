import {app, BrowserWindow, dialog, ipcMain, safeStorage, shell} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Studio, ROLE_MODELS} from '../core/studio.mjs';
import * as P from '../core/project.mjs';
import {ping, AVAILABLE_MODELS, PERSONAS} from '../core/agent.mjs';
import {loadLibrary, syncLibrary, removeReference, ensureThumbs} from '../core/library.mjs';
import * as S from '../core/skills.mjs';
import * as Space from '../core/space.mjs';
import {FORMATS, SCALES} from '../core/render.mjs';
import {studyReference, drain} from '../core/inspire.mjs';
import {listActions, actionFacets, logAction} from '../core/activity.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// GUI apps on macOS don't get the shell PATH; agents, git and ffmpeg need it.
process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':');

let win;
let studio;
let preview;
let thumbsStarted = false;
const send = (ch, data) => win?.webContents.send(ch, data);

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

// ---- settings: parallelism and the model each agent role runs on ----
const ROLES = ['orchestrator', 'director', 'builder', 'reviewer', 'editor', 'scout', 'specialist'];
const writeSettings = (s) => fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() {
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {}
  return {concurrency: s.concurrency ?? 3, models: s.models ?? {}, customAgents: s.customAgents ?? [], disabledSkills: s.disabledSkills ?? [], rules: s.rules ?? {}};
}
function applySettings() {
  if (!studio) return;
  const s = readSettings();
  studio.concurrency = s.concurrency;
  studio.disabledSkills = s.disabledSkills;
  studio.rules = s.rules;
  for (const r of ROLES) if (s.models[r]) studio.models[r] = s.models[r];
}

const need = () => studio ?? (() => {
  throw new Error('Open a project first');
})();

const handlers = {
  'projects:list': () => P.listProjectInfo(),
  'project:reveal': (name) => P.listProjects().includes(name) && shell.showItemInFolder(path.join(P.projectsRoot, name, 'project.json')),
  'project:trash': async (name) => {
    if (!P.listProjects().includes(name)) throw new Error('No such project');
    const r = await dialog.showMessageBox(win, {type: 'warning', buttons: ['Move to Trash', 'Cancel'], defaultId: 1, cancelId: 1, message: `Move "${name}" to the Trash?`, detail: 'Its timeline, scenes, media copies and exports go to the Trash. You can put it back from there.'});
    if (r.response !== 0) return false;
    // the launcher may still hold the last-opened project in the background; release it first
    if (studio && path.basename(studio.dir) === name) {
      studio.stopAll();
      studio.removeAllListeners();
      studio = null;
      await preview?.close();
      preview = null;
    }
    await shell.trashItem(path.join(P.projectsRoot, name));
    return true;
  },
  'project:open': async (name) => {
    studio?.stopAll();
    studio?.removeAllListeners();
    await preview?.close();
    const dir = await P.openProject(name);
    studio = new Studio(dir, await readAuth());
    applySettings();
    for (const ev of ['project', 'agent', 'agents-cleared', 'scenes', 'plan', 'gesture']) studio.on(ev, (d) => send(ev, d));
    preview = await P.startPreview(dir);
    return {name, dir, previewUrl: preview.url, ...studio.snapshot(), history: await P.history(dir)};
  },
  op: (name, args) => need().op(name, args),
  undo: () => need().undo(),
  redo: () => need().redo(),
  'media:pick': async (opts) => {
    const r = await dialog.showOpenDialog(win, {properties: ['openFile', 'multiSelections'], filters: [{name: 'Media', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg']}]});
    return r.canceled ? {clips: [], media: []} : need().importMedia(r.filePaths, opts);
  },
  'media:import': (paths, opts) => need().importMedia(paths, opts),
  'agent:plan': (args) => need().plan(args),
  'agent:build': (args) => need().build(args),
  // a named @agent runs as the Editor with the saved persona; the UI only sends its name
  'agent:edit': ({agent, ...args}) => {
    const persona = agent ? readSettings().customAgents.find((a) => a.name === agent) : undefined;
    if (agent && !persona) throw new Error(`No agent @${agent}`);
    return need().edit({...args, persona});
  },
  'agent:orchestrate': ({goal, directions, assets} = {}) => {
    if (!goal?.trim()) throw new Error('Describe the goal for the Orchestrator');
    return need().orchestrate({goal: goal.slice(0, 8000), directions: Array.isArray(directions) ? directions : [], assets: Array.isArray(assets) ? assets.map(String) : []});
  },
  'agent:inspire': async ({url, note, pick} = {}) => {
    let file;
    if (pick) {
      const r = await dialog.showOpenDialog(win, {title: 'Choose a reference video', properties: ['openFile'], filters: [{name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv']}]});
      if (r.canceled) return null;
      file = r.filePaths[0];
    } else if (!/^https?:\/\/\S+$/.test(url ?? '')) throw new Error('Give Scout a video link or attach a file');
    return need().inspire({url: file ? undefined : url, file, note: typeof note === 'string' ? note.slice(0, 2000) : undefined});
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
  'space:summary': () => {
    const lib = loadLibrary();
    const s = readSettings();
    return {
      videos: P.listProjects().reduce((n, p) => n + (fs.existsSync(path.join(P.projectsRoot, p, 'out')) ? fs.readdirSync(path.join(P.projectsRoot, p, 'out')).filter((f) => /\.(mp4|mov|webm|gif|mp3|wav)$/i.test(f)).length : 0), 0),
      inspiration: lib.filter((i) => i.source === 'reference').length + Space.listLinks().filter((l) => !l.refId).length,
      libraries: lib.length,
      skills: S.listSkills().length,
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
    const ref = await studyReference({dir, url: file ? undefined : url, file, note, common: {cwd: dir, auth: await readAuth(), abortController: new AbortController(), model: s.models.scout ?? ROLE_MODELS.scout, rules: s.rules.scout, extra: S.skillOptions(s.disabledSkills)}, drive: drain});
    if (url) Space.markStudied(url, ref.id);
    logAction({project: null, agent: 'Scout', role: 'scout', kind: 'done', detail: `Studied ${url ?? path.basename(file)}: saved "${ref.title}"`});
    return ref;
  },
  'agents:save': ({name, instructions, model}) => {
    if (!/^[A-Za-z][\w-]{1,23}$/.test(name ?? '')) throw new Error('Agent names start with a letter and use letters, numbers, - or _ (2-24 characters)');
    if (['director', 'editor', 'scout', 'builder', 'reviewer', 'orchestrator', 'specialist'].includes(name.toLowerCase())) throw new Error(`@${name} is a built-in agent`);
    if (!instructions?.trim()) throw new Error('Describe what the agent should do');
    if (!AVAILABLE_MODELS.includes(model)) throw new Error('Pick a model');
    const s = readSettings();
    const agent = {name, instructions: instructions.trim().slice(0, 4000), model};
    s.customAgents = [...s.customAgents.filter((a) => a.name.toLowerCase() !== name.toLowerCase()), agent].slice(0, 30);
    writeSettings(s);
    return agent;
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
    return S.listSkills().map((k) => ({...k, enabled: !off.includes(k.id)}));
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
  'agent:stop': () => need().stopAll(),
  'agent:retry': (id) => need().retry(String(id)),
  'agents:clear': () => need().clearFinished(),
  export: ({format, scale, quality} = {}) => need().export((p) => send('export:progress', p), {format, scale: Number(scale) || 1, quality}),
  'export:formats': () => ({formats: Object.fromEntries(Object.entries(FORMATS).map(([k, f]) => [k, {label: f.label, note: f.note, audio: !!f.audio, quality: !!f.crf}])), scales: SCALES}),
  reveal: (p) => shell.showItemInFolder(p),
  history: () => P.history(need().dir),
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
  'settings:set': ({concurrency, models} = {}) => {
    const s = readSettings();
    if (Number.isInteger(concurrency)) s.concurrency = Math.min(8, Math.max(1, concurrency));
    if (models && typeof models === 'object') for (const r of ROLES) if (AVAILABLE_MODELS.includes(models[r])) s.models[r] = models[r];
    writeSettings(s);
    applySettings();
    return s;
  },
  'open:external': (url) => /^https:\/\//.test(url) && shell.openExternal(url),
};

for (const [ch, fn] of Object.entries(handlers)) ipcMain.handle(ch, (_e, ...args) => fn(...args));

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1200,
    minHeight: 760,
    backgroundColor: '#0e0f13',
    titleBarStyle: 'hiddenInset',
    show: !process.env.VS_HIDDEN, // VS_HIDDEN=1: offscreen window for automated UI checks
    paintWhenInitiallyHidden: true,
    // hidden windows (automated checks, demo recording) must keep animating
    webPreferences: {preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: !process.env.VS_HIDDEN},
  });
  if (process.env.VITE_DEV_URL) win.loadURL(process.env.VITE_DEV_URL);
  else win.loadFile(path.join(here, '..', 'dist', 'index.html'));
  win.webContents.setWindowOpenHandler(({url}) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return {action: 'deny'};
  });
});

app.on('window-all-closed', async () => {
  studio?.stopAll();
  await preview?.close();
  app.quit();
});
