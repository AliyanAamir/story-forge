// Where the render engine's binaries are, and the environment HyperFrames runs in. Imported before
// @hyperframes/* so its settings are in place when those modules read process.env.
// - ffmpeg: ffmpeg-static (full build). ffprobe: the matching build from the same release, fetched into
//   vendor/ffprobe by scripts/fetch-ffprobe.mjs (shipped in the app).
// - Chrome: the chrome-headless-shell scripts/fetch-chrome.mjs puts in vendor/chrome (shipped in the app).
// - Telemetry: off. HyperFrames' engine has none; these opt-outs cover anything that would.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..').replace('app.asar', 'app.asar.unpacked');

const first = (...ps) => ps.find((p) => p && fs.existsSync(p));
export const ffmpegPath = () => first(process.env.STORYFORGE_FFMPEG, path.join(appRoot, 'node_modules', 'ffmpeg-static', 'ffmpeg'), '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg') ?? 'ffmpeg';
export const ffprobePath = () => first(process.env.STORYFORGE_FFPROBE, path.join(appRoot, 'vendor', 'ffprobe', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'), '/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe') ?? 'ffprobe';

// vendor/chrome/chrome-headless-shell/<platform>-<version>/chrome-headless-shell-<platform>/chrome-headless-shell
export const chromePath = () => {
  if (process.env.STORYFORGE_CHROME) return process.env.STORYFORGE_CHROME;
  const base = path.join(appRoot, 'vendor', 'chrome', 'chrome-headless-shell');
  if (!fs.existsSync(base)) return undefined;
  for (const v of fs.readdirSync(base).sort().reverse()) {
    const d = path.join(base, v);
    for (const sub of fs.readdirSync(d)) {
      const bin = path.join(d, sub, process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');
      if (fs.existsSync(bin)) return bin;
    }
  }
  return undefined;
};

process.env.HYPERFRAMES_NO_TELEMETRY = '1';
process.env.DO_NOT_TRACK = '1';
process.env.HYPERFRAMES_FFMPEG_PATH ||= ffmpegPath();
process.env.HYPERFRAMES_FFPROBE_PATH ||= ffprobePath();
// some producer steps (audio effects) launch their own browser and look here, not at the render config
if (chromePath()) process.env.PRODUCER_HEADLESS_SHELL_PATH ||= chromePath();
// the page may load only the project's own files (fonts and GSAP are local)
process.env.PRODUCER_RESTRICT_PAGE_NETWORK ||= 'true';
