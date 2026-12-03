// Earshot (github.com/Leonxlnx/earshot, MIT): sound effects rendered in code from a bank cut to measurements of
// professional motion films, and ears for every sound file (measure, match, realness, timeline, critique).
// It runs locally as `earshot mcp` on stdio; one process stays up so its listening models load once.
// Two jobs here:
//   1. the SFX source: every add_sfx kind is rendered from Earshot's bank with its loudest moment placed on the frame;
//   2. the sound gate: a downloaded or imported effect is measured and heard before it may reach the timeline.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createSdkMcpServer, tool} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';

// add_sfx kinds → Earshot bank categories, best first (the pro_ categories are the ones measured on pro films)
export const BANK = {
  whoosh: ['pro_whoosh_big', 'whoosh_big', 'whoosh_fast'],
  swish: ['swish', 'whoosh_fast', 'swipe'],
  swoosh: ['whoosh_fast', 'swish'],
  riser: ['pro_riser', 'riser'],
  reverse: ['reverse_swell'],
  impact: ['pro_impact', 'cut_hit'],
  boom: ['impact'],
  'bass-drop': ['pro_sub_drop', 'sub_drop'],
  pop: ['pro_pop_in', 'pro_pop', 'ui_pop'],
  click: ['pro_click', 'click'],
  tick: ['pro_hover_tick', 'hover_tick'],
  ding: ['pro_notify', 'notify'],
  sparkle: ['pro_shimmer', 'shimmer'],
  glitch: ['pro_glitch', 'glitch'],
  typing: ['pro_typing_run'],
  shutter: ['shutter'],
  sting: ['pro_logo_sting', 'logo_sting'],
  zip: ['pro_zip'],
  tap: ['pro_tap', 'tap'],
};
// kinds whose sound lives in the lows: a thin, bright file is the wrong sound for them
const LOW_KINDS = new Set(['impact', 'boom', 'bass-drop']);
// kinds that are a hit: they need a fast attack
const HIT_KINDS = new Set(['impact', 'boom', 'pop', 'click', 'tick', 'tap', 'shutter', 'bass-drop', 'ding']);
// how the gate asks "is this the sound" for a kind
export const KIND_QUERY = {
  whoosh: 'a cinematic whoosh', swish: 'a fast swish', swoosh: 'a sharp whoosh', riser: 'a rising tension riser', reverse: 'a reverse cymbal swell',
  impact: 'a deep cinematic impact hit', boom: 'a huge cinematic boom', 'bass-drop': 'a sub bass drop', pop: 'a short pop', click: 'a click',
  tick: 'a small tick', ding: 'a notification ding', sparkle: 'a magical sparkle shimmer', glitch: 'a digital glitch', typing: 'keyboard typing',
  shutter: 'a camera shutter', scratch: 'a record scratch', sting: 'a logo sting', zip: 'a zip', tap: 'a soft tap',
};

export function findBin() {
  const tries = [process.env.EARSHOT_BIN, path.join(os.homedir(), '.local', 'bin', 'earshot'), '/opt/homebrew/bin/earshot', '/usr/local/bin/earshot'].filter(Boolean);
  for (const f of tries) if (fs.existsSync(f)) return f;
  try {
    return execFileSync('/bin/sh', ['-lc', 'command -v earshot'], {encoding: 'utf8', timeout: 5000}).trim() || null;
  } catch {
    return null;
  }
}

// Earshot answers with words, then "JSON (compact): {...}"; the JSON is what code reads
export function parseReply(r) {
  const text = (r?.content ?? []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
  if (r?.isError) throw new Error(text.replace(/^Error executing tool \w+: /, '').slice(0, 600) || 'earshot failed');
  const j = text.split(/JSON \([a-z]+\): /)[1] ?? text;
  try {
    return JSON.parse(j);
  } catch {
    return {text};
  }
}

// The verdict on one sound file. m = earshot measure, real = realness, fit = match, info = {sampleRate, kind, source}.
// Pure, so the rules are tested without Earshot.
export function judge({m, real, fit, info = {}}) {
  const kind = info.kind;
  const why = [];
  if (info.sampleRate && info.sampleRate < 44100) why.push(`sample rate ${info.sampleRate} Hz (needs 44.1 kHz or more)`);
  if (m) {
    if (m.clipped_samples > 32) why.push(`clipped (${m.clipped_samples} samples)`);
    // Earshot audits its own takes (clicks, cut tails, clipping, DC); a long rumble tail is not noise
    const own = info.source === 'earshot';
    if (!own && m.noise_floor_dbfs > -45) why.push(`noisy (noise floor ${m.noise_floor_dbfs} dBFS)`);
    if (m.duration < 0.02) why.push('too short to be a sound');
    if (m.lufs < -45) why.push(`almost silent (${m.lufs} LUFS)`);
    const b = m.bands_db ?? {};
    if (LOW_KINDS.has(kind) && Math.max(b.sub ?? -99, b.low ?? -99) < -18) why.push('no low end: an impact without weight');
    // the "miniature" sound: everything squeezed into a narrow middle band
    if (!LOW_KINDS.has(kind) && m.bandwidth_hz && m.bandwidth_hz < 2500 && (b.air ?? -99) < -45 && (b.sub ?? -99) < -18) why.push(`thin, narrow-band sound (${m.bandwidth_hz} Hz wide)`);
    if (!own && HIT_KINDS.has(kind) && m.attack_ms > 60) why.push(`soft attack (${m.attack_ms} ms) for a hit`);
  }
  // realness and match only judge files that came from outside (Earshot's own takes are designed sounds)
  if (info.source !== 'earshot') {
    if (real && real.p_real < 0.17) why.push(`sounds code-synthesized (p_real ${real.p_real})`);
    if (fit && fit.z < 2.5) why.push(`does not sound like ${fit.query} (match z ${fit.z})`);
  }
  return {ok: !why.length, why};
}

const gateFile = () => path.join(process.env.STORYFORGE_HOME ?? path.join(os.homedir(), 'Storyforge'), 'library', 'sound-gate.json');

export class Earshot {
  constructor({bin = findBin(), cacheFile = gateFile()} = {}) {
    this.bin = bin;
    this.client = null;
    this.error = null;
    this.bank = null;
    this.cacheFile = cacheFile;
    this.verdicts = null;
  }

  get available() {
    return !!this.bin;
  }

  status() {
    return {installed: this.available, running: !!this.client, error: this.error, bin: this.bin, bankSize: this.bank?.length ?? null};
  }

  async connect() {
    if (this.client) return this.client;
    if (!this.bin) throw new Error('Earshot is not installed: uv tool install "earshot[listen,mcp] @ git+https://github.com/Leonxlnx/earshot"');
    const client = new Client({name: 'storyforge', version: '0.1.0'});
    const transport = new StdioClientTransport({command: this.bin, args: ['mcp'], stderr: 'ignore', env: {...process.env, PATH: `${path.dirname(this.bin)}:${process.env.PATH ?? ''}`}});
    transport.onclose = () => this.client === client && (this.client = null);
    await client.connect(transport);
    this.client = client;
    this.error = null;
    return client;
  }

  async close() {
    const c = this.client;
    this.client = null;
    await c?.close().catch(() => {});
  }

  async call(name, args = {}) {
    try {
      // listening loads two models on the first call (about a minute and a half on a laptop CPU)
      return parseReply(await (await this.connect()).callTool({name, arguments: args}, undefined, {timeout: 10 * 60 * 1000}));
    } catch (err) {
      if (/closed|EPIPE|not connected/i.test(String(err?.message))) {
        await this.close();
        return parseReply(await (await this.connect()).callTool({name, arguments: args}, undefined, {timeout: 10 * 60 * 1000}));
      }
      this.error = err.message;
      throw err;
    }
  }

  // the compact reply of a whole-bank list is cut short, so ask per category (each is instant, no models)
  async listBank() {
    if (!this.bank) {
      const cats = [...new Set(Object.values(BANK).flat())];
      const all = [];
      for (const category of cats) all.push(...((await this.call('sfx_list', {category}).catch(() => null))?.sounds ?? []));
      this.bank = all;
    }
    return this.bank;
  }

  // The n-th take of a kind: walks the categories' members, then new seeds, so no two uses sound the same.
  async pick(kind, n = 0) {
    const cats = BANK[kind];
    if (!cats) return null;
    const bank = await this.listBank();
    const ids = cats.flatMap((c) => bank.filter((s) => s.category === c).map((s) => s.id));
    if (!ids.length) return null;
    return {sound: ids[n % ids.length], seed: n < ids.length ? undefined : 1000 + n};
  }

  // Render one bank sound to a WAV. Returns {file, peak, dur, id}: peak = seconds to the loudest moment.
  async render(sound, out, {dur, apex, seed, pitch} = {}) {
    fs.mkdirSync(path.dirname(out), {recursive: true});
    const r = await this.call('sfx_render', {sound, out, ...(dur && {dur}), ...(apex && {apex}), ...(seed !== undefined && {seed}), ...(pitch && {pitch})});
    const meta = r.meta ?? {};
    if (meta.checks && meta.checks.ok === false) throw new Error(`${sound}: ${meta.checks.summary}`);
    return {file: r.file ?? out, peak: meta.peak_s ?? 0, dur: meta.dur_s, id: meta.id ?? sound};
  }

  // A sound from words through Earshot's catalogue (make) when no bank kind fits.
  async make(want, out) {
    fs.mkdirSync(path.dirname(out), {recursive: true});
    const r = await this.call('make', {want, out});
    const f = (r.files ?? [r])[0] ?? {};
    return {file: f.file ?? f.path ?? out, peak: f.peak_s ?? f.peak ?? 0, dur: f.dur_s ?? f.duration, id: f.sound ?? f.id ?? want};
  }

  loadVerdicts() {
    if (!this.verdicts) {
      try {
        this.verdicts = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      } catch {
        this.verdicts = {};
      }
    }
    return this.verdicts;
  }

  // The gate. listen=false skips the models (measure only: fast). Verdicts are kept per file, so a rejected file is
  // never offered again.
  async gate(file, {kind, query, sampleRate, source, listen = true} = {}) {
    const st = fs.statSync(file);
    const key = `${path.resolve(file)}|${st.size}|${Math.round(st.mtimeMs)}|${kind ?? ''}|${query ?? ''}|${listen ? 1 : 0}`;
    const cache = this.loadVerdicts();
    if (cache[key]) return cache[key];
    const m = await this.call('measure', {path: file});
    let real, fit;
    if (listen && source !== 'earshot') {
      real = await this.call('realness', {path: file}).catch(() => null);
      const q = query ?? KIND_QUERY[kind];
      if (q) fit = await this.call('match', {path: file, query: q}).catch(() => null);
    }
    const v = {...judge({m, real, fit, info: {sampleRate, kind, source}}), lufs: m?.lufs, p_real: real?.p_real, z: fit?.z, at: Date.now()};
    cache[key] = v;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), {recursive: true});
      fs.writeFileSync(this.cacheFile, JSON.stringify(cache));
    } catch {}
    return v;
  }

  // Ears for the agents: Earshot's listening tools (read-only; the files they name stay where they are).
  agentServer() {
    const fwd = (name, desc, shape) =>
      tool(`earshot_${name}`, desc, shape, async (args) => {
        try {
          const r = await this.call(name, args);
          return {content: [{type: 'text', text: JSON.stringify(r).slice(0, 12000)}]};
        } catch (err) {
          return {content: [{type: 'text', text: `earshot ${name} failed: ${err.message}`}], isError: true};
        }
      });
    const p = z.string().describe('Absolute path of an audio or video file');
    const tools = [
      fwd('sfx_list', 'List Earshot\'s sound bank (252 effects measured on pro motion films): ids, length, peak time, cue kinds. Use to choose a bank id for add_sfx bank.', {category: z.string().optional(), kind: z.string().optional()}),
      fwd('describe', 'What a sound file sounds like: tags, AudioSet labels, measurements. Use to check a downloaded effect is what its title claims.', {path: p}),
      fwd('match', 'How well a sound matches a description (z >= 3 strong, 2.5-3 plausible, below 2.5 no match).', {path: p, query: z.string()}),
      fwd('rank', 'Rank many sound files (a folder or a list) by how well they match a description; pick the winner.', {paths: z.union([z.string(), z.array(z.string())]), query: z.string(), top: z.number().int().min(1).max(50).optional()}),
      fwd('realness', 'Does it sound like a real recording / pro-produced audio or cheap code-synthesized sound (p_real).', {path: p}),
      fwd('measure', 'Meter readings: LUFS, true peak, noise floor, clipping, attack, bandwidth, bands (music=true adds tempo, beats, key).', {path: p, music: z.boolean().optional()}),
      fwd('timeline', 'Listen through a rendered video or soundtrack: events with time and tags, sections, loudness, beat grid and sync of sound to picture cuts.', {path: p, video: z.string().optional()}),
      fwd('critique', 'Sound scorecard of a rendered video against professional films, with timestamped fixes. profile = a reference profile JSON if one exists.', {path: p, video: z.string().optional(), profile: z.string().optional(), fast: z.boolean().optional()}),
    ];
    return {server: createSdkMcpServer({name: 'earshot', version: '1.0.0', timeout: 15 * 60 * 1000, tools}), names: tools.map((t) => `mcp__earshot__${t.name}`)};
  }
}

export const EARSHOT_RULES = `Earshot is installed (the earshot tools, and add_sfx renders its bank): every add_sfx kind is a fresh take from a bank measured on professional motion films, with its loudest moment placed on your frame. For a specific bank sound, find its id with earshot_sfx_list and pass add_sfx bank (dur and apex shape it to the picture: apex = seconds to the loudest moment, set it so a whoosh peaks on the cut).
- Every effect from a search, Epidemic or the media bin passes the sound gate first (measured and heard: noise, clipping, thin or "miniature" sound, code-synth sound, wrong sound for the kind). A rejected file is never placed: pick another, never force it.
- Fewer, better sounds: an effect only on real moments (a reveal, the turn, the payoff, a text slam), never one on every cut. Layer the biggest moment (a sub impact under a punch).
- After a render, earshot_timeline (with video) shows whether the hits land on the cuts; earshot_critique scores the mix with timestamped fixes.`;
