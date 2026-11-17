import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const exec = promisify(execFile);
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Projects folder; installs from before the Storyforge rename keep using ~/VideoStudio so nothing has to move.
const legacyRoot = path.join(os.homedir(), 'VideoStudio');
const newRoot = path.join(os.homedir(), 'Storyforge');
// STORYFORGE_PROJECTS points at another workspace (demos, tests) without touching the user's projects.
export const projectsRoot = process.env.STORYFORGE_PROJECTS || (!fs.existsSync(newRoot) && fs.existsSync(legacyRoot) ? legacyRoot : newRoot);

// shortcut: projects reuse the app's node_modules through a symlink; packaged builds point it at the unpacked copy (see electron-builder asarUnpack).
export const depsDir = () => path.join(appRoot.replace('app.asar', 'app.asar.unpacked'), 'node_modules');

export const listProjects = () =>
  fs.existsSync(projectsRoot)
    ? fs.readdirSync(projectsRoot).filter((n) => fs.existsSync(path.join(projectsRoot, n, 'project.json'))).sort()
    : [];

// Card data for the launcher: newest first, with a small JPEG thumbnail inlined when there is footage.
export function projectInfo(name) {
  const dir = path.join(projectsRoot, name);
  const file = path.join(dir, 'project.json');
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  const clips = p.clips ?? [];
  const frames = Math.max(0, ...clips.map((c) => c.start + c.duration));
  const media = (p.media ?? []).find((m) => m.type === 'video') ?? (p.media ?? []).find((m) => m.type === 'image');
  let thumb = null;
  const t = media && (media.type === 'video' ? path.join(dir, '.cache', 'thumbs', `${path.basename(media.src)}.jpg`) : path.join(dir, 'public', media.src));
  if (t && fs.existsSync(t) && fs.statSync(t).size < 2_000_000) thumb = `data:image/${t.endsWith('.png') ? 'png' : 'jpeg'};base64,${fs.readFileSync(t).toString('base64')}`;
  return {
    name,
    title: p.title ?? name,
    modified: fs.statSync(file).mtimeMs,
    clips: clips.length,
    scenes: clips.filter((c) => c.type === 'scene').map((c) => c.name ?? c.scene).slice(0, 4),
    seconds: frames / (p.fps || 30),
    thumb,
  };
}

export const listProjectInfo = () => listProjects().map((n) => {
  try {
    return projectInfo(n);
  } catch {
    return null; // a corrupt project.json must not hide the other projects
  }
}).filter(Boolean).sort((a, b) => b.modified - a.modified);

export const git = (dir, ...args) => exec('git', args, {cwd: dir}).then((r) => r.stdout.trim());

export async function openProject(name) {
  if (!/^[\w-]+$/.test(name)) throw new Error('Project name may only contain letters, numbers, - and _');
  const dir = path.join(projectsRoot, name);
  if (!fs.existsSync(dir)) {
    fs.cpSync(path.join(appRoot, 'template'), dir, {recursive: true});
    const p = readProject(dir);
    p.title = name;
    writeProject(dir, p);
  }
  // re-point the link when the app has moved (e.g. DMG -> /Applications); existsSync is false for a dangling link
  const link = path.join(dir, 'node_modules');
  let current = null;
  try {
    current = fs.readlinkSync(link);
  } catch {}
  if (current !== depsDir()) {
    fs.rmSync(link, {force: true});
    fs.symlinkSync(depsDir(), link, 'dir');
  }
  // src/ belongs to the app, so projects pick up renderer fixes (transitions etc.) on open
  fs.cpSync(path.join(appRoot, 'template', 'src'), path.join(dir, 'src'), {recursive: true});
  for (const m of readProject(dir).media ?? []) if (m.type !== 'image' && (m.type === 'audio' || m.hasAudio)) waveform(dir, m.src.split('/').pop()).catch(() => {});
  syncScenes(dir);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    await git(dir, 'init', '-q');
    await commit(dir, 'Create project');
  }
  return dir;
}

export const readProject = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
export const writeProject = (dir, p) => fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(p, null, 2) + '\n');

// Version history: every agent run and every manual save point is a commit.
export async function commit(dir, message) {
  await git(dir, 'add', '-A');
  const staged = await git(dir, 'status', '--porcelain');
  if (!staged) return null;
  await git(dir, '-c', 'user.name=Storyforge', '-c', 'user.email=studio@localhost', 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', '--short', 'HEAD');
}

export async function history(dir) {
  const out = await git(dir, 'log', '--pretty=format:%h\t%cr\t%s', '-n', '50');
  return out ? out.split('\n').map((l) => {
    const [sha, when, message] = l.split('\t');
    return {sha, when, message};
  }) : [];
}

export async function restore(dir, sha) {
  if (!/^[0-9a-f]{4,40}$/.test(sha)) throw new Error('Bad version id');
  await git(dir, 'checkout', sha, '--', 'project.json', 'scenes');
  syncScenes(dir);
  return commit(dir, `Restore ${sha}`);
}

// Imports a scene may use: react, remotion and installed Google Fonts. Anything else breaks the preview and the export.
export function badImports(dir, name) {
  const file = path.join(dir, 'scenes', `${name}.tsx`);
  if (!fs.existsSync(file)) return [];
  const mods = [...fs.readFileSync(file, 'utf8').matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2]);
  return [...new Set(mods)].filter((m) => {
    if (m === 'react' || m === 'remotion' || m === 'react/jsx-runtime') return false;
    const font = m.match(/^@remotion\/google-fonts\/([A-Za-z0-9]+)$/);
    return !(font && fs.existsSync(path.join(depsDir(), '@remotion', 'google-fonts', 'dist', 'esm', `${font[1]}.mjs`)));
  });
}

// scenes/index.ts is generated from the directory so agents never fight over it.
export function syncScenes(dir) {
  const scenes = path.join(dir, 'scenes');
  const names = fs.readdirSync(scenes).filter((f) => /^[A-Z]\w*\.tsx$/.test(f)).map((f) => f.slice(0, -4)).sort();
  const next = names.map((n) => `export {default as ${n}} from './${n}';`).join('\n') || 'export {};';
  const file = path.join(scenes, 'index.ts');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8').trim() !== next) fs.writeFileSync(file, next + '\n');
  return names;
}

export async function startPreview(dir) {
  const {createServer} = await import('vite');
  const react = (await import('@vitejs/plugin-react')).default;
  const server = await createServer({
    root: dir,
    configFile: false,
    cacheDir: path.join(dir, '.cache/vite'),
    plugins: [react()],
    logLevel: 'error',
    clearScreen: false,
    // one broken scene must not cover the whole editor; the preview shows it on that clip instead
    server: {hmr: {overlay: false}, host: '127.0.0.1', port: 0, fs: {allow: [dir, fs.realpathSync(depsDir())]}, watch: {ignored: ['**/out/**', '**/.cache/**', '**/project.json']}},
  });
  await server.listen();
  return {url: server.resolvedUrls.local[0], close: () => server.close()};
}

// Remotion ships ffmpeg/ffprobe with its compositor, so the DMG needs no Homebrew; fall back to PATH.
const compositor = path.join(depsDir(), '@remotion', `compositor-${process.platform}-${process.arch}`);
export const ff = (bin, args, opts = {}) =>
  fs.existsSync(path.join(compositor, bin))
    ? exec(path.join(compositor, bin), args, {...opts, env: {...process.env, DYLD_LIBRARY_PATH: compositor}})
    : exec(bin, args, opts);

export async function probe(file) {
  const {stdout} = await ff('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  const info = JSON.parse(stdout);
  const v = info.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = info.streams.find((s) => s.codec_type === 'audio');
  return {duration: Number(info.format.duration) || 0, width: v?.width, height: v?.height, hasVideo: !!v, hasAudio: !!a, isImage: !!v && !Number(info.format.duration)};
}

const IMG = /\.(png|jpe?g|webp|gif|svg)$/i;
export async function importMedia(dir, file) {
  const mediaDir = path.join(dir, 'public', 'media');
  fs.mkdirSync(mediaDir, {recursive: true});
  const base = path.basename(file).replace(/[^\w.-]+/g, '_');
  let name = base;
  for (let i = 1; fs.existsSync(path.join(mediaDir, name)); i++) name = base.replace(/(\.\w+)?$/, `-${i}$1`);
  fs.copyFileSync(file, path.join(mediaDir, name));
  const info = IMG.test(name) ? {isImage: true, hasVideo: true, duration: 0} : await probe(path.join(mediaDir, name));
  const thumb = path.join(dir, '.cache', 'thumbs', `${name}.jpg`);
  fs.mkdirSync(path.dirname(thumb), {recursive: true});
  if (info.hasVideo) await ff('ffmpeg', ['-v', 'error', '-y', '-ss', String(Math.min(1, info.duration / 2)), '-i', path.join(mediaDir, name), '-frames:v', '1', '-vf', 'scale=320:-2', thumb]).catch(() => {});
  if (info.hasAudio) await waveform(dir, name).catch(() => {});
  return {src: `media/${name}`, type: info.isImage ? 'image' : info.hasVideo ? 'video' : 'audio', ...info, thumb: fs.existsSync(thumb) ? thumb : null};
}

// Whole-source peaks (PEAKS_PER_SEC per second, 0-1); the timeline crops them to the clip's trim and speed.
// Remotion's ffmpeg has no showwavespic filter, so decode low-rate PCM and take peaks here.
export const PEAKS_PER_SEC = 50;
export async function waveform(dir, name) {
  const out = path.join(dir, '.cache', 'waves', `${name}.json`);
  if (fs.existsSync(out)) return out;
  fs.mkdirSync(path.dirname(out), {recursive: true});
  const rate = 4000;
  const {stdout} = await ff('ffmpeg', ['-v', 'error', '-i', path.join(dir, 'public', 'media', name), '-vn', '-ac', '1', '-ar', String(rate), '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'], {encoding: 'buffer', maxBuffer: 1 << 30});
  // the bundled ffmpeg has no raw s16le muxer, so skip the WAV header up to the data chunk
  const at = stdout.indexOf('data') + 8;
  const pcm = Buffer.from(stdout.subarray(at, at + ((stdout.length - at) & ~1)));
  fs.writeFileSync(out, JSON.stringify(peaks(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1), rate / PEAKS_PER_SEC)));
  return out;
}

export function peaks(samples, size) {
  const n = Math.ceil(samples.length / size);
  const out = new Array(n).fill(0);
  for (let i = 0; i < samples.length; i++) {
    const k = Math.floor(i / size);
    const v = Math.abs(samples[i]) / 32768;
    if (v > out[k]) out[k] = v;
  }
  return out.map((v) => Math.round(Math.sqrt(v) * 100) / 100);
}

// Reference videos for Scout: download a link with yt-dlp when installed, then sample evenly spaced frames.
const PLATFORMS = [[/instagram\.com/, 'Instagram'], [/(facebook\.com|fb\.watch)/, 'Facebook'], [/tiktok\.com/, 'TikTok'], [/(youtube\.com|youtu\.be)/, 'YouTube'], [/vimeo\.com/, 'Vimeo'], [/(twitter\.com|x\.com)/, 'X'], [/dribbble\.com/, 'Dribbble'], [/behance\.net/, 'Behance']];
export const platformOf = (url) => PLATFORMS.find(([re]) => re.test(url))?.[1] ?? 'Link';

export async function fetchReference(dir, url) {
  if (!/^https?:\/\//.test(url)) throw new Error('Not a link');
  const out = path.join(dir, '.cache', 'refs', `${Date.now().toString(36)}.mp4`);
  fs.mkdirSync(path.dirname(out), {recursive: true});
  try {
    await exec('yt-dlp', ['-q', '--no-playlist', '-f', 'mp4/bv*+ba/b', '--merge-output-format', 'mp4', '-o', out, url], {timeout: 180000});
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`Downloading ${platformOf(url)} links needs yt-dlp (brew install yt-dlp). Or save the video and attach the file instead.`);
    throw new Error(`Could not download the ${platformOf(url)} video: ${String(e.stderr || e.message).split('\n').find(Boolean)}`);
  }
  if (!fs.existsSync(out)) throw new Error('Download finished but no video was saved');
  return out;
}

export async function referenceFrames(dir, file, n = 8) {
  const info = await probe(file);
  if (!info.hasVideo || !info.duration) throw new Error('That file has no video to study');
  const folder = path.join(dir, '.cache', 'refs', path.basename(file).replace(/\W+/g, '_'));
  fs.mkdirSync(folder, {recursive: true});
  const frames = [];
  for (let i = 0; i < n; i++) {
    const t = (info.duration * (i + 0.5)) / n;
    const f = path.join(folder, `frame-${i + 1}.jpg`);
    await ff('ffmpeg', ['-v', 'error', '-y', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', f]);
    if (fs.existsSync(f)) frames.push({file: f, at: +t.toFixed(2)});
  }
  if (!frames.length) throw new Error('Could not read frames from that video');
  return {...info, frames};
}

export const listMedia = (dir) => {
  const mediaDir = path.join(dir, 'public', 'media');
  return fs.existsSync(mediaDir) ? fs.readdirSync(mediaDir).filter((f) => !f.startsWith('.')) : [];
};
