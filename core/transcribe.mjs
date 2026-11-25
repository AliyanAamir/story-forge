// Speech to text on this Mac (Whisper through ONNX, no account, offline after the first model download).
// Word-level timings let agents match takes to a script and cut between words instead of through them.
import fs from 'node:fs';
import path from 'node:path';
import {ff, projectsRoot} from './project.mjs';

export const SPEECH_MODEL = 'onnx-community/whisper-small_timestamped';
const r2 = (n) => Math.round(n * 100) / 100;

let loading;
const recognizer = () =>
  (loading ??= (async () => {
    const {pipeline, env} = await import('@huggingface/transformers');
    env.cacheDir = path.join(projectsRoot, 'library', 'models');
    return pipeline('automatic-speech-recognition', SPEECH_MODEL, {dtype: 'q8'});
  })().catch((e) => {
    loading = undefined;
    throw new Error(`Speech recognition could not start: ${e.message}`);
  }));

// one transcription at a time: agents ask in parallel and the model is heavy
let queue = Promise.resolve();
const serial = (fn) => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

const RATE = 16000;

// Stretches of speech by loudness: 20ms frames above the noise floor, short gaps bridged, padded a little.
export function speechRegions(audio, {gap = 0.8, pad = 0.3} = {}) {
  const hop = RATE / 50;
  const db = [];
  for (let i = 0; i + hop <= audio.length; i += hop) {
    let e = 0;
    for (let k = i; k < i + hop; k++) e += audio[k] * audio[k];
    db.push(10 * Math.log10(e / hop + 1e-12));
  }
  if (!db.length) return [];
  const floor = [...db].sort((x, y) => x - y)[Math.floor(db.length * 0.1)];
  const on = Math.max(floor + 12, -50);
  const runs = [];
  db.forEach((v, i) => {
    if (v < on) return;
    const t = i / 50;
    const last = runs.at(-1);
    if (last && t - last[1] <= gap) last[1] = t + 0.02;
    else runs.push([t, t + 0.02]);
  });
  const total = audio.length / RATE;
  return runs.filter(([a, b]) => b - a >= 0.15).map(([a, b]) => [Math.max(0, a - pad), Math.min(total, b + pad)]);
}

// 16 kHz mono samples (the bundled ffmpeg has no raw float output, so read 16-bit WAV)
async function samples(file) {
  const {stdout} = await ff('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'wav', '-c:a', 'pcm_s16le', '-'], {encoding: 'buffer', maxBuffer: 1 << 30});
  let o = 12;
  while (o + 8 <= stdout.length && stdout.toString('ascii', o, o + 4) !== 'data') o += 8 + stdout.readUInt32LE(o + 4);
  const pcm = stdout.subarray(o + 8);
  const out = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
}

const cacheFile = (dir, src) => path.join(dir, '.cache', 'transcripts', `${path.basename(src)}.json`);
const keyOf = (file) => {
  const s = fs.statSync(file);
  return `${SPEECH_MODEL}:v4:${s.size}:${Math.round(s.mtimeMs)}`;
};

// Words already transcribed for a source, or null. Sync so the timeline review can use it.
export function cachedWords(dir, src) {
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile(dir, src), 'utf8'));
    return c.key === keyOf(path.join(dir, 'public', src)) ? c.words : null;
  } catch {
    return null;
  }
}

// Phrases: words grouped until a pause of `gap` seconds or the end of a sentence.
export function phrasesOf(words, gap = 0.35) {
  const out = [];
  for (const w of words) {
    const last = out.at(-1);
    if (last && w.start - last.end < gap && !/[.?!]$/.test(last.text)) {
      last.text += ` ${w.word}`;
      last.end = w.end;
    } else out.push({start: w.start, end: w.end, text: w.word});
  }
  return out;
}

export async function transcribe(dir, src) {
  const file = path.join(dir, 'public', src);
  if (!fs.existsSync(file)) throw new Error(`No media file ${src}`);
  const hit = cachedWords(dir, src);
  if (hit) return result(src, hit);
  return serial(async () => {
    const again = cachedWords(dir, src);
    if (again) return result(src, again);
    const audio = await samples(file);
    const asr = await recognizer();
    // each stretch of speech on its own: Whisper's word times drift across long pauses otherwise
    const words = [];
    for (const [a, b] of speechRegions(audio)) {
      const out = await asr(audio.subarray(Math.floor(a * RATE), Math.ceil(b * RATE)), {return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5, language: 'en', task: 'transcribe'});
      const got = (out.chunks ?? []).filter((c) => c.text?.trim() && Number.isFinite(c.timestamp?.[0]));
      got.forEach((c, i) => {
        let start = Math.min(b, a + c.timestamp[0]);
        let end = Math.min(b, a + (Number.isFinite(c.timestamp[1]) ? c.timestamp[1] : c.timestamp[0] + 0.3));
        const prev = words.at(-1);
        if (prev && start < prev.start) start = prev.end; // keep words in spoken order
        const next = got[i + 1] && a + got[i + 1].timestamp[0];
        if (next > start && end > next) end = next;
        words.push({word: c.text.trim(), start: r2(start), end: r2(Math.max(end, start + 0.05))});
      });
    }
    // three or more words stamped at the same instant are Whisper inventing speech in a mumble or noise
    const same = (i) => words.filter((w) => w.start === words[i].start && w.end === words[i].end).length >= 3;
    for (let i = words.length - 1; i >= 0; i--) if (same(i)) words.splice(i, 1);
    fs.mkdirSync(path.dirname(cacheFile(dir, src)), {recursive: true});
    fs.writeFileSync(cacheFile(dir, src), JSON.stringify({key: keyOf(file), words}));
    return result(src, words);
  });
}

const result = (src, words) => ({src, text: words.map((w) => w.word).join(' '), phrases: phrasesOf(words), words});

// ---- matching a script to takes ----
const CONTRACTIONS = [[/\bwon't\b/g, 'will not'], [/\bcan't\b/g, 'can not'], [/\bcannot\b/g, 'can not'], [/n't\b/g, ' not'], [/'ve\b/g, ' have'], [/'re\b/g, ' are'], [/'ll\b/g, ' will'], [/'d\b/g, ' would'], [/'m\b/g, ' am'], [/\b(it|that|what|here|there|who|he|she|where|how|let)'s\b/g, '$1 is']];
const tokens = (s) => {
  let t = s.toLowerCase().replace(/[’‘`]/g, "'");
  for (const [re, to] of CONTRACTIONS) t = t.replace(re, to);
  return t.replace(/'/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
};

export function scriptLines(script) {
  return script
    .split(/\n+/)
    .flatMap((l) => l.match(/[^.?!]+(?:[.?!]+["”’]?|$)/g) ?? [])
    .map((l) => l.trim())
    .filter((l) => tokens(l).length);
}

function edits(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({length: b.length + 1}, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
// same word, allowing for how speech recognition spells names and long words ("Zenveus" heard as "zenvis")
const same = (a, b) => a === b || (a.length >= 5 && b.length >= 5 && a[0] === b[0] && edits(a, b) <= 2);

function lcs(a, b) {
  const row = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = same(a[i - 1], b[j - 1]) ? prev + 1 : Math.max(row[j], row[j - 1]);
      prev = tmp;
    }
  }
  return row[b.length];
}

// Transcript as tokens that keep their word's timing; "code bases" becomes "codebases" when the script says so.
function tokenize(words, vocab) {
  const out = [];
  words.forEach((w, k) => tokens(w.word).forEach((t) => out.push({t, k, start: w.start, end: w.end})));
  for (let i = 0; i + 1 < out.length; i++)
    if (vocab.has(out[i].t + out[i + 1].t)) out.splice(i, 2, {...out[i], t: out[i].t + out[i + 1].t, end: out[i + 1].end});
  return out;
}

// Where a take goes wrong: a phrase said twice, or a word repeated, that the line does not repeat.
function restarts(want, said) {
  const grams = (arr, n) => arr.slice(0, arr.length - n + 1).map((_, i) => arr.slice(i, i + n).join(' '));
  for (const n of [3, 2]) {
    const seen = new Map();
    const allowed = grams(want, n);
    for (const g of grams(said, n)) {
      seen.set(g, (seen.get(g) ?? 0) + 1);
      if (seen.get(g) > 1 && allowed.filter((x) => x === g).length < seen.get(g)) return g;
    }
  }
  for (let i = 1; i < said.length; i++) if (said[i] === said[i - 1] && said[i].length > 2 && !want.some((w, k) => w === said[i] && want[k + 1] === said[i])) return said[i];
  return null;
}

// Best windows of the transcript for one line (or part of a line).
function windowsFor(line, src, toks, words, duration) {
  const want = tokens(line);
  const n = want.length;
  const head = want.slice(0, 3);
  const tail = want.slice(-3);
  const found = [];
  for (let i = 0; i < toks.length; i++) {
    if (!head.some((h) => same(h, toks[i].t))) continue;
    for (let j = i; j < toks.length && j - i < n * 2.5 + 3; j++) {
      if (!tail.some((h) => same(h, toks[j].t)) || j - i + 1 < n * 0.5) continue;
      const said = toks.slice(i, j + 1).map((w) => w.t);
      const common = lcs(want, said);
      const coverage = common / n;
      if (coverage < 0.6) continue;
      const again = restarts(want, said);
      // every word of the line said matters most; extra words and restarts count against a take
      const score = 0.75 * coverage + 0.25 * (common / said.length) - (again ? 0.1 : 0);
      const [a, b] = [toks[i].k, toks[j].k];
      const before = words[a - 1]?.end ?? 0;
      const after = words[b + 1]?.start ?? duration ?? words[b].end + 0.5;
      // in/out points sit in the pause around the line, never inside the neighbouring words
      const from = r2(Math.max(before + 0.02, words[a].start - 0.12, 0));
      const to = r2(Math.min(after - 0.02, words[b].end + 0.15));
      const notes = [];
      const missing = want.filter((w) => !said.some((s) => same(w, s)));
      const extra = said.filter((s) => !want.some((w) => same(w, s)));
      if (missing.length) notes.push(`missing: ${[...new Set(missing)].join(' ')}`);
      if (extra.length) notes.push(`extra words: ${[...new Set(extra)].join(' ')}`);
      if (again) notes.push(`restart: says "${again}" more than once; use pieces or cut the restart out`);
      const pauses = [];
      for (let k = a; k < b; k++) if (words[k + 1].start - words[k].end >= 0.6) pauses.push({after: words[k].word, from: r2(words[k].end + 0.08), to: r2(words[k + 1].start - 0.06)});
      found.push({src, from, to, seconds: r2(to - from), score: r2(Math.max(0, score)), said: words.slice(a, b + 1).map((w) => w.word).join(' '), ...(notes.length && {notes}), ...(pauses.length && {pauses})});
    }
  }
  found.sort((x, y) => y.score - x.score || x.seconds - y.seconds);
  // keep the best window per area of the clip
  return found.filter((w, k) => !found.slice(0, k).some((o) => o.src === w.src && w.from < o.to && o.from < w.to));
}

// For every script line: the takes that say it, best first, with cut points in the pauses.
export async function matchScript(dir, media, script, {onClip} = {}) {
  const lines = scriptLines(script);
  if (!lines.length) throw new Error('The script has no lines');
  const vocab = new Set(tokens(script));
  const clips = media.filter((m) => m.hasAudio && (m.type === 'video' || m.type === 'audio'));
  const tx = [];
  for (const m of clips) {
    onClip?.(m.src);
    const {words} = await transcribe(dir, m.src);
    tx.push({m, words, toks: tokenize(words, vocab)});
  }
  const best = (text) => tx.flatMap(({m, words, toks}) => windowsFor(text, m.src, toks, words, m.duration)).sort((a, b) => b.score - a.score);
  const used = new Set();
  const out = lines.map((line, k) => {
    const takes = best(line).slice(0, 4);
    takes.forEach((t) => used.add(t.src));
    const top = takes[0];
    // no clean take of the whole line: offer it in clauses, each from its cleanest take
    let pieces;
    if (top && (top.score < 0.9 || top.notes?.some((x) => x.startsWith('restart')))) {
      const parts = line.split(/(?<=[,;:—–])\s+/).filter((p) => tokens(p).length >= 2);
      if (parts.length > 1) pieces = parts.map((p) => ({text: p, take: best(p).find((t) => !t.notes?.some((x) => x.startsWith('restart'))) ?? best(p)[0] ?? null}));
    }
    return {line: k + 1, text: line, takes, ...(pieces && {pieces}), ...(!takes.length && {warning: 'No take says this line'})};
  });
  const unused = tx.filter(({m}) => !used.has(m.src)).map(({m, words}) => ({src: m.src, said: words.map((w) => w.word).join(' ').slice(0, 200) || '(no speech)'}));
  return {
    lines: out,
    offScript: unused,
    note: 'Times are seconds in the source clip: trimBefore = from * fps, duration = (to - from) * fps. Score 1 = every word, nothing extra. Prefer the best score without restart notes; when a line has "pieces", build it from those clean parts. Cut out "pauses" inside a take (split there) to keep the pace. Check the picture with inspect_media before choosing.',
  };
}

// The word a source time falls inside, if any (for catching cuts through words).
export const wordAt = (words, t, margin = 0.04) => words?.find((w) => t > w.start + margin && t < w.end - margin);
