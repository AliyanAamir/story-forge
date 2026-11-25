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
  syncUserFonts(dir);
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

export async function history(dir, {skip = 0, limit = 50} = {}) {
  const out = await git(dir, 'log', '--pretty=format:%h\t%ct\t%cr\t%s', `--skip=${Math.max(0, skip | 0)}`, '-n', String(Math.min(200, Math.max(1, limit | 0))));
  return out ? out.split('\n').map((l) => {
    const [sha, ct, when, ...rest] = l.split('\t');
    return {sha, at: Number(ct) * 1000, when, message: rest.join('\t')};
  }) : [];
}

// Files one version changed, for the history details pane.
export async function versionFiles(dir, sha) {
  if (!/^[0-9a-f]{4,40}$/.test(sha)) throw new Error('Bad version id');
  const out = await git(dir, 'show', '--name-status', '--format=', sha);
  return out.split('\n').filter(Boolean).map((l) => {
    const [status, ...f] = l.split('\t');
    return {status: status[0], file: f.at(-1)};
  });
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
    if (/^\.\.\/src\/kit(\/(index|fonts|icons|captions))?$/.test(m)) return false; // the app's motion kit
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

// ffmpeg: a full build ships with the app (ffmpeg-static, ~480 filters) so every Mac gets scene analysis,
// loudness, filters and encoders without Homebrew. Remotion's compositor build is minimal (~50 filters) and is
// only the fallback; ffprobe comes from the compositor. STORYFORGE_FFMPEG overrides for debugging.
const compositor = path.join(depsDir(), '@remotion', `compositor-${process.platform}-${process.arch}`);
const fullFfmpeg = (() => {
  const own = path.join(depsDir(), 'ffmpeg-static', 'ffmpeg');
  return [process.env.STORYFORGE_FFMPEG, own, '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((p) => p && fs.existsSync(p));
})();
export const ffmpegPath = () => fullFfmpeg ?? path.join(compositor, 'ffmpeg');
export const ff = (bin, args, opts = {}) => {
  if (bin === 'ffmpeg' && fullFfmpeg) return exec(fullFfmpeg, args, opts);
  return fs.existsSync(path.join(compositor, bin))
    ? exec(path.join(compositor, bin), args, {...opts, env: {...process.env, DYLD_LIBRARY_PATH: compositor}})
    : exec(bin, args, opts);
};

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

// Still frames from a video in public/media, written as PNGs next to it. Frame numbers use the source's own rate.
export async function extractFrames(dir, src, {frames = [], seconds = [], width, height, fit = 'cover', prefix = 'frame', duration = Infinity}) {
  const file = path.join(dir, 'public', src);
  const {stdout} = await ff('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', file]);
  const [num, den = 1] = stdout.trim().split('/').map(Number);
  const fps = num / den || 30;
  const want = [...frames.map((f) => ({frame: f, t: Math.max(0, (f - 0.25) / fps)})), ...seconds.map((s) => ({frame: Math.round(s * fps), t: s}))];
  const vf = fit === 'none' || !width || !height ? [] : fit === 'contain'
    ? ['-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`]
    : ['-vf', `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`];
  const out = [];
  for (const {frame, t} of want) {
    if (t > duration) throw new Error(`Frame ${frame} (${t.toFixed(3)}s) is past the end of ${src} (${duration.toFixed(2)}s)`);
    const name = `${prefix}_${String(frame).padStart(4, '0')}.png`;
    const dest = path.join(dir, 'public', 'media', name);
    // accurate seek: -ss before -i still decodes up to the exact time when re-encoding
    await ff('ffmpeg', ['-v', 'error', '-y', '-ss', t.toFixed(4), '-i', file, '-frames:v', '1', ...vf, dest]);
    if (!fs.existsSync(dest)) throw new Error(`Could not export frame ${frame} from ${src}`);
    const thumb = path.join(dir, '.cache', 'thumbs', `${name}.jpg`);
    fs.mkdirSync(path.dirname(thumb), {recursive: true});
    await ff('ffmpeg', ['-v', 'error', '-y', '-i', dest, '-vf', 'scale=320:-2', thumb]).catch(() => {});
    const info = await probe(dest);
    out.push({src: `media/${name}`, type: 'image', duration: 0, width: info.width, height: info.height, isImage: true, hasVideo: true, thumb: fs.existsSync(thumb) ? thumb : null, frame, seconds: Math.round(t * 1000) / 1000});
  }
  return out;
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

// yt-dlp downloads reference links. Use one already installed, or fetch the official standalone macOS build
// from the yt-dlp GitHub releases once into Storyforge's own folder (no Homebrew needed).
const toolsDir = () => path.join(process.env.HOME ?? '', 'Library', 'Application Support', 'Storyforge', 'bin');
export async function ytdlp() {
  const found = ['/opt/homebrew/bin/yt-dlp', '/usr/local/bin/yt-dlp', path.join(toolsDir(), 'yt-dlp')].find((p) => fs.existsSync(p));
  if (found) return found;
  const out = path.join(toolsDir(), 'yt-dlp');
  fs.mkdirSync(toolsDir(), {recursive: true});
  try {
    await exec('curl', ['-sSL', '--fail', '--max-time', '180', '-o', `${out}.part`, 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos'], {timeout: 200000});
    fs.chmodSync(`${out}.part`, 0o755);
    fs.renameSync(`${out}.part`, out);
    await exec('xattr', ['-d', 'com.apple.quarantine', out]).catch(() => {});
    return out;
  } catch (e) {
    fs.rmSync(`${out}.part`, {force: true});
    throw new Error(`Could not set up the video downloader (yt-dlp): ${String(e.stderr || e.message).split('\n').find(Boolean)}. Save the video and attach the file instead.`);
  }
}

// Remove a downloaded reference and everything made from it (info json, analysis frames). Never touches user files.
export function dropReference(dir, file) {
  const refs = path.join(dir, '.cache', 'refs');
  if (!file || !path.resolve(file).startsWith(path.resolve(refs))) return;
  fs.rmSync(file, {force: true});
  fs.rmSync(file.replace(/\.\w+$/, '.info.json'), {force: true});
  fs.rmSync(path.join(refs, path.basename(file).replace(/\W+/g, '_')), {recursive: true, force: true});
}

export async function fetchReference(dir, url) {
  if (!/^https?:\/\//.test(url)) throw new Error('Not a link');
  const bin = await ytdlp();
  const out = path.join(dir, '.cache', 'refs', `${Date.now().toString(36)}.mp4`);
  fs.mkdirSync(path.dirname(out), {recursive: true});
  try {
    // --write-info-json keeps the post's track, artist and caption next to the video for Scout
    await exec(bin, ['-q', '--no-playlist', '-f', 'mp4/bv*+ba/b', '--merge-output-format', 'mp4', '--write-info-json', '--no-write-playlist-metafiles', '--ffmpeg-location', ffmpegPath(), '-o', out, url], {timeout: 180000});
  } catch (e) {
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

// ---- fonts the user added (Space → Fonts) ----
// Kept app-wide in Application Support; each project gets copies in public/fonts and a generated src/userfonts.ts.
export const userFontsDir = () => path.join(process.env.HOME ?? '', 'Library', 'Application Support', 'Storyforge', 'fonts');
const FONT_EXT = /\.(ttf|otf|woff2?)$/i;
// "ClashDisplay-Semibold.otf" -> "Clash Display Semibold"
export const fontNameOf = (file) => path.basename(file).replace(FONT_EXT, '').replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
export function listUserFonts() {
  const d = userFontsDir();
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => FONT_EXT.test(f)).sort().map((f) => ({name: fontNameOf(f), file: f, size: fs.statSync(path.join(d, f)).size}));
}
export function addUserFonts(files) {
  const d = userFontsDir();
  fs.mkdirSync(d, {recursive: true});
  const added = [];
  for (const f of files) {
    if (!FONT_EXT.test(f) || !fs.existsSync(f)) continue;
    const name = path.basename(f).replace(/[^\w.-]+/g, '-');
    fs.copyFileSync(f, path.join(d, name));
    added.push(fontNameOf(name));
  }
  return added;
}
export function removeUserFont(file) {
  const f = path.join(userFontsDir(), path.basename(String(file)));
  if (FONT_EXT.test(f)) fs.rmSync(f, {force: true});
}
export function syncUserFonts(dir) {
  const fonts = listUserFonts();
  const pub = path.join(dir, 'public', 'fonts');
  if (fonts.length) fs.mkdirSync(pub, {recursive: true});
  for (const f of fonts) {
    const to = path.join(pub, f.file);
    if (!fs.existsSync(to) || fs.statSync(to).size !== f.size) fs.copyFileSync(path.join(userFontsDir(), f.file), to);
  }
  const list = fonts.map((f) => ({name: f.name, file: `fonts/${f.file}`}));
  const file = path.join(dir, 'src', 'userfonts.ts');
  const body = `// Written by Storyforge when the project opens: the fonts you added in Space → Fonts (files in public/fonts).\nexport default ${JSON.stringify(list)} as {name: string; file: string}[];\n`;
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== body) fs.writeFileSync(file, body);
  return list;
}
