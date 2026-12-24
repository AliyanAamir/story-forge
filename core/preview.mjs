// The editor's live preview: a small local server per open project.
//   /                    the host page (core/preview-host): <hyperframes-player> plus the select/move/resize layer,
//                        speaking the same postMessage protocol with the app as before
//   /composition.html    index.html bundled by HyperFrames (scenes inlined, runtime inline)
//   /scene/<Name>        one scene on its own (for the scene editor)
//   POST /__sf/compose   the app's latest project -> index.html; answers {structureHash}
//   anything else        the project's files; a path missing at the root falls back to public/ (media/x -> public/media/x)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import './engine-env.mjs';
import {writeComposition} from './compose.mjs';
import {syncKit} from './kit.mjs';
import * as SA from './sceneanim.mjs';
import {ffmpegPath, listUserFontFiles} from './project.mjs';
import {execFileSync} from 'node:child_process';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const hostDir = path.join(here, 'preview-host');
const playerJs = () => require.resolve('@hyperframes/player').replace(/hyperframes-player\.(cjs|js)$/, 'hyperframes-player.global.js');

const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf'};

function sendFile(req, res, file) {
  const stat = fs.statSync(file);
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  const head = {'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache'};
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (start >= stat.size) return (res.writeHead(416, {'Content-Range': `bytes */${stat.size}`}), res.end());
    res.writeHead(206, {...head, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1});
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(file, {start, end}).pipe(res);
  }
  res.writeHead(200, {...head, 'Content-Length': stat.size});
  return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
}

const inside = (root, p) => {
  const f = path.resolve(root, '.' + p);
  return f === root || f.startsWith(root + path.sep) ? f : null;
};

const extract = (src, seconds, out) => {
  try {
    execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(Math.max(0, seconds)), '-i', src, '-frames:v', '1', '-q:v', '3', out], {stdio: 'ignore'});
  } catch {}
};

export async function startPreview(dir, {getProject} = {}) {
  const {bundleToSingleHtml} = await import('@hyperframes/core/compiler');
  const {buildSubCompositionHtml} = await import('@hyperframes/studio-server').catch(() => ({}));
  const root = fs.realpathSync(dir);
  let structureHash = null;
  const compose = (project) => {
    syncKit(dir, listUserFontFiles(dir), project.theme);
    const r = writeComposition(dir, project, {extract, placeholders: true});
    structureHash = r.structureHash;
    return r;
  };
  if (getProject) compose(getProject());

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const p = decodeURIComponent(url.pathname);
      if (req.method === 'POST' && p === '/__sf/compose') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const r = compose(JSON.parse(body));
        res.writeHead(200, {'Content-Type': 'application/json'});
        return res.end(JSON.stringify({structureHash: r.structureHash}));
      }
      if (p === '/' || p === '/index.host.html') return sendFile(req, res, path.join(hostDir, 'host.html'));
      if (p === '/__sf/host.js') return sendFile(req, res, path.join(hostDir, 'host.js'));
      if (p === '/__sf/player.js') return sendFile(req, res, playerJs());
      if (p === '/__sf/runtime.js') return sendFile(req, res, path.join(path.dirname(playerJs()), 'hyperframe.runtime.iife.js'));
      // a scene's layers and animation timings, for the scene editor
      const info = /^\/__sf\/scene-info\/([A-Za-z0-9_-]+)$/.exec(p);
      if (info) {
        const f = path.join(dir, 'scenes', `${info[1]}.html`);
        if (!fs.existsSync(f)) return (res.writeHead(404), res.end('No such scene'));
        const src = fs.readFileSync(f, 'utf8');
        const body = {layers: SA.sceneLayers(src), animations: SA.sceneAnimations(src).map(({fields, ...a}) => ({...a, editable: Object.keys(fields)}))};
        res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
        return res.end(JSON.stringify(body));
      }
      if (p === '/__sf/state') return (res.writeHead(200, {'Content-Type': 'application/json'}), res.end(JSON.stringify({structureHash})));
      if (p === '/composition.html') {
        // always from the live project: scenes with footage layers are mounted from copies written here, which must
        // follow every edit to the scene file (it only writes what changed)
        if (getProject) compose(getProject());
        const html = await bundleToSingleHtml(dir, {runtime: 'inline', stampHfIds: true, inlineColorGradingLuts: false});
        res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
        return res.end(html);
      }
      const scene = /^\/scene\/([A-Za-z0-9_-]+)$/.exec(p);
      if (scene && buildSubCompositionHtml) {
        const html = buildSubCompositionHtml(dir, `scenes/${scene[1]}.html`, '/__sf/runtime.js', '/');
        if (!html) return (res.writeHead(404), res.end('No such scene'));
        res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
        return res.end(html);
      }
      // project files; media/x and fonts/x live in public/
      const f = [inside(root, p), inside(root, `/public${p}`)].find((x) => x && fs.existsSync(x) && fs.statSync(x).isFile());
      if (!f) return (res.writeHead(404), res.end('Not found'));
      return sendFile(req, res, f);
    } catch (e) {
      res.writeHead(500, {'Content-Type': 'text/plain'});
      res.end(String(e?.stack ?? e));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    compose,
    get structureHash() {
      return structureHash;
    },
    // a page that is still loading a video would keep the server, and the next project, waiting for good
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
