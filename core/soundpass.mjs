// The Sound Pass: once the picture is locked, read what happens on screen, decide which moments earn a sound
// (fewer, better: a density cap, a minimum gap, never a sound on every cut), and master the export for social
// (-14 LUFS integrated, -1 dBTP). The spot list is pure, so the taste rules are tested without audio.
import fs from 'node:fs';
import path from 'node:path';
import {ff} from './project.mjs';

// transition → effect (null: a soft transition gets no sound)
const TRANSITION_SFX = {whip: 'whoosh', 'whip-up': 'whoosh', zoom: 'swish', flash: 'impact', glitch: 'glitch', blur: null, push: 'swish', crossfade: null, 'light-leak': 'sparkle', dip: null, punch: 'impact', slide: 'swish', 'zoom-through': 'whoosh', glide: 'swish', 'glide-up': 'swish', melt: null};
const FX_SFX = {impact: 'impact', streak: 'whoosh', glow: 'sparkle', aura: null, blank: null};
// story beats (story.json) → effect and weight
const BEAT_SFX = {hook: ['impact', 0.85], turn: ['impact', 0.85], payoff: ['boom', 1], reveal: ['boom', 1], escalation: ['riser', 0.7], build: ['riser', 0.7], cta: ['pop', 0.5]};

export const TARGET = {lufs: -14, truePeak: -1, lra: 11};

// Every moment that could take a sound: {frame, kind, intensity 0-1, why}
export function spotCandidates(p, {story} = {}) {
  const fps = p.fps;
  const out = [];
  const hidden = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id));
  const visual = p.clips.filter((c) => !hidden.has(c.track) && c.type !== 'audio');
  for (const c of visual) {
    const t = c.transitionIn?.type;
    // the transition's middle is where the eye jumps: put the hit there
    if (t && t.startsWith('shader:')) out.push({frame: c.start + Math.floor((c.transitionIn.frames ?? 0) / 2), kind: 'swish', intensity: 0.45, why: `${t.slice(7)} transition`});
    else if (t && TRANSITION_SFX[t]) out.push({frame: c.start + Math.floor((c.transitionIn.frames ?? 0) / 2), kind: TRANSITION_SFX[t], intensity: t === 'flash' || t === 'punch' ? 0.65 : 0.45, why: `${t} transition`});
    for (const f of c.fx ?? []) if (FX_SFX[f.type]) out.push({frame: c.start + f.at, kind: FX_SFX[f.type], intensity: f.type === 'impact' ? 0.8 : 0.5, why: `${f.type} treatment`});
    if (c.textFx) out.push({frame: c.start, kind: 'impact', intensity: 0.8, why: `3D text "${String(c.text ?? '').slice(0, 24)}"`});
    else if (c.type === 'text') out.push({frame: c.start, kind: 'pop', intensity: 0.3, why: `text "${String(c.text ?? '').slice(0, 24)}"`});
    if (c.type === 'scene' && c.start > 0) out.push({frame: c.start, kind: 'pop', intensity: 0.35, why: `graphic ${c.name ?? c.scene ?? ''}`.trim()});
  }
  for (const b of story?.beats ?? []) {
    const m = BEAT_SFX[String(b.name ?? b.beat ?? '').toLowerCase()];
    const at = b.frame ?? (b.at !== undefined ? Math.round(b.at * fps) : undefined);
    if (m && Number.isFinite(at)) out.push({frame: Math.max(0, at), kind: m[0], intensity: m[1], why: `story ${b.name ?? b.beat}`, beat: true});
  }
  return out.filter((s) => s.frame >= 0);
}

// Choose which candidates get a sound. maxPer10s caps density; gap is the minimum spacing; existing = frames that
// already carry an effect (left alone, and nothing new lands on top of them).
export function chooseSpots(cands, {fps = 30, duration, maxPer10s = 2.5, gapSeconds = 0.6, existing = []} = {}) {
  const secs = (duration ?? Math.max(0, ...cands.map((c) => c.frame)) + fps) / fps;
  const cap = Math.max(2, Math.round((secs / 10) * maxPer10s)) - existing.length;
  const gap = Math.round(gapSeconds * fps);
  const taken = [...existing];
  const chosen = [];
  // strongest first; story beats win ties, then earlier moments
  const ranked = [...cands].sort((a, b) => b.intensity - a.intensity || (b.beat ? 1 : 0) - (a.beat ? 1 : 0) || a.frame - b.frame);
  // small moments (pops, soft entrances) never take more than a third of the budget: they are seasoning
  const minorCap = Math.max(1, Math.floor(cap / 3));
  let minor = 0;
  for (const s of ranked) {
    if (chosen.length >= cap) break;
    if (taken.some((f) => Math.abs(f - s.frame) < gap)) continue;
    if (s.intensity < 0.4 && minor++ >= minorCap) continue;
    chosen.push(s);
    taken.push(s.frame);
  }
  // the biggest moment gets a sub layer under it
  const top = chosen.filter((s) => s.intensity >= 0.95);
  const layers = top.map((s) => ({...s, kind: 'bass-drop', intensity: s.intensity * 0.7, why: `${s.why} (sub layer)`, layer: true}));
  return [...chosen, ...layers].sort((a, b) => a.frame - b.frame);
}

// effect level from how big the moment is: small pops sit low, the payoff sits forward
export const volumeFor = (s) => +(0.22 + 0.45 * s.intensity).toFixed(2);

export function readStory(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'story.json'), 'utf8'));
  } catch {
    return null;
  }
}

// cues for Earshot's sync check (earshot timeline --cues): {fps, events: [{f, kind}]}
export function writeCues(dir, p, spots) {
  const file = path.join(dir, '.cache', 'soundpass', 'cues.json');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify({fps: p.fps, events: spots.map((s) => ({f: s.frame, kind: s.kind}))}));
  return file;
}

// Two-pass loudnorm onto the export: the video is copied, only the audio is re-encoded.
export async function master(file, {lufs = TARGET.lufs, truePeak = TARGET.truePeak, lra = TARGET.lra} = {}) {
  const ext = path.extname(file).toLowerCase();
  if (!['.mp4', '.mov', '.m4v', '.webm', '.mkv'].includes(ext)) return {skipped: 'no audio in this format'};
  const {stdout} = await ff('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', file]);
  const audio = (JSON.parse(stdout).streams ?? []).find((s) => s.codec_type === 'audio');
  if (!audio) return {skipped: 'no audio stream'};
  const target = `I=${lufs}:TP=${truePeak}:LRA=${lra}`;
  const first = await ff('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-'], {timeout: 10 * 60 * 1000});
  const m = parseLoudnorm(first.stderr);
  if (!m) throw new Error('Could not measure the loudness of the export');
  // silence stays silence: loudnorm would only amplify noise
  if (m.input_i <= -60) return {skipped: 'silent', before: m.input_i};
  const second = `loudnorm=${target}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true:print_format=json`;
  const tmp = path.join(path.dirname(file), `.master-${Date.now()}${ext}`);
  const codec = ext === '.webm' ? ['-c:a', 'libopus', '-b:a', '192k'] : ['-c:a', 'aac', '-b:a', '256k'];
  try {
    const r = await ff('ffmpeg', ['-y', '-hide_banner', '-nostats', '-i', file, '-map', '0:v?', '-map', '0:a:0', '-c:v', 'copy', '-af', second, '-ar', '48000', ...codec, tmp], {timeout: 10 * 60 * 1000});
    fs.renameSync(tmp, file);
    const after = parseLoudnorm(r.stderr);
    return {before: m.input_i, after: after ? after.output_i : null, truePeak: after ? after.output_tp : null, target: lufs};
  } catch (e) {
    fs.rmSync(tmp, {force: true});
    throw new Error(`Mastering failed: ${String(e?.stderr || e?.message || e).trim().split('\n').pop()}`);
  }
}

export function parseLoudnorm(stderr) {
  const j = String(stderr ?? '').match(/\{[^{}]*"input_i"[^{}]*\}/g)?.pop();
  if (!j) return null;
  const o = JSON.parse(j);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number.isFinite(Number(v)) ? Number(v) : v]));
}
