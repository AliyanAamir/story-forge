// The Space: everything made and collected, across projects.
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {projectsRoot, listProjects, platformOf, probe, depsDir} from './project.mjs';

const exec = promisify(execFile);
const compositor = path.join(depsDir(), '@remotion', `compositor-${process.platform}-${process.arch}`);
const ffmpeg = (args) => (fs.existsSync(path.join(compositor, 'ffmpeg')) ? exec(path.join(compositor, 'ffmpeg'), args, {env: {...process.env, DYLD_LIBRARY_PATH: compositor}}) : exec('ffmpeg', args));

// Exports from every project's out/ folder, newest first, each with a cached poster frame.
export async function listExports() {
  const out = [];
  for (const name of listProjects()) {
    const dir = path.join(projectsRoot, name, 'out');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((f) => /\.(mp4|mov|webm|gif|mp3|wav)$/i.test(f))) {
      const file = path.join(dir, f);
      const st = fs.statSync(file);
      const thumb = path.join(projectsRoot, name, '.cache', 'exports', `${f}.jpg`);
      if (!fs.existsSync(thumb)) {
        fs.mkdirSync(path.dirname(thumb), {recursive: true});
        await ffmpeg(['-v', 'error', '-y', '-ss', '1', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', thumb]).catch(() => {});
      }
      const info = await probe(file).catch(() => null);
      out.push({project: name, name: f, path: file, modified: st.mtimeMs, size: st.size, seconds: info?.duration ?? 0, width: info?.width, height: info?.height, thumb: fs.existsSync(thumb) ? `data:image/jpeg;base64,${fs.readFileSync(thumb).toString('base64')}` : null});
    }
  }
  return out.sort((a, b) => b.modified - a.modified);
}

// Only files inside the projects folder may be opened or revealed from the Space.
export const insideProjects = (p) => {
  const real = path.resolve(String(p));
  return real.startsWith(projectsRoot + path.sep) && fs.existsSync(real) ? real : null;
};

// Saved inspiration links (reels, shorts, posts); studied ones point at the Library reference Scout wrote.
const linksFile = path.join(projectsRoot, 'library', 'inspiration.json');
const readLinks = () => (fs.existsSync(linksFile) ? JSON.parse(fs.readFileSync(linksFile, 'utf8')) : []);
const writeLinks = (l) => (fs.mkdirSync(path.dirname(linksFile), {recursive: true}), fs.writeFileSync(linksFile, JSON.stringify(l, null, 2)));

export const listLinks = readLinks;
export function saveLink({url, note}) {
  if (!/^https?:\/\/\S+$/.test(url ?? '')) throw new Error('Paste a full link starting with https://');
  const links = readLinks();
  if (links.some((l) => l.url === url)) throw new Error('That link is already in your Space');
  const item = {id: `link-${Date.now().toString(36)}`, url, platform: platformOf(url), note: typeof note === 'string' ? note.slice(0, 500) : '', createdAt: Date.now(), refId: null};
  writeLinks([item, ...links]);
  return item;
}
export const markStudied = (url, refId) => writeLinks(readLinks().map((l) => (l.url === url ? {...l, refId} : l)));
export const removeLink = (id) => writeLinks(readLinks().filter((l) => l.id !== id));
