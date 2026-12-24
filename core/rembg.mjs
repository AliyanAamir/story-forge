// Subject cutouts with rembg (people, pets, objects on any background), run outside the app bundle:
// rembg and its models are large, so they live in their own Python environment under
// ~/Library/Application Support/Storyforge/tools/rembg, installed on first use. Model downloads run
// once, unsandboxed; every cutout then runs under macOS sandbox-exec with no network and writes
// limited to the tool folder, the output folder and temp.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run = promisify(execFile);
export const REMBG_MODELS = {person: 'birefnet-portrait', object: 'birefnet-general', fast: 'isnet-general-use'};
export const toolDir = () => process.env.STORYFORGE_TOOLS ? path.join(process.env.STORYFORGE_TOOLS, 'rembg') : path.join(os.homedir(), 'Library', 'Application Support', 'Storyforge', 'tools', 'rembg');
const venv = () => path.join(toolDir(), 'venv');
const py = () => path.join(venv(), 'bin', 'python');
const models = () => path.join(toolDir(), 'models');
// GUI apps start with a bare PATH, so look where Python tools are usually installed
const BIN_DIRS = [path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.cargo', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
// rembg keeps models in $U2NET_HOME/models/<name>/<name>.onnx
const env = () => ({PATH: [...BIN_DIRS, '/bin', '/usr/sbin', '/sbin'].join(':'), HOME: os.homedir(), U2NET_HOME: toolDir(), TMPDIR: os.tmpdir(), PYTHONNOUSERSITE: '1', OMP_NUM_THREADS: String(Math.max(2, os.cpus().length - 2))});
const exists = (f) => fs.existsSync(f);
const find = (name) => BIN_DIRS.map((d) => path.join(d, name)).find(exists);

// The fast video models run on the Mac's GPU (CoreML, compiled once and cached) with a few frames in flight at once:
// about 4x the speed of one frame at a time on the CPU, with the same result. BiRefNet stays on the CPU, one at a time.
const RUNNER = `import sys, json, os
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image
from rembg import remove, new_session
job = json.load(open(sys.argv[1]))
fast = not job['model'].startswith('birefnet')
s = None
if fast:
    try:
        cache = os.path.join(os.environ.get('U2NET_HOME', '.'), 'coreml-cache')
        os.makedirs(cache, exist_ok=True)
        s = new_session(job['model'], providers=[('CoreMLExecutionProvider', {'ModelCacheDirectory': cache}), 'CPUExecutionProvider'])
        remove(Image.new('RGB', (64, 64)), session=s)
    except Exception:
        s = None
if s is None:
    s = new_session(job['model'])
def one(pair):
    src, dst = pair
    im = Image.open(src).convert('RGB')
    out = remove(im, session=s, post_process_mask=True)
    out.save(dst, compress_level=1)
    a = np.asarray(out)[:, :, 3]
    ys, xs = np.nonzero(a > 16)
    box = [int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)] if len(xs) else None
    return json.dumps({'dst': dst, 'width': out.size[0], 'height': out.size[1], 'coverage': round(float((a > 16).mean()), 4), 'box': box})
with ThreadPoolExecutor(4 if fast else 1) as ex:
    for line in ex.map(one, job['pairs']):
        print(line, flush=True)
`;

async function pickPython() {
  const uv = find('uv');
  if (uv) return {uv};
  for (const name of ['python3.12', 'python3.11', 'python3.13', 'python3.10', 'python3']) {
    const p = find(name);
    if (!p) continue;
    const v = await run(p, ['-c', 'import sys;print(sys.version_info[0]*100+sys.version_info[1])']).then((r) => Number(r.stdout), () => 0);
    if (v >= 310 && v <= 313) return {python: p};
  }
  throw new Error('Cutouts need Python 3.10-3.13 or uv. Install one (for example `brew install uv`) and try again.');
}

let installing = null;
export function ensureRembg(say = () => {}) {
  if (exists(path.join(toolDir(), '.ready')) && exists(py())) return Promise.resolve();
  return (installing ??= (async () => {
    fs.mkdirSync(models(), {recursive: true});
    say('Setting up the cutout tool (one-time download, a few minutes)…');
    fs.rmSync(venv(), {recursive: true, force: true});
    const p = await pickPython();
    const opts = {env: env(), maxBuffer: 1 << 26, timeout: 30 * 60 * 1000};
    if (p.uv) {
      await run(p.uv, ['venv', '--python', '3.12', venv()], opts);
      await run(p.uv, ['pip', 'install', '--python', py(), 'rembg[cpu]'], opts);
    } else {
      await run(p.python, ['-m', 'venv', venv()], opts);
      await run(py(), ['-m', 'pip', 'install', '-q', 'rembg[cpu]'], opts);
    }
    fs.writeFileSync(path.join(toolDir(), 'runner.py'), RUNNER);
    fs.writeFileSync(path.join(toolDir(), '.ready'), new Date().toISOString());
  })().finally(() => (installing = null)));
}

const hasModel = (m) => {
  const walk = (d) => fs.readdirSync(d, {withFileTypes: true}).some((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name === `${m}.onnx`));
  return exists(models()) && walk(models());
};

// Downloads a model once (needs the network, so it runs outside the sandbox). Reuses a copy from ~/.rembg if there is one.
async function ensureModel(model, say) {
  if (hasModel(model)) return;
  const local = path.join(os.homedir(), '.rembg', 'models', model, `${model}.onnx`);
  if (exists(local)) {
    fs.mkdirSync(path.join(models(), model), {recursive: true});
    fs.copyFileSync(local, path.join(models(), model, `${model}.onnx`));
    if (hasModel(model)) return;
  }
  say(`Downloading the ${model} cutout model (one time)…`);
  await run(py(), ['-I', '-c', `from rembg import new_session; new_session(${JSON.stringify(model)})`], {env: env(), maxBuffer: 1 << 26, timeout: 30 * 60 * 1000});
}

const real = (p) => fs.realpathSync(p);
const profile = (outDir) => `(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (subpath ${JSON.stringify(real(toolDir()))}) (subpath ${JSON.stringify(real(outDir))}) (subpath ${JSON.stringify(real(os.tmpdir()))}) (subpath "/private/var/folders") (subpath "/private/tmp") (literal "/dev/null") (literal "/dev/tty"))
`;

let queue = Promise.resolve();
// pairs: [[inputFile, outputFile]]; all outputs must be in one folder. Returns one result per pair.
// model overrides the subject's default (video uses faster models, see core/matte.mjs)
export function cutoutSubjects(pairs, {subject = 'person', model: forced, say = () => {}} = {}) {
  const job = queue.then(async () => {
    const model = forced ?? REMBG_MODELS[subject] ?? REMBG_MODELS.person;
    await ensureRembg(say);
    // the runner belongs to the app: an older copy from an earlier install is replaced
    const runner = path.join(toolDir(), 'runner.py');
    if (!exists(runner) || fs.readFileSync(runner, 'utf8') !== RUNNER) fs.writeFileSync(runner, RUNNER);
    await ensureModel(model, say);
    const outDir = path.dirname(pairs[0][1]);
    if (pairs.some(([, o]) => path.dirname(o) !== outDir)) throw new Error('All cutouts must go to one folder');
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-rembg-'));
    try {
      const jobFile = path.join(work, 'job.json');
      fs.writeFileSync(jobFile, JSON.stringify({model, pairs}));
      const sb = path.join(work, 'sandbox.sb');
      fs.writeFileSync(sb, profile(outDir));
      const args = ['-I', path.join(toolDir(), 'runner.py'), jobFile];
      const {stdout} = exists('/usr/bin/sandbox-exec')
        ? await run('/usr/bin/sandbox-exec', ['-f', sb, py(), ...args], {env: env(), maxBuffer: 1 << 24, timeout: 60 * 60 * 1000})
        : await run(py(), args, {env: env(), maxBuffer: 1 << 24, timeout: 60 * 60 * 1000});
      return stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    } finally {
      fs.rmSync(work, {recursive: true, force: true});
    }
  });
  queue = job.catch(() => {});
  return job;
}
