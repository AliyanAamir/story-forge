// Colour grading and matte backdrops: the names, limits and checks. The maths lives in template/kit/grade.js,
// the one copy the composition page, the app and the editor all run.
import '../template/kit/grade.js';

export const {PRESETS: GRADE_PRESETS, LIMITS: GRADE_LIMITS, resolve: resolveGrade, tables: gradeTables, neutral: gradeNeutral} = globalThis.SF_GRADE;
export const GRADES = Object.keys(GRADE_PRESETS);
export const GRADE_GUIDE = 'none, clean (a touch more contrast), warm, cool, golden (late sun), teal-orange (blockbuster split), film-warm and film-cool (lifted blacks, soft split-toning: the safe premium choice for talking heads), faded (matte blacks), pastel (soft and bright), moody (darker, muted), night (cold and dark), bleach (hard, low colour), mono, vivid';
const HEX = /^#[0-9a-fA-F]{6}$/;

// the grade fields of a look or of one clip; returns the cleaned object or throws with what is wrong
export function checkGrade(g, fail = (m) => { throw new Error(m); }) {
  if (g == null) return g;
  if (typeof g !== 'object' || Array.isArray(g)) fail('grade must be an object such as {grade: "film-warm", temperature: 0.1}');
  const out = {};
  if (g.grade != null) {
    if (!GRADES.includes(g.grade)) fail(`grade must be one of ${GRADES.join(', ')}`);
    out.grade = g.grade;
  }
  for (const [k, [lo, hi]] of Object.entries(GRADE_LIMITS)) {
    if (g[k] == null) continue;
    if (!Number.isFinite(g[k]) || g[k] < lo || g[k] > hi) fail(`${k} must be ${lo} to ${hi}`);
    out[k] = g[k];
  }
  for (const k of ['shadows', 'highlights']) {
    if (g[k] == null) continue;
    if (!HEX.test(g[k])) fail(`${k} must be a colour like #1f5d6b`);
    out[k] = g[k];
  }
  return out;
}

// Matte backdrop: the room behind the speaker replaced by a clean studio surface, the speaker's cut-out on top.
// seamless = a paper sweep with soft light, flat = one colour, spot = a pool of light with dark edges,
// room = the real room kept but blurred and washed with the colour
export const BACKDROP_STYLES = ['seamless', 'flat', 'spot', 'room', 'grid'];
export function checkBackdrop(b, clip, fail = (m) => { throw new Error(m); }) {
  if (b == null) return b;
  if (typeof b !== 'object' || !HEX.test(b.color ?? '')) fail('backdrop needs a colour like #e9e4da');
  if (clip && clip.type !== 'video') fail('A matte backdrop goes on a video clip of the speaker');
  if (b.style != null && !BACKDROP_STYLES.includes(b.style)) fail(`backdrop.style must be one of ${BACKDROP_STYLES.join(', ')}`);
  if (b.line != null && !HEX.test(b.line)) fail('backdrop.line must be a colour like #5cf2ff');
  if (b.shadow != null && !(Number.isFinite(b.shadow) && b.shadow >= 0 && b.shadow <= 1)) fail('backdrop.shadow must be 0-1');
  for (const k of ['at', 'frames']) if (b[k] != null && !(Number.isInteger(b[k]) && b[k] >= (k === 'at' ? 0 : 1))) fail(`backdrop.${k} must be a whole number of frames`);
  return {color: b.color, ...(b.style && {style: b.style}), ...(b.line && {line: b.line}), ...(b.shadow != null && {shadow: b.shadow}), ...(b.at != null && {at: b.at}), ...(b.frames != null && {frames: b.frames})};
}
