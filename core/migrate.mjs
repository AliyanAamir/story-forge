// Projects made before the move to HyperFrames: their scenes are Remotion TSX and their folder carries the old
// renderer's files (src/, scenes/index.ts, a node_modules link, tsconfig.json). On open, prepare() commits the
// project as it was, moves the TSX scenes to legacy/scenes/ (kept for the conversion and for history) and clears the
// old files. The scenes are then rebuilt as HyperFrames scenes by builders when the user asks (Studio.convertScenes):
// until then their clips show a labelled placeholder in the preview and nothing in an export.
import fs from 'node:fs';
import path from 'node:path';
import * as P from './project.mjs';

const legacyDir = (dir) => path.join(dir, 'legacy', 'scenes');
const tsxIn = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => /^[A-Za-z0-9]\w*\.tsx$/.test(f) && f !== 'index.tsx').map((f) => f.slice(0, -4)) : []);

export const needsMigration = (dir) => tsxIn(path.join(dir, 'scenes')).length > 0 || fs.existsSync(path.join(dir, 'src')) || fs.existsSync(path.join(dir, 'scenes', 'index.ts'));

export async function prepare(dir) {
  if (!needsMigration(dir)) return false;
  if (fs.existsSync(path.join(dir, '.git'))) await P.commit(dir, 'Before HyperFrames migration');
  fs.mkdirSync(legacyDir(dir), {recursive: true});
  for (const n of tsxIn(path.join(dir, 'scenes'))) {
    const to = path.join(legacyDir(dir), `${n}.tsx`);
    if (!fs.existsSync(to)) fs.renameSync(path.join(dir, 'scenes', `${n}.tsx`), to);
    else fs.rmSync(path.join(dir, 'scenes', `${n}.tsx`));
  }
  for (const f of ['src', 'tsconfig.json', path.join('scenes', 'index.ts'), path.join('.cache', 'vite')]) fs.rmSync(path.join(dir, f), {recursive: true, force: true});
  try {
    if (fs.lstatSync(path.join(dir, 'node_modules')).isSymbolicLink()) fs.rmSync(path.join(dir, 'node_modules'), {force: true});
  } catch {}
  const p = P.readProject(dir);
  if ((p.version ?? 1) < 2) P.writeProject(dir, {...p, version: 2});
  P.ensureGitignore(dir);
  if (fs.existsSync(path.join(dir, '.git'))) {
    // the old Vite entry was tracked; index.html is generated from now on
    await P.git(dir, 'rm', '-q', '--cached', '--ignore-unmatch', 'index.html').catch(() => {});
    await P.commit(dir, 'Move to HyperFrames: old scenes kept in legacy/scenes');
  }
  return true;
}

// Scenes on the timeline that still exist only as old TSX: [{name, clipId, file}]
export function pending(dir, project) {
  const out = [];
  const seen = new Set();
  for (const c of project.clips ?? []) {
    if (c.type !== 'scene' || !c.scene || seen.has(c.scene)) continue;
    seen.add(c.scene);
    const file = path.join(legacyDir(dir), `${c.scene}.tsx`);
    if (fs.existsSync(file) && !fs.existsSync(P.sceneFile(dir, c.scene))) out.push({name: c.scene, clipId: c.id, file});
  }
  return out;
}

export const isLegacy = (dir, name) => fs.existsSync(path.join(legacyDir(dir), `${name}.tsx`));

// What a builder gets to convert one old scene: its source and how the old kit maps to the new one.
export const conversionNotes = (name, source) => `Convert this scene from the old engine. It was a Remotion (React) scene; write it again as scenes/${name}.html, a HyperFrames scene with the Storyforge kit, so it looks and moves the same: same words, layout, colours, fonts, timing (frames / fps = seconds) and motion. Translate the old kit with the storyforge-scenes skill (references/remotion-mapping.md). Every word stays editable (data-sf-text). Do not keep any React or Remotion code. Old source (legacy/scenes/${name}.tsx, read-only):

\`\`\`tsx
${source}
\`\`\``;
