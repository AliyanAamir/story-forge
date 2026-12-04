// Add-ons: moves the studio taught itself.
// The Taste Base takes every reference reel apart move by move and marks the moves the studio cannot build (gaps).
// The Toolsmith (an agent, core/agent.mjs) builds such a move once, in a workshop project, as a reusable scene block:
// it writes the scene, checks it against the render contract, renders frames and compares them with the reference
// strip. A finished add-on is saved in ~/Storyforge/library/addons/<Name>/ (block.html, addon.json, previews) and from
// then on every Director sees it in taste_lookup and every Builder whose brief matches is handed the block.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createSdkMcpServer, tool} from '@anthropic-ai/claude-agent-sdk';
import * as P from './project.mjs';
import * as TB from './taste.mjs';
import {syncKit} from './kit.mjs';
import {renderStills} from './render.mjs';
import {toolsmith, MODELS} from './agent.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const addonsDir = () => path.join(P.projectsRoot, 'library', 'addons');
const workshop = () => path.join(addonsDir(), '.workshop');
const skillDir = path.join(appRoot, 'skills-plugin', 'skills', 'storyforge-scenes');
const FPS = 30;

// "Tracking marks on a face" -> TrackingMarksOnAFace: a scene name, unique among blocks and add-ons
export function addonName(title, taken = []) {
  const base = (String(title).match(/[A-Za-z0-9]+/g) ?? ['Addon']).slice(0, 5).map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join('').replace(/^\d+/, '') || 'Addon';
  const used = new Set([...taken, ...shipped()].map((n) => n.toLowerCase()));
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}${i}`;
  return name;
}
const shipped = () => {
  try {
    return fs.readdirSync(path.join(skillDir, 'blocks')).map((f) => f.replace(/\.html$/, ''));
  } catch {
    return [];
  }
};

export function readAddons() {
  if (!fs.existsSync(addonsDir())) return [];
  return fs.readdirSync(addonsDir()).filter((n) => !n.startsWith('.')).map((n) => {
    try {
      const a = JSON.parse(fs.readFileSync(path.join(addonsDir(), n, 'addon.json'), 'utf8'));
      return fs.existsSync(blockFile(a.name)) ? a : null;
    } catch {
      return null;
    }
  }).filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);
}
export const blockFile = (name) => path.join(addonsDir(), path.basename(name), 'block.html');
export const previewFile = (name, file) => path.join(addonsDir(), path.basename(name), path.basename(file));
export function removeAddon(name) {
  fs.rmSync(path.join(addonsDir(), path.basename(String(name))), {recursive: true, force: true});
  return true;
}

// the key a gap is known by, so the same move is not built twice
export const gapKey = (g) => `${g.reel}@${g.at}:${g.name}`.toLowerCase();
// gaps of the Taste Base that no add-on covers yet, most wanted first
export function openGaps(cards = TB.readCards(), addons = readAddons()) {
  const built = new Set(addons.map((a) => a.from?.key).filter(Boolean));
  return TB.gapsOf(cards).filter((g) => !built.has(gapKey(g)));
}

// what travels to an agent: enough to choose it and brief it
export const compactAddon = (a) => ({name: a.name, title: a.title, kind: a.kind, what: a.what, usage: a.usage, needs: a.needs, seconds: +(a.frames / FPS).toFixed(1), block: blockFile(a.name), from: a.from ? `${a.from.reel} at ${a.from.at}s` : null});
const toks = (s) => new Set(String(s ?? '').toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? []);
// the add-ons that match a brief, best first (all of them, newest first, when there is no brief)
export function lookupAddons(addons, {query = '', k = 4} = {}) {
  const q = toks(query);
  if (!q.size) return addons.slice(0, k).map(compactAddon);
  return addons.map((a) => {
    const t = toks([a.name, a.title, a.kind, a.what, a.usage].join(' '));
    let s = 0;
    for (const w of q) if (t.has(w)) s += 1;
    return {a, s};
  }).filter((x) => x.s > 0).sort((x, y) => y.s - x.s).slice(0, k).map((x) => compactAddon(x.a));
}
// the lines a Builder gets with its brief when an add-on fits its scene
export function addonNotes(brief, addons = readAddons()) {
  const hit = lookupAddons(addons, {query: brief, k: 2});
  // a Builder is only pointed at an add-on the brief names, or one that clearly fits: two shared words is noise
  const named = hit.filter((a) => String(brief).toLowerCase().includes(a.name.toLowerCase()) || String(brief).toLowerCase().includes(a.title.toLowerCase()));
  const use = named.length ? named : [];
  if (!use.length) return '';
  return `Add-ons the studio built from the user's reference reels (copy the block's markup and script into your scene, rename the ids, fill its text fields):\n${use.map((a) => `- ${a.name} (${a.block}): ${a.what} ${a.usage}${a.needs && !/^nothing/i.test(a.needs) ? ` Needs: ${a.needs}` : ''}`).join('\n')}`;
}
// the lines every planner sees
export function addonGuide(addons = readAddons()) {
  if (!addons.length) return '';
  return `Add-ons (moves the studio built from the user's reference reels; name one in a scene brief by its name and the Builder is handed the block):\n${addons.slice(0, 24).map((a) => `- ${a.name}: ${a.what} Use: ${a.usage}${a.needs && !/^nothing/i.test(a.needs) ? ` Needs: ${a.needs}` : ''}`).join('\n')}`;
}

// the workshop: a bare project with the kit, a plain plate to play over, and nothing else
async function openWorkshop() {
  const dir = workshop();
  fs.mkdirSync(path.join(dir, 'scenes'), {recursive: true});
  fs.mkdirSync(path.join(dir, 'public', 'media'), {recursive: true});
  syncKit(dir, [], {});
  const plate = path.join(dir, 'public', 'media', 'plate2.mp4');
  // a soft warm room-like plate, so type and objects are judged over a picture and not over black
  if (!fs.existsSync(plate)) await P.ff('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'gradients=s=1080x1920:c0=0x8a7a66:c1=0x2c2a30:x0=200:y0=0:x1=900:y1=1920:d=6:r=30', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '6', '-pix_fmt', 'yuv420p', '-g', '30', '-keyint_min', '30', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', plate]);
  return dir;
}
const workshopProject = (name, frames) => ({
  title: 'workshop', fps: FPS, width: 1080, height: 1920, media: [],
  tracks: [{id: 'v2', kind: 'video'}, {id: 'v1', kind: 'video'}],
  clips: [
    {id: 'plate', type: 'video', track: 'v1', src: 'media/plate2.mp4', start: 0, duration: frames, trimBefore: 0, sourceDuration: 180},
    {id: 'addon', type: 'scene', track: 'v2', scene: name, start: 0, duration: frames},
  ],
});

async function drain(stream, say) {
  let done = null;
  for await (const e of stream) {
    if (e.type === 'error') throw new Error(e.text);
    if (e.type === 'tool' && e.text) say(e.text);
    if (e.type === 'done') done = e;
  }
  return done ?? {};
}

// Build one add-on. `move` is a Taste Base move or gap ({reel, at, name, kind, what, how, gap, strip}) or a plain
// brief ({name, what}). Returns the saved add-on. Only one build runs in the workshop at a time.
let building = null;
export async function buildAddon({move, seconds = 3.5, auth, model = MODELS.worker, say = () => {}, abortController, drive} = {}) {
  if (building) throw new Error(`The workshop is busy building "${building}": wait for it`);
  if (!move?.what && !move?.name) throw new Error('An add-on needs a move to build');
  const name = addonName(move.name ?? move.what, readAddons().map((a) => a.name));
  building = name;
  const frames = Math.round(Math.max(1.5, Math.min(6, move.dur ? Math.max(move.dur + 1, 2.5) : seconds)) * FPS);
  try {
    const dir = await openWorkshop();
    const scene = P.sceneFile(dir, name);
    fs.rmSync(scene, {force: true});
    const project = workshopProject(name, frames);
    let looks = 0;
    const jpeg = (file) => ({type: 'image', data: fs.readFileSync(file).toString('base64'), mimeType: 'image/jpeg'});
    const stillsAt = (n) => Array.from({length: n}, (_, i) => Math.min(frames - 1, Math.round(frames * (0.06 + i * 0.9 / (n - 1)))));
    const tools = [
      tool('check_scene', 'Check your add-on against the render contract: returns each problem with its fix, or "No problems". Call it before preview_scene.', {}, async () => {
        const bad = await P.checkScene(dir, name);
        return {content: [{type: 'text', text: bad.length ? bad.map((b) => `- ${b}`).join('\n') : 'No problems.'}]};
      }),
      tool('preview_scene', 'Render 6 frames across your add-on (over the workshop plate) and look at them next to the reference strip. Up to three previews.', {}, async () => {
        if (++looks > 3) return {content: [{type: 'text', text: 'Preview limit reached: finish now and say honestly what still differs.'}]};
        try {
          const at = stillsAt(6);
          const stills = await renderStills(dir, project, at, {width: 300, sub: `addon-${name}`});
          say(`Looked at its frames (${looks})`);
          return {content: [{type: 'text', text: `Your add-on at frames ${at.join(', ')} of ${frames}, in order:`}, ...stills.map((s) => jpeg(s.file))]};
        } catch (err) {
          return {content: [{type: 'text', text: `It failed to render: ${String(err.message).slice(0, 1500)}`}], isError: true};
        }
      }),
    ];
    const server = createSdkMcpServer({name: 'workshop', version: '1.0.0', timeout: 10 * 60 * 1000, tools});
    const brief = [
      `"${move.name ?? name}"${move.kind ? ` (${move.kind})` : ''}${move.reel ? `, from the reel "${move.reel}" at ${move.at}s` : ''}.`,
      move.what ? `What is on screen: ${move.what}` : '', move.how ? `How it is made: ${move.how}` : '',
      move.gap ? `What the studio lacks: ${move.gap}` : '', move.build ? `Notes on building it: ${move.build}` : '',
    ].filter(Boolean).join('\n');
    const run = (extra = '') => toolsmith({cwd: dir, auth, abortController, name, frames, fps: FPS, brief: brief + extra, skillDir, strip: move.strip && fs.existsSync(move.strip) ? move.strip : null, model, mcpServers: {workshop: server}, mcpTools: tools.map((t) => `mcp__workshop__${t.name}`)});
    say(`Building the add-on ${name}`);
    let r = await (drive ?? ((s) => drain(s, say)))(run());
    let bad = await P.checkScene(dir, name);
    if (bad.length) {
      say(`Fixing ${bad.length} problem${bad.length > 1 ? 's' : ''} in the add-on`);
      looks = 1;
      r = await (drive ?? ((s) => drain(s, say)))(run(`\n\nscenes/${name}.html already exists but breaks the scene rules:\n${bad.map((b) => `- ${b}`).join('\n')}\nFix every one, then preview again.`));
      bad = await P.checkScene(dir, name);
    }
    if (bad.length) throw new Error(`The add-on does not pass the scene check: ${bad[0]}`);
    // the proof that it renders, kept as its previews
    say('Rendering its previews');
    const stills = await renderStills(dir, project, stillsAt(4), {width: 360, sub: `addon-${name}-final`});
    const out = path.join(addonsDir(), name);
    fs.rmSync(out, {recursive: true, force: true});
    fs.mkdirSync(out, {recursive: true});
    fs.copyFileSync(scene, path.join(out, 'block.html'));
    const previews = stills.map((s, i) => (fs.copyFileSync(s.file, path.join(out, `preview-${i + 1}.jpg`)), `preview-${i + 1}.jpg`));
    if (move.strip && fs.existsSync(move.strip)) fs.copyFileSync(move.strip, path.join(out, 'reference.jpg'));
    const card = r.output ?? {};
    const addon = {
      name, title: card.title ?? move.name ?? name, kind: card.kind ?? move.kind ?? 'scene', what: card.what ?? move.what ?? '', usage: card.usage ?? '', needs: card.needs ?? 'nothing', matches: card.matches ?? '',
      frames, previews, reference: move.strip && fs.existsSync(path.join(out, 'reference.jpg')) ? 'reference.jpg' : null,
      from: move.reel ? {reel: move.reel, at: move.at, key: gapKey(move)} : null, createdAt: Date.now(),
    };
    fs.writeFileSync(path.join(out, 'addon.json'), JSON.stringify(addon, null, 2));
    fs.rmSync(scene, {force: true});
    say(`Add-on ${name} saved`);
    return addon;
  } finally {
    building = null;
  }
}

// Build the most wanted open gaps, one after another. A gap that fails is reported and skipped.
export async function buildFromGaps({limit = 3, signatureOnly = true, auth, model, onEvent = () => {}, abortController} = {}) {
  const gaps = openGaps().filter((g) => !signatureOnly || g.weight >= 2).slice(0, limit);
  const cards = TB.readCards();
  const built = [], failed = [];
  for (const g of gaps) {
    if (abortController?.signal.aborted) break;
    // the gap carries the words; the move on the card carries the strip and the how
    const card = cards.find((c) => c.title === g.reel);
    const m = card?.moves?.find((x) => x.at === g.at && x.name === g.name);
    const move = {...g, ...(m ?? {}), reel: g.reel, strip: m?.strip ? TB.stripFile(card.id, m.strip) : null};
    onEvent({type: 'start', name: g.name, reel: g.reel});
    try {
      const a = await buildAddon({move, auth, model, abortController, say: (text) => onEvent({type: 'step', name: g.name, text})});
      built.push(a.name);
      onEvent({type: 'done', name: a.name, title: a.title});
    } catch (err) {
      failed.push({name: g.name, error: String(err.message).slice(0, 300)});
      onEvent({type: 'error', name: g.name, text: err.message});
    }
  }
  return {built, failed, open: openGaps().length};
}
