// Phase 0 spike: renders test/fixtures/hf with the HyperFrames producer and reports what the plan needs to know.
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import {chromeBinary} from './fetch-chrome.mjs';
const root0 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

process.env.HYPERFRAMES_NO_TELEMETRY = '1';
process.env.DO_NOT_TRACK = '1';
process.env.HYPERFRAMES_FFMPEG_PATH = ffmpegStatic;
process.env.HYPERFRAMES_FFPROBE_PATH = path.join(root0, 'vendor', 'ffprobe', 'ffprobe');
process.env.HYPERFRAMES_FONT_CACHE_DIR = path.join(process.env.TMPDIR ?? '/tmp', 'sf-hf-fonts');
if (process.argv.includes('--offline')) process.env.PRODUCER_RESTRICT_PAGE_NETWORK = 'true';
const {createRenderJob, executeRenderJob, resolveConfig} = await import('@hyperframes/producer');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'test/fixtures/hf');
const out = path.join(process.env.SPIKE_OUT ?? path.join(root, '.cache', 'hf-spike'));
fs.mkdirSync(out, {recursive: true});
const producerConfig = resolveConfig({chromePath: chromeBinary(), browserGpuMode: 'hardware'});
const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 12);

async function render(name, cfg) {
  const job = createRenderJob({fps: 30, quality: 'standard', hdrMode: 'force-sdr', producerConfig, ...cfg});
  const t = Date.now();
  let last = '';
  await executeRenderJob(job, dir, path.join(out, name), (j) => { const s = `${j.currentStage} ${Math.round(j.progress)}`; if (s !== last) last = s; });
  return {ms: Date.now() - t, perf: job.perfSummary ? {tmpPeakBytes: job.perfSummary.tmpPeakBytes, frames: job.perfSummary.totalFrames} : null};
}

const res = {};
res.mp4 = await render('out.mp4', {format: 'mp4', crf: 20});
res.still1 = await render('still-a', {format: 'png-sequence', range: {startSeconds: 1, endSeconds: 1 + 1 / 30}});
res.still2 = await render('still-b', {format: 'png-sequence', range: {startSeconds: 1, endSeconds: 1 + 1 / 30}});
const pngs = (d) => fs.readdirSync(path.join(out, d)).filter((f) => f.endsWith('.png')).sort();
res.stillFiles = pngs('still-a');
res.deterministic = hash(path.join(out, 'still-a', pngs('still-a')[0])) === hash(path.join(out, 'still-b', pngs('still-b')[0]));
console.log(JSON.stringify(res, null, 1));
