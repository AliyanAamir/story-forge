// Studio skills: a private Claude Code plugin that every Storyforge agent loads.
// The user's own ~/.claude skills stay out of video agents (settingSources: []); only these are offered.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {projectsRoot} from './project.mjs';

const exec = promisify(execFile);
// Two plugins: skills that ship inside the app (read-only) and skills the user adds.
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const builtinDir = path.join(appRoot, 'skills-plugin');
export const PLUGIN = 'my-skills';
export const pluginDir = path.join(projectsRoot, 'skills-plugin');
const skillsDir = path.join(pluginDir, 'skills');

function ensurePlugin() {
  fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), {recursive: true});
  fs.mkdirSync(skillsDir, {recursive: true});
  const manifest = path.join(pluginDir, '.claude-plugin', 'plugin.json');
  if (!fs.existsSync(manifest)) fs.writeFileSync(manifest, JSON.stringify({name: PLUGIN, version: '1.0.0', description: 'Skills added to Storyforge'}, null, 2));
}

// name/description from SKILL.md frontmatter
export function readSkillMeta(file) {
  const text = fs.readFileSync(file, 'utf8');
  const fm = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
  const get = (k) => fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm'))?.[1].trim().replace(/^["']|["']$/g, '');
  return {name: get('name'), description: get('description') ?? text.replace(/^---[\s\S]*?---/, '').trim().split('\n').find(Boolean)?.slice(0, 200) ?? ''};
}

const safeName = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

const scan = (dir, plugin, builtin) =>
  fs.existsSync(path.join(dir, 'skills'))
    ? fs.readdirSync(path.join(dir, 'skills')).filter((n) => fs.existsSync(path.join(dir, 'skills', n, 'SKILL.md'))).sort().map((n) => {
        const meta = readSkillMeta(path.join(dir, 'skills', n, 'SKILL.md'));
        const src = path.join(dir, 'skills', n, '.source');
        return {id: `${plugin}:${n}`, name: n, description: meta.description, builtin, source: fs.existsSync(src) ? fs.readFileSync(src, 'utf8') : null};
      })
    : [];

// Built-in skills first; id is what the SDK `skills` option expects.
export const listSkills = () => [...scan(builtinDir, 'storyforge', true), ...scan(pluginDir, PLUGIN, false)];

// Copies one skill folder (must contain SKILL.md) into the plugin. Returns the installed name.
export function addSkillFolder(src, {source} = {}) {
  const skillFile = path.join(src, 'SKILL.md');
  if (!fs.existsSync(skillFile)) throw new Error(`No SKILL.md in ${path.basename(src)}`);
  const name = safeName(readSkillMeta(skillFile).name || path.basename(src));
  if (!name) throw new Error('Skill has no usable name');
  ensurePlugin();
  const dest = path.join(skillsDir, name);
  fs.rmSync(dest, {recursive: true, force: true});
  // skip VCS data and links that could point outside the skill
  fs.cpSync(src, dest, {recursive: true, filter: (p) => !/(^|\/)\.git(\/|$)/.test(p) && !fs.lstatSync(p).isSymbolicLink()});
  if (source) fs.writeFileSync(path.join(dest, '.source'), source);
  return name;
}

// https://github.com/owner/repo or .../tree/<branch>/<sub/path>: shallow clone, install every SKILL.md under the path.
export function parseRepo(url) {
  const m = String(url).trim().match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^/]+)(?:\/(.+?))?)?\/?$/);
  if (!m) throw new Error('Use a GitHub link like https://github.com/owner/repo or a /tree/branch/folder link');
  return {owner: m[1], repo: m[2], branch: m[3], sub: m[4] ?? ''};
}

export async function addSkillRepo(url) {
  const {owner, repo, branch, sub} = parseRepo(url);
  if (sub.split('/').includes('..')) throw new Error('Bad path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-skill-'));
  try {
    await exec('git', ['clone', '--depth', '1', ...(branch ? ['--branch', branch] : []), `https://github.com/${owner}/${repo}.git`, tmp], {timeout: 120000});
    const root = path.join(tmp, sub);
    if (!fs.existsSync(root)) throw new Error(`${sub} not found in ${owner}/${repo}`);
    const found = [];
    const walk = (d, depth) => {
      if (depth > 4 || found.length >= 20) return;
      if (fs.existsSync(path.join(d, 'SKILL.md'))) return void found.push(d);
      for (const e of fs.readdirSync(d, {withFileTypes: true})) if (e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules') walk(path.join(d, e.name), depth + 1);
    };
    walk(root, 0);
    if (!found.length) throw new Error(`No SKILL.md found in ${owner}/${repo}${sub ? `/${sub}` : ''}`);
    return found.map((d) => addSkillFolder(d, {source: url}));
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

export function removeSkill(name) {
  const n = safeName(name);
  if (!n || !fs.existsSync(path.join(skillsDir, n))) throw new Error(`No skill ${name}`);
  fs.rmSync(path.join(skillsDir, n), {recursive: true, force: true});
}

// SDK options for an agent: load the plugin and enable the given skills (all installed minus disabled).
export function skillOptions(disabled = []) {
  const all = listSkills();
  const ids = all.map((s) => s.id).filter((id) => !disabled.includes(id));
  if (!ids.length) return {};
  const plugins = [builtinDir, pluginDir].filter((d) => fs.existsSync(path.join(d, '.claude-plugin', 'plugin.json'))).map((p) => ({type: 'local', path: p}));
  return {plugins, skills: ids};
}
