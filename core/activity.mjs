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
  // test runs must not write fake agents and errors into the user's real log
  if (process.env.NODE_TEST_CONTEXT && !process.env.STORYFORGE_PROJECTS) return line;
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

// Plan usage and skill use per agent role over the last `days` days, from the runs' own reports.
// tokens: fresh input + cache writes + output (what weighs on plan limits most); cacheRead is listed apart.
export function usageSummary({days = 7} = {}) {
  const since = Date.now() - days * 86400000;
  const all = listActions({limit: 50000}).filter((a) => a.at >= since);
  const roles = {};
  const skills = {};
  const role = (r) => (roles[r ?? 'other'] ??= {runs: 0, tokens: 0, cacheRead: 0, skillLoads: 0, offered: 0, offeredRuns: 0, models: {}, limitHits: 0});
  for (const a of all) {
    const r = role(a.role);
    if (a.kind === 'start') r.runs++;
    if (a.kind === 'start' && a.model) r.models[a.model] = (r.models[a.model] ?? 0) + 1;
    if (a.kind === 'init') (r.offered += a.skills?.length ?? 0), r.offeredRuns++;
    // older runs logged a skill load as a plain tool call
    if (a.kind === 'skill' || (a.kind === 'tool' && /^Skill\b/.test(a.detail ?? ''))) {
      r.skillLoads++;
      const n = (a.detail ?? '').replace(/^Skill\s*/, '').trim() || '(unknown)';
      skills[n] = (skills[n] ?? 0) + 1;
    }
    if ((a.kind === 'done' || a.kind === 'error') && a.usage) {
      r.tokens += (a.usage.input ?? 0) + (a.usage.cacheWrite ?? 0) + (a.usage.output ?? 0);
      r.cacheRead += a.usage.cacheRead ?? 0;
    }
    if (a.kind === 'error' && /hit your .*limit|usage credits/i.test(a.detail ?? '')) r.limitHits++;
  }
  return {
    days,
    roles: Object.entries(roles).filter(([, v]) => v.runs).map(([name, v]) => ({name, ...v, avgOffered: v.offeredRuns ? Math.round((v.offered / v.offeredRuns) * 10) / 10 : null})).sort((a, b) => b.tokens - a.tokens || b.runs - a.runs),
    skills: Object.entries(skills).sort((a, b) => b[1] - a[1]).map(([name, loads]) => ({name, loads})),
  };
}
