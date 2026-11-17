// Action directory: every step agents (and you) take, across projects, kept on this Mac as monthly JSONL files.
import fs from 'node:fs';
import path from 'node:path';
import {projectsRoot} from './project.mjs';

const folder = () => path.join(projectsRoot, 'library', 'activity');
const monthFile = (t) => path.join(folder(), `${new Date(t).toISOString().slice(0, 7)}.jsonl`);

// kind: start | tool | note | edit | done | error | spawn | export | restore
export function logAction(entry) {
  const at = Date.now();
  const line = {at, ...entry, ...(entry.detail && {detail: String(entry.detail).slice(0, 600)})};
  try {
    fs.mkdirSync(folder(), {recursive: true});
    fs.appendFileSync(monthFile(at), JSON.stringify(line) + '\n');
  } catch {
    // logging must never break an edit
  }
  return line;
}

// Newest first. Filters: project, agent (name), kind, q (free text), before (timestamp), limit.
export function listActions({project, agent, kind, q, before, limit = 400} = {}) {
  if (!fs.existsSync(folder())) return [];
  const files = fs.readdirSync(folder()).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort().reverse();
  const needle = q?.toLowerCase();
  const out = [];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(folder(), f), 'utf8').split('\n').filter(Boolean).reverse();
    for (const l of lines) {
      let a;
      try {
        a = JSON.parse(l);
      } catch {
        continue;
      }
      if (before && a.at >= before) continue;
      if (project && a.project !== project) continue;
      if (agent && a.agent !== agent) continue;
      if (kind && a.kind !== kind) continue;
      if (needle && !`${a.agent} ${a.detail ?? ''} ${a.project}`.toLowerCase().includes(needle)) continue;
      out.push(a);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export const actionFacets = () => {
  const all = listActions({limit: 5000});
  return {projects: [...new Set(all.map((a) => a.project).filter(Boolean))].sort(), agents: [...new Set(all.map((a) => a.agent).filter(Boolean))].sort(), total: all.length};
};
