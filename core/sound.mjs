// Offline sound engine: composes original music beds and synthesizes sound effects as WAV files.
// Everything is deterministic for a given seed, so a re-render sounds the same.
import fs from 'node:fs';
import path from 'node:path';

const SR = 44100;

// ---------- primitives ----------
const rng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const hash = (s) => [...String(s)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const bus = (n) => [new Float32Array(n), new Float32Array(n)];

// RBJ biquad, cutoff may change per block
function biquad(type, f, q = 0.707, gainDb = 0) {
  let b0, b1, b2, a1, a2;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const set = (freq) => {
    const w = (2 * Math.PI * Math.min(freq, SR * 0.45)) / SR;
    const cs = Math.cos(w), sn = Math.sin(w), al = sn / (2 * q), A = 10 ** (gainDb / 40);
    let n0, n1, n2, d0, d1, d2;
    if (type === 'lp') [n0, n1, n2, d0, d1, d2] = [(1 - cs) / 2, 1 - cs, (1 - cs) / 2, 1 + al, -2 * cs, 1 - al];
    else if (type === 'hp') [n0, n1, n2, d0, d1, d2] = [(1 + cs) / 2, -(1 + cs), (1 + cs) / 2, 1 + al, -2 * cs, 1 - al];
    else if (type === 'bp') [n0, n1, n2, d0, d1, d2] = [al, 0, -al, 1 + al, -2 * cs, 1 - al];
    else [n0, n1, n2, d0, d1, d2] = [1 + al * A, -2 * cs, 1 - al * A, 1 + al / A, -2 * cs, 1 - al / A]; // peak
    [b0, b1, b2, a1, a2] = [n0 / d0, n1 / d0, n2 / d0, d1 / d0, d2 / d0];
  };
  set(f);
  const run = (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
  run.set = set;
  return run;
}

// Freeverb-style stereo reverb
function reverb(L, R, {size = 0.84, damp = 0.25, wet = 1} = {}) {
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const alls = [556, 441, 341, 225];
  const make = (spread) => ({
    c: combs.map((d) => ({buf: new Float32Array(Math.round((d + spread) * SR / 44100)), i: 0, f: 0})),
    a: alls.map((d) => ({buf: new Float32Array(Math.round((d + spread) * SR / 44100)), i: 0})),
  });
  const chans = [make(0), make(23)];
  const outL = new Float32Array(L.length), outR = new Float32Array(L.length);
  for (let n = 0; n < L.length; n++) {
    const inp = (L[n] + R[n]) * 0.015;
    for (let ch = 0; ch < 2; ch++) {
      const s = chans[ch];
      let acc = 0;
      for (const c of s.c) {
        const y = c.buf[c.i];
        c.f = y * (1 - damp) + c.f * damp;
        c.buf[c.i] = inp + c.f * size;
        c.i = (c.i + 1) % c.buf.length;
        acc += y;
      }
      for (const a of s.a) {
        const b = a.buf[a.i];
        const y = -acc + b;
        a.buf[a.i] = acc + b * 0.5;
        a.i = (a.i + 1) % a.buf.length;
        acc = y;
      }
      (ch ? outR : outL)[n] = acc * wet;
    }
  }
  return [outL, outR];
}

const add = (dst, src, gain = 1, at = 0) => {
  for (let ch = 0; ch < 2; ch++) for (let i = 0; i < src[ch].length && at + i < dst[ch].length; i++) if (at + i >= 0) dst[ch][at + i] += src[ch][i] * gain;
};
const pan = (mono, p = 0) => {
  const l = Math.cos(((p + 1) * Math.PI) / 4), r = Math.sin(((p + 1) * Math.PI) / 4);
  return [mono.map((v) => v * l), mono.map((v) => v * r)];
};

// ---------- instruments (mono Float32Arrays) ----------
const kick = (vel = 1, {tone = 48, len = 0.42, punch = 1} = {}) => {
  const n = Math.round(len * SR), o = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = tone + (tone * 3.2 - tone) * Math.exp(-t * 38);
    ph += (2 * Math.PI * f) / SR;
    const amp = Math.exp(-t * (1 / len) * 3.2);
    const click = i < SR * 0.004 ? (1 - i / (SR * 0.004)) * 0.5 * punch : 0;
    o[i] = Math.tanh((Math.sin(ph) * amp + click) * 1.6) * vel;
  }
  return o;
};
const noiseHit = (r, len, type, freq, q, decay, vel = 1) => {
  const n = Math.round(len * SR), o = new Float32Array(n), flt = biquad(type, freq, q);
  for (let i = 0; i < n; i++) o[i] = flt(r() * 2 - 1) * Math.exp(-(i / SR) * decay) * vel;
  return o;
};
const clap = (r, vel = 1) => {
  const n = Math.round(0.32 * SR), o = new Float32Array(n), flt = biquad('bp', 1300, 1.1);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const bursts = [0, 0.011, 0.022].reduce((a, d) => a + (t >= d ? Math.exp(-(t - d) * (d === 0.022 ? 14 : 160)) : 0), 0);
    o[i] = flt(r() * 2 - 1) * bursts * 0.9 * vel;
  }
  return o;
};
const snare = (r, vel = 1) => {
  const n = Math.round(0.28 * SR), o = new Float32Array(n), flt = biquad('bp', 2400, 0.8);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (2 * Math.PI * (190 + 60 * Math.exp(-t * 60))) / SR;
    o[i] = (flt(r() * 2 - 1) * Math.exp(-t * 17) * 0.8 + Math.sin(ph) * Math.exp(-t * 30) * 0.6) * vel;
  }
  return o;
};
const hat = (r, open = false, vel = 1) => noiseHit(r, open ? 0.3 : 0.06, 'hp', 7800, 0.7, open ? 9 : 60, vel * 0.55);

// supersaw-ish voice with filter envelope
function synthNote(freq, len, {wave = 'saw', voices = 3, detune = 0.12, cutoff = 2000, cutEnv = 0, cutDecay = 6, q = 0.8, a = 0.005, d = 0.2, s = 0.7, rel = 0.2, vel = 1, fm = 0, glideFrom} = {}) {
  const n = Math.round((len + rel) * SR), o = new Float32Array(n), flt = biquad('lp', cutoff, q);
  const ph = new Float64Array(voices).map((_, k) => k * 0.37);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if (i % 32 === 0) flt.set(cutoff + cutEnv * Math.exp(-t * cutDecay));
    const f = glideFrom ? freq + (glideFrom - freq) * Math.exp(-t * 18) : freq;
    let v = 0;
    for (let k = 0; k < voices; k++) {
      const fk = f * 2 ** (((k - (voices - 1) / 2) * detune) / 12);
      ph[k] += fk / SR;
      const p = ph[k] % 1;
      if (wave === 'saw') v += 2 * p - 1;
      else if (wave === 'square') v += p < 0.5 ? 1 : -1;
      else if (wave === 'tri') v += 4 * Math.abs(p - 0.5) - 1;
      else v += Math.sin(2 * Math.PI * p + fm * Math.sin(2 * Math.PI * p) * Math.exp(-t * 3));
    }
    const env = t < a ? t / a : t < a + d ? 1 - (1 - s) * ((t - a) / d) : t < len ? s : s * Math.max(0, 1 - (t - len) / rel);
    o[i] = flt(v / Math.sqrt(voices)) * env * vel;
  }
  return o;
}
const keys = (freq, len, vel) => synthNote(freq, len, {wave: 'sine', voices: 1, fm: 1.6, cutoff: 6000, a: 0.003, d: 0.9, s: 0.25, rel: 0.35, vel});
const sub808 = (freq, len, vel, glideFrom) => {
  const o = synthNote(freq, len, {wave: 'sine', voices: 1, cutoff: 900, a: 0.002, d: len, s: 0.6, rel: 0.12, vel, glideFrom});
  for (let i = 0; i < o.length; i++) o[i] = Math.tanh(o[i] * 2.2) * 0.8;
  return o;
};

// ---------- moods ----------
// chords are scale degrees in a key; each chord is a set of midi notes
const CHORDS = {
  minor: {i: [0, 3, 7], VI: [-4, 0, 3], III: [3, 7, 10], VII: [-2, 2, 5], iv: [5, 8, 12], v: [7, 10, 14], V: [7, 11, 14]},
  major: {I: [0, 4, 7], V: [-5, -1, 2], vi: [-3, 0, 4], IV: [-7, -3, 0], ii: [2, 5, 9], iii: [4, 7, 11]},
};
export const MOODS = {
  driving: {bpm: 122, root: 57, scale: 'minor', prog: ['i', 'VI', 'III', 'VII'], drums: 'four', bass: 'offbeat', lead: 'arp16', pad: true, swing: 0},
  uplifting: {bpm: 112, root: 60, scale: 'major', prog: ['I', 'V', 'vi', 'IV'], drums: 'pop', bass: 'root', lead: 'keys8', pad: true, swing: 0},
  chill: {bpm: 84, root: 62, scale: 'minor', prog: ['i', 'iv', 'VII', 'III'], drums: 'boombap', bass: 'sub', lead: 'keys', pad: true, swing: 0.58, vinyl: true},
  tense: {bpm: 96, root: 50, scale: 'minor', prog: ['i', 'i', 'VI', 'V'], drums: 'pulse', bass: 'pulse16', lead: 'none', pad: true, swing: 0},
  hype: {bpm: 140, root: 53, scale: 'minor', prog: ['i', 'VI', 'III', 'VII'], drums: 'trap', bass: '808', lead: 'arp8', pad: true, swing: 0},
  cinematic: {bpm: 90, root: 50, scale: 'minor', prog: ['i', 'VI', 'III', 'VII'], drums: 'cine', bass: 'sub', lead: 'none', pad: true, swing: 0, big: true},
};
export const MOOD_NAMES = Object.keys(MOODS);

/**
 * Compose an original music bed.
 * seconds: exact length. drops: seconds where the track hits full energy (a riser and a short drum stop lead into each).
 * energy: 'low' keeps it sparse under dense talking, 'high' is full. Returns {L, R, bpm, beats, bars}.
 */
export function compose({mood = 'driving', seconds = 30, bpm, drops = [], energy = 'medium', seed = 1} = {}) {
  const m = MOODS[mood] ?? MOODS.driving;
  const tempo = bpm ?? m.bpm;
  const beat = 60 / tempo, bar = beat * 4, step = beat / 4;
  const n = Math.round(seconds * SR);
  const r = rng(hash(`${mood}${seed}`));
  const drums = bus(n), bass = bus(n), music = bus(n), fx = bus(n);
  const bars = Math.ceil(seconds / bar);
  const dropBars = new Set(drops.map((s) => Math.round(s / bar)).filter((b) => b > 0 && b < bars));
  const breakBar = dropBars.size ? -1 : bars >= 12 ? Math.round(bars * 0.6) : -1;
  // energy per bar: 1 intro, 2 groove, 3 full
  const level = (b) => {
    if (b >= bars - 1 && bars > 2) return 1;
    if (dropBars.size) {
      const next = [...dropBars].filter((d) => d <= b).pop();
      return next === undefined ? (b === 0 ? 1 : 2) : 3;
    }
    if (b === breakBar || b === breakBar + 1) return 1.5;
    return b === 0 ? (energy === 'high' ? 2 : 1.5) : energy === 'low' ? 2 : 3;
  };
  const at = (t) => Math.round(t * SR);
  const sw = (i) => (m.swing && i % 2 === 1 ? (m.swing - 0.5) * step * 2 : 0);
  const kickAt = [];
  const chordsTbl = CHORDS[m.scale];

  for (let b = 0; b < bars; b++) {
    const L = level(b);
    const t0 = b * bar;
    const chord = chordsTbl[m.prog[b % m.prog.length]].map((x) => x + m.root);
    const rootNote = chord[0] - 12;
    const fill = dropBars.has(b + 1) || b === breakBar + 1; // bar before a drop / after a break: build-up
    // ---- drums
    for (let s16 = 0; s16 < 16; s16++) {
      const t = t0 + s16 * step + sw(s16);
      if (t >= seconds) break;
      const beatN = Math.floor(s16 / 4);
      const lastBeat = fill && s16 >= 12;
      if (L >= 2 && !lastBeat) {
        let k = false;
        if (m.drums === 'four' || m.drums === 'pulse') k = s16 % 4 === 0;
        else if (m.drums === 'pop') k = s16 === 0 || s16 === 8 || s16 === 10;
        else if (m.drums === 'boombap') k = s16 === 0 || s16 === 7 || s16 === 10;
        else if (m.drums === 'trap') k = s16 === 0 || s16 === 3 || s16 === 10 || (b % 2 === 1 && s16 === 14);
        else if (m.drums === 'cine') k = s16 === 0 || s16 === 8;
        if (k) {
          add(drums, pan(kick(0.95, {tone: m.drums === 'trap' ? 44 : 50, len: m.drums === 'cine' ? 0.9 : 0.42})), 1, at(t));
          kickAt.push(t);
        }
      }
      if (L >= 2.5 || (L >= 2 && energy !== 'low')) {
        const backbeat = m.drums === 'trap' || m.drums === 'cine' ? s16 === 8 : s16 === 4 || s16 === 12;
        if (backbeat && !lastBeat) add(drums, pan(m.drums === 'boombap' ? snare(r, 0.8) : clap(r, 0.85), 0), 0.9, at(t));
      }
      if (L >= 1.5) {
        const v = 0.5 + r() * 0.25;
        if (m.drums === 'trap') {
          const roll = s16 >= 12 && b % 2 === 1;
          if (s16 % 2 === 0 || roll) add(drums, pan(hat(r, false, v), 0.25), 0.7, at(t));
          if (roll) add(drums, pan(hat(r, false, v * 0.7), 0.25), 0.6, at(t + step / 2));
        } else if (m.drums === 'cine') {
          if (L >= 3 && s16 % 4 === 2) add(drums, pan(hat(r, false, v), 0.2), 0.5, at(t));
        } else if (s16 % 4 === 2) add(drums, pan(hat(r, m.drums === 'four' && s16 === 14 && L >= 3, v), 0.3), 0.75, at(t));
        else if (L >= 3 && s16 % 2 === 1) add(drums, pan(hat(r, false, v * 0.55), -0.3), 0.5, at(t));
      }
      if (fill && s16 >= 12 && L >= 2) add(drums, pan(snare(r, 0.25 + (s16 - 12) * 0.12), 0), 0.6, at(t)); // snare roll into the drop
      void beatN;
    }
    // ---- bass
    if (L >= 2) {
      const f = mtof(rootNote);
      if (m.bass === 'offbeat') for (let q = 0; q < 4; q++) add(bass, pan(synthNote(f, step * 1.6, {wave: 'saw', voices: 2, detune: 0.08, cutoff: 260, cutEnv: 900, cutDecay: 14, q: 1.2, d: 0.08, s: 0.6, rel: 0.04, vel: 0.55})), 1, at(t0 + q * beat + beat / 2));
      else if (m.bass === 'root') for (const [o, len] of [[0, beat * 1.5], [beat * 2, beat * 1.2], [beat * 3.5, beat * 0.4]]) add(bass, pan(synthNote(f, len, {wave: 'saw', voices: 2, detune: 0.06, cutoff: 380, cutEnv: 600, cutDecay: 8, d: 0.2, s: 0.7, rel: 0.05, vel: 0.5})), 1, at(t0 + o));
      else if (m.bass === 'pulse16') for (let s16 = 0; s16 < 16; s16++) add(bass, pan(synthNote(f, step * 0.7, {wave: 'saw', voices: 1, cutoff: 300, cutEnv: 500 + 300 * (s16 % 4 === 0), cutDecay: 20, d: 0.05, s: 0.5, rel: 0.02, vel: s16 % 4 === 0 ? 0.55 : 0.38})), 1, at(t0 + s16 * step));
      else if (m.bass === '808') {
        const prev = mtof(chordsTbl[m.prog[(b + m.prog.length - 1) % m.prog.length]][0] + m.root - 12);
        add(bass, pan(sub808(f, bar * 0.55, 0.85, b ? prev : undefined)), 1, at(t0));
        add(bass, pan(sub808(f, bar * 0.3, 0.7)), 1, at(t0 + beat * 2.5));
      } else add(bass, pan(synthNote(f, bar * 0.9, {wave: 'sine', voices: 1, cutoff: 500, a: 0.01, d: 0.4, s: 0.8, rel: 0.2, vel: 0.6})), 1, at(t0));
    }
    // ---- pad (always, quiet in intro)
    if (m.pad) for (const [k, note] of chord.entries()) add(music, pan(synthNote(mtof(note), bar, {wave: 'saw', voices: 3, detune: 0.18, cutoff: L >= 3 ? 1700 : 900, q: 0.6, a: 0.35, d: 0.6, s: 0.8, rel: 0.6, vel: 0.13}), (k - 1) * 0.6), 1, at(t0));
    // ---- lead
    if (L >= 2.5 || (L >= 2 && m.lead.startsWith('keys'))) {
      const tones = [...chord, chord[0] + 12, chord[1] + 12];
      if (m.lead === 'arp16' || m.lead === 'arp8') {
        const every = m.lead === 'arp16' ? 1 : 2;
        const pattern = [0, 2, 1, 3, 2, 4, 1, 3];
        for (let s16 = 0; s16 < 16; s16 += every) add(music, pan(synthNote(mtof(tones[pattern[(s16 / every) % 8]] + 12), step * every * 0.8, {wave: 'saw', voices: 2, detune: 0.1, cutoff: 700, cutEnv: 3200, cutDecay: 18, a: 0.002, d: 0.12, s: 0.2, rel: 0.08, vel: 0.2}), s16 % 4 < 2 ? -0.4 : 0.4), 1, at(t0 + s16 * step + sw(s16)));
      } else if (m.lead === 'keys8') {
        for (const o of [0, 1.5, 2.5, 3.5]) for (const note of chord) add(music, pan(keys(mtof(note + 12), beat * 0.6, 0.12)), 1, at(t0 + o * beat));
      } else if (m.lead === 'keys') {
        for (const [o, len] of [[0, beat * 2.5], [beat * 2.75, beat]]) for (const [k, note] of [...chord, chord[0] + 10].entries()) add(music, pan(keys(mtof(note), len, 0.13), (k - 1.5) * 0.3), 1, at(t0 + o + k * 0.012));
      }
    }
    // ---- riser + downlifter around drops
    if (fill) {
      const len = bar;
      const ns = Math.round(len * SR), o = new Float32Array(ns), flt = biquad('bp', 400, 2);
      for (let i = 0; i < ns; i++) {
        const t = i / ns;
        if (i % 64 === 0) flt.set(300 + 7000 * t * t);
        o[i] = flt(r() * 2 - 1) * t * t * 0.7;
      }
      add(fx, pan(o), 1, at(t0));
    }
    if (dropBars.has(b)) add(fx, pan(kick(1, {tone: 38, len: 1.4, punch: 0.4})), 0.6, at(t0)); // impact on the drop
  }

  // sidechain: bass and pads dip on each kick
  const duck = new Float32Array(n).fill(1);
  for (const t of kickAt) {
    const s = at(t);
    for (let i = 0; i < SR * 0.22 && s + i < n; i++) duck[s + i] = Math.min(duck[s + i], 1 - 0.55 * Math.exp(-(i / SR) * 14));
  }
  for (const b2 of [bass, music]) for (let ch = 0; ch < 2; ch++) for (let i = 0; i < n; i++) b2[ch][i] *= duck[i];
  // vinyl crackle for lo-fi
  if (m.vinyl) for (let i = 0; i < n; i++) if (r() < 0.0004) for (let k = 0; k < 40 && i + k < n; k++) (music[0][i + k] += (r() - 0.5) * 0.06 * Math.exp(-k / 6), music[1][i + k] += (r() - 0.5) * 0.06 * Math.exp(-k / 6));

  // music bus: leave a pocket for the voice (dip 1.5-3 kHz) and send to reverb
  const pocket = [biquad('peak', 2200, 0.9, -4), biquad('peak', 2200, 0.9, -4)];
  for (let ch = 0; ch < 2; ch++) for (let i = 0; i < n; i++) music[ch][i] = pocket[ch](music[ch][i]);
  const [rl, rr] = reverb(music[0].map((v, i) => v + drums[0][i] * 0.15), music[1].map((v, i) => v + drums[1][i] * 0.15), {size: m.big ? 0.9 : 0.82, damp: 0.3});
  const out = bus(n);
  const hp = [biquad('hp', 30), biquad('hp', 30)];
  for (let ch = 0; ch < 2; ch++) {
    for (let i = 0; i < n; i++) {
      const v = drums[ch][i] * 0.9 + bass[ch][i] * 0.85 + music[ch][i] + fx[ch][i] * 0.5 + (ch ? rr : rl)[i] * (m.big ? 0.9 : 0.55);
      out[ch][i] = hp[ch](v);
    }
  }
  // fade the tail, then master: soft clip and normalise
  const fade = Math.min(n, Math.round(SR * Math.min(2, seconds * 0.15)));
  for (let ch = 0; ch < 2; ch++) for (let i = 0; i < fade; i++) out[ch][n - 1 - i] *= i / fade;
  master(out, -17);
  const beats = [];
  for (let t = 0; t < seconds; t += beat) beats.push(+t.toFixed(3));
  return {L: out[0], R: out[1], bpm: tempo, beats, bars: beats.filter((_, i) => i % 4 === 0), drops: [...dropBars].map((b) => +(b * bar).toFixed(3))};
}

// soft clip + loudness normalise to roughly `lufs` (RMS-based) with a -1 dBFS ceiling
function master([L, R], lufs = -14) {
  let sum = 0;
  for (let i = 0; i < L.length; i++) sum += L[i] * L[i] + R[i] * R[i];
  const rms = Math.sqrt(sum / (2 * L.length)) || 1e-9;
  const g = 10 ** ((lufs + 3) / 20) / rms;
  for (const ch of [L, R]) for (let i = 0; i < ch.length; i++) ch[i] = Math.tanh(ch[i] * g) * 0.89;
}

// ---------- sound effects ----------
// peak = seconds from the file start to the moment the effect "lands" (place that on the cut)
export const SFX = {
  whoosh: {len: 0.7, peak: 0.42}, swish: {len: 0.32, peak: 0.18}, riser: {len: 2, peak: 2}, impact: {len: 1.6, peak: 0.01}, boom: {len: 2.2, peak: 0.01},
  pop: {len: 0.16, peak: 0.005}, click: {len: 0.05, peak: 0.002}, ding: {len: 1.4, peak: 0.005}, glitch: {len: 0.42, peak: 0.05}, tick: {len: 0.04, peak: 0.002},
  typing: {len: 1.2, peak: 0.01}, sparkle: {len: 0.9, peak: 0.02}, 'bass-drop': {len: 1.8, peak: 0.01}, reverse: {len: 1.2, peak: 1.2},
};
export const SFX_NAMES = Object.keys(SFX);

export function sfx(kind, {seed = 1, len} = {}) {
  const spec = SFX[kind];
  if (!spec) throw new Error(`Unknown sound effect ${kind}. Use one of ${SFX_NAMES.join(', ')}`);
  const r = rng(hash(`${kind}${seed}`));
  const dur = len ?? spec.len;
  const n = Math.round(dur * SR);
  const out = bus(n);
  const env = (i, peak, rise = 2, fall = 3) => {
    const t = i / n, p = peak / dur;
    return t < p ? (t / p) ** rise : Math.exp(-((t - p) / (1 - p + 1e-6)) * fall * 2.5);
  };
  if (kind === 'whoosh' || kind === 'swish') {
    const f1 = biquad('bp', 500, 1.4), f2 = biquad('bp', 500, 1.4);
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const c = 250 * (kind === 'swish' ? 3 : 1) + 5200 * Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 2;
      if (i % 32 === 0) (f1.set(c), f2.set(c * 1.04));
      const e = env(i, spec.peak, 2.2, 4) * 0.9;
      const p = -0.8 + 1.6 * t;
      out[0][i] = f1(r() * 2 - 1) * e * Math.cos(((p + 1) * Math.PI) / 4);
      out[1][i] = f2(r() * 2 - 1) * e * Math.sin(((p + 1) * Math.PI) / 4);
    }
  } else if (kind === 'riser' || kind === 'reverse') {
    const f = biquad('bp', 300, 1.6);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      if (i % 32 === 0) f.set(200 + 9000 * t ** 2.2);
      ph += (110 * 2 ** (t * 3)) / SR;
      const v = (f(r() * 2 - 1) * 0.8 + ((ph % 1) * 2 - 1) * 0.18 * (kind === 'riser' ? 1 : 0.4)) * t ** 2.4;
      out[0][i] = v;
      out[1][i] = v * 0.94;
    }
  } else if (kind === 'impact' || kind === 'boom' || kind === 'bass-drop') {
    const low = kind === 'boom' ? 0.75 : 1;
    let ph = 0;
    const nf = biquad('lp', 1800, 0.7);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const f = kind === 'bass-drop' ? 30 + 90 * Math.exp(-t * 2.5) : (42 + 110 * Math.exp(-t * 22)) * low;
      ph += (2 * Math.PI * f) / SR;
      const v = Math.tanh(Math.sin(ph) * Math.exp(-t * (kind === 'bass-drop' ? 1.6 : 2.4)) * 1.8) + nf(r() * 2 - 1) * Math.exp(-t * 18) * 0.6;
      out[0][i] = out[1][i] = v * 0.9;
    }
    const [rl, rr] = reverb(out[0], out[1], {size: 0.88, damp: 0.4});
    for (let i = 0; i < n; i++) (out[0][i] += rl[i] * 0.6, out[1][i] += rr[i] * 0.6);
  } else if (kind === 'pop') {
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      ph += (2 * Math.PI * (300 + 900 * Math.exp(-t * 60))) / SR;
      out[0][i] = out[1][i] = Math.sin(ph) * Math.exp(-t * 38) * 0.9;
    }
  } else if (kind === 'click' || kind === 'tick') {
    const f = biquad('bp', kind === 'tick' ? 4200 : 2600, 2);
    for (let i = 0; i < n; i++) out[0][i] = out[1][i] = f(r() * 2 - 1) * Math.exp(-(i / SR) * 260) * 2.2;
  } else if (kind === 'typing') {
    const f = biquad('bp', 3000, 1.5);
    let next = 0;
    for (let i = 0; i < n; i++) {
      if (i >= next) next = i + Math.round(SR * (0.06 + r() * 0.09));
      const since = i - (next - Math.round(SR * 0.09));
      out[0][i] = out[1][i] = f(r() * 2 - 1) * Math.exp(-Math.max(0, since) / SR * 300) * 1.2;
    }
  } else if (kind === 'ding' || kind === 'sparkle') {
    const notes = kind === 'ding' ? [88] : [88, 91, 95, 100];
    for (const [k, note] of notes.entries()) {
      const s = Math.round(k * 0.07 * SR);
      let ph = 0, mp = 0;
      for (let i = 0; s + i < n; i++) {
        const t = i / SR;
        mp += (mtof(note) * 3.5) / SR;
        ph += mtof(note) / SR;
        const v = Math.sin(2 * Math.PI * ph + 2 * Math.exp(-t * 6) * Math.sin(2 * Math.PI * mp)) * Math.exp(-t * (kind === 'ding' ? 3 : 5)) * 0.5;
        out[0][s + i] += v * (k % 2 ? 0.6 : 1);
        out[1][s + i] += v * (k % 2 ? 1 : 0.6);
      }
    }
  } else if (kind === 'glitch') {
    let i = 0;
    while (i < n) {
      const len2 = Math.round(SR * (0.01 + r() * 0.05));
      const f = 80 + r() * 1800;
      const crush = 2 + Math.floor(r() * 10);
      const loud = r() < 0.8;
      for (let k = 0; k < len2 && i < n; k++, i++) {
        const v = loud ? Math.round(Math.sign(Math.sin((2 * Math.PI * f * k) / SR)) * crush) / crush * 0.45 : 0;
        out[0][i] = v;
        out[1][i] = r() < 0.5 ? v : -v;
      }
    }
  }
  master(out, -16);
  return {L: out[0], R: out[1], peak: spec.peak, seconds: dur};
}

// ---------- files ----------
export function writeWav(file, L, R) {
  const n = L.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(L[i] * 32767))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(R[i] * 32767))), 46 + i * 4);
  }
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, buf);
}
