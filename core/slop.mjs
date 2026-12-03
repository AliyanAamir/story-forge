// AI Slop Killer: the rulebook every check uses, and a free lint that finds the mechanical tells in scene code and
// on the timeline before any model runs. The Slop Killer agent (core/agent.mjs) gets the lint findings plus the
// rendered frames, judges what only eyes can see, and fixes it.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {sceneTexts} from './scenetext.mjs';

// The one rulebook: skills-plugin/skills/anti-slop/SKILL.md. Agents read it from there; the lint reports its rule ids.
const SKILL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills-plugin', 'skills', 'anti-slop', 'SKILL.md');
export const SLOP_RULES = fs.readFileSync(SKILL, 'utf8').replace(/^---[\s\S]*?---\s*/, '').trim();

// words and phrases that read as AI copy (S-40), matched as whole words
const AI_WORDS = ['unlock', 'unleash', 'elevate', 'empower', 'supercharge', 'seamless', 'seamlessly', 'effortless', 'effortlessly', 'revolutionize', 'revolutionise', 'revolutionary', 'game-changer', 'game changer', 'next-level', 'next level', 'next generation', 'cutting-edge', 'state-of-the-art', 'ai-powered', 'ai powered', 'leverage', 'synergy', 'delve', 'embark', 'tapestry', 'realm', 'fast-paced', 'the ultimate', 'like never before', 'say goodbye to', 'look no further', 'redefine', 'transform your', 'the future of', 'unparalleled', 'harness'];
const AI_WORD_RE = new RegExp(`\\b(${AI_WORDS.map((w) => w.replace(/[-\s]/g, '[-\\s]')).join('|')})\\b`, 'i');
const CTA_RE = /^(learn more|get started|discover( more)?|explore( more)?|try (it )?now|find out more|sign up now)[.!]?$/i;
const EMOJI = /\p{Extended_Pictographic}/u;

// [{rule, detail}] for one piece of on-screen copy
export function copySlop(text) {
  const t = String(text ?? '').trim();
  const out = [];
  const add = (rule, detail) => out.push({rule, detail});
  const m = t.match(AI_WORD_RE);
  if (m) add('S-40', `buzzword "${m[0]}"`);
  if (EMOJI.test(t)) add('S-41', 'emoji');
  if ((t.match(/!/g) ?? []).length >= 2) add('S-41', 'stacked exclamation marks');
  if ((t.match(/—/g) ?? []).length >= 2) add('S-41', 'em-dash chain');
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length >= 4 && words.every((w) => /^[A-Z][a-z]/.test(w))) add('S-41', 'Title Case Every Word');
  if (words.length > 14) add('S-23', `${words.length} words on screen at once`);
  if (CTA_RE.test(t)) add('S-42', 'generic call to action');
  if (/\S\s·\s\S.*\s·\s/.test(t) || /\S\s·\s\S/.test(t) && words.length <= 8) add('S-16', 'meta string joined with middle dots');
  return out;
}

// One scene's code: the tells a reader can see without rendering it.
export function lintScene(src, {width = 1080} = {}) {
  const f = [];
  const has = (re) => re.test(src);
  if (has(/backdrop-?filter|backdropFilter|<GlassCard|\bsf-glass\b/)) f.push({rule: 'S-11', detail: 'frosted glass / backdrop blur'});
  if (has(/preset=["'](mesh|aurora)["']|aurora|mesh-gradient|sf-bg-mesh|blob/i)) f.push({rule: 'S-12', detail: 'mesh / aurora / blob gradient background'});
  if (has(/<Particles|<LightSweep|<Glow\b/)) f.push({rule: 'S-13', detail: 'particles / light sweep / glow'});
  if (has(/(#(7c3aed|8b5cf6|a855f7|9333ea|6366f1|7f5af0)|purple|violet)[^;\n]{0,120}(#(06b6d4|22d3ee|14b8a6|2dd4bf|00e5ff)|cyan|teal)/i)) f.push({rule: 'S-10', detail: 'purple-to-teal gradient'});
  if (has(/fontFamily:\s*['"`][^'"`]*\bInter\b|font\(['"]Inter|font-family:\s*['"]?Inter\b/)) f.push({rule: 'S-20', detail: 'Inter / default font'});
  if (has(/Math\.random|@keyframes|(?<![\w-])animation\s*:|transition\s*:\s*['"`]|(?<![\w-])transition\s*:\s*[a-z]/)) f.push({rule: 'S-02', detail: 'non-deterministic or CSS animation (renders differently every time)'});
  const sizes = [...src.matchAll(/(?:fontSize\s*[:=]\s*\{?|font-size\s*:)\s*(\d{1,3})(?:px)?\b/g)].map((m) => Number(m[1]));
  const tiny = sizes.filter((s) => s < Math.round(32 * (width / 1080)));
  if (tiny.length) f.push({rule: 'S-21', detail: `small text (${[...new Set(tiny)].join(', ')}px): fine for a corner label, not for anything the viewer must read`});
  const interps = (src.match(/interpolate\(|\.(?:to|fromTo)\(/g) ?? []).length;
  const eased = (src.match(/easing|Easing\.|spring\(|useSpring|tween\(|useTween|ease\.|<Reveal|<KineticText|ease\s*:\s*['"](?!none|linear)|sf\.(reveal|kinetic|scribble|text3d|highlight|bars|counter)/g) ?? []).length;
  if (interps >= 2 && !eased) f.push({rule: 'S-31', detail: 'only linear motion (no easing or springs anywhere)'});
  const shadows = (src.match(/boxShadow|drop-shadow|textShadow|box-shadow|text-shadow/g) ?? []).length;
  if (shadows >= 5) f.push({rule: 'S-14', detail: `${shadows} shadows (soft shadow on everything)`});
  const tracked = (src.match(/textTransform:\s*['"]uppercase['"][^}]{0,200}letterSpacing:\s*['"]?(0?\.[2-9]|[1-9])\d*(em)?|letterSpacing:\s*['"]?(0?\.[2-9]|[1-9])\d*(em)?[^}]{0,200}textTransform:\s*['"]uppercase/g) ?? []).length;
  if (tracked >= 2) f.push({rule: 'S-16', detail: `${tracked} tracked ALL-CAPS labels (template eyebrows)`});
  try {
    const texts = sceneTexts(src);
    const arrows = texts.filter((t) => /[→↗]\s*$/.test(t.value)).length;
    if (arrows >= 2) f.push({rule: 'S-16', detail: `"→" on ${arrows} labels`});
    for (const t of texts) for (const c of copySlop(t.value)) f.push({rule: c.rule, detail: `${c.detail}: "${t.value.slice(0, 60)}"`, field: t.value});
  } catch {
    // a scene that does not parse is the builder's problem; the render check catches it
  }
  return f;
}

const per30 = (n, seconds) => (n * 30) / Math.max(seconds, 10);

// The timeline: effect budgets, transition and sound-effect spam, copy in text clips.
export function lintTimeline(p) {
  const f = [];
  const secs = Math.max(1, ...p.clips.map((c) => c.start + c.duration)) / (p.fps || 30);
  const main = p.clips.filter((c) => ['video', 'image', 'scene'].includes(c.type) && !c.alpha);
  const cuts = main.filter((c) => main.some((x) => x.track === c.track && x.start + x.duration === c.start));
  const withT = cuts.filter((c) => c.transitionIn);
  if (cuts.length >= 4 && withT.length / cuts.length > 0.85) f.push({rule: 'S-32', detail: `a transition on ${withT.length} of ${cuts.length} cuts: most cuts should be clean`});
  const types = withT.map((c) => c.transitionIn.type);
  const flashy = types.filter((t) => ['glitch', 'flash', 'whip', 'whip-up', 'zoom'].includes(t)).length;
  if (per30(flashy, secs) > 4) f.push({rule: 'S-32', detail: `${flashy} glitch/flash/whip/zoom transitions: used as filler`});
  if (types.length >= 4 && new Set(types).size === 1) f.push({rule: 'S-32', detail: `the same transition (${types[0]}) on every cut`});
  const sfx = p.clips.filter((c) => c.role === 'sfx');
  if (per30(sfx.length, secs) > 8) f.push({rule: 'S-33', detail: `${sfx.length} sound effects in ${secs.toFixed(0)}s: whooshes everywhere`, ids: sfx.map((c) => c.id)});
  const fx = p.clips.flatMap((c) => (c.fx ?? []).map((x) => ({...x, clip: c.id})));
  const count = (t) => fx.filter((x) => x.type === t).length;
  if (per30(count('impact'), secs) > 5) f.push({rule: 'S-34', detail: `${count('impact')} impact frames: on every beat, so none land`});
  if (count('aura') > 3) f.push({rule: 'S-34', detail: `${count('aura')} aura moments: keep it for the hero's 1-3 best`});
  // S-35: a showy effect is a one-off. Seen twice it is a template, so each kind appears once per video
  // (a cut-out twin carries its clip's effect, so it is not counted again; a clean punch may land up to three times)
  const once = (label, n, max = 1) => { if (n > max) f.push({rule: 'S-35', detail: `${label} used ${n} times: use it once and give the other moments a different treatment`}); };
  for (const t of new Set(types)) once(`the ${t.replace('shader:', '')} transition`, types.filter((x) => x === t).length);
  const own = p.clips.filter((c) => !c.matteOf).flatMap((c) => c.fx ?? []);
  for (const st of ['mono', 'invert', 'tint']) once(`${st} impact frames`, own.filter((x) => x.type === 'impact' && (x.style ?? 'mono') === st).length);
  once('the punch hit', own.filter((x) => x.type === 'impact' && x.style === 'punch').length, 3);
  for (const t of ['streak', 'glow']) once(`the light ${t}`, own.filter((x) => x.type === t).length);
  for (const t of ['aura', 'blank']) once(`${t} frames`, fx.filter((x) => x.type === t).length);
  const sceneUse = p.clips.filter((c) => c.type === 'scene').map((c) => c.scene);
  for (const n of new Set(sceneUse)) once(`the scene ${n}`, sceneUse.filter((x) => x === n).length);
  const titles = p.clips.filter((c) => c.textFx);
  if (titles.length > 3) f.push({rule: 'S-34', detail: `${titles.length} 3D sparkle titles: only the hook and the payoff`});
  if ((p.look?.grain ?? 0) > 0.5 || (p.look?.vignette ?? 0) > 0.6) f.push({rule: 'S-34', detail: 'heavy grain or vignette'});
  for (const c of p.clips.filter((x) => x.type === 'text')) for (const s of copySlop(c.text)) f.push({rule: s.rule, detail: `${s.detail}: "${String(c.text).slice(0, 60)}"`, clip: c.id});
  const fonts = new Set(p.clips.filter((c) => c.type === 'text' && c.font).map((c) => c.font));
  if (fonts.size > 3) f.push({rule: 'S-20', detail: `${fonts.size} different fonts in text clips`});
  return f;
}

// Everything the lint finds in a project folder: per scene clip, and on the timeline.
export function lintProject(dir, p) {
  const out = [];
  const scenes = [...new Set(p.clips.filter((c) => c.type === 'scene').map((c) => c.scene))];
  for (const s of scenes) {
    const file = path.join(dir, 'scenes', `${s}.html`);
    if (!fs.existsSync(file)) continue;
    const clip = p.clips.find((c) => c.type === 'scene' && c.scene === s);
    for (const x of lintScene(fs.readFileSync(file, 'utf8'), {width: p.width})) out.push({where: `scene ${s} (clip ${clip.id})`, clip: clip.id, ...x});
  }
  for (const x of lintTimeline(p)) out.push({where: x.clip ? `text clip ${x.clip}` : 'timeline', ...x});
  return out;
}
