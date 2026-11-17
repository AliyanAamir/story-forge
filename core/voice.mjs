// Audio Generator: voice-over from text with the voices built into macOS (no account, works offline).
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const exec = promisify(execFile);

export async function listVoices() {
  const {stdout} = await exec('say', ['-v', '?']);
  return stdout.split('\n').map((l) => l.match(/^(.+?)\s{2,}([a-z]{2}_[A-Z]{2})\s+#/)).filter(Boolean).map((m) => ({name: m[1].trim(), lang: m[2]}));
}

// Writes a WAV the caller imports into the media bin. rate is words per minute (macOS default about 175).
export async function voiceover(dir, {text, voice, rate}) {
  if (!text?.trim()) throw new Error('Voice-over needs text');
  const folder = path.join(dir, '.cache', 'vo');
  fs.mkdirSync(folder, {recursive: true});
  const base = `vo-${Date.now().toString(36)}`;
  const txt = path.join(folder, `${base}.txt`);
  const wav = path.join(folder, `${base}.wav`);
  fs.writeFileSync(txt, text.trim()); // from a file, so text starting with "-" is never read as a flag
  const args = ['-f', txt, '-o', wav, '--file-format=WAVE', '--data-format=LEI16@44100'];
  if (voice) args.unshift('-v', voice);
  if (rate) args.unshift('-r', String(Math.round(Math.min(320, Math.max(90, rate)))));
  try {
    await exec('say', args, {timeout: 120000});
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('Voice-over uses the macOS "say" voices, which were not found');
    throw new Error(`Voice-over failed: ${String(e.stderr || e.message).split('\n').find(Boolean)}`);
  }
  return wav;
}
