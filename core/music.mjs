// Free music for the Soundtrack Finder: search Openverse (an index of openly licensed audio from Jamendo,
// Freesound, ccMixter and Wikimedia), keep only licenses that allow use in a video, download the file
// and write the attribution the license asks for.
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const exec = promisify(execFile);

const API = 'https://api.openverse.org/v1/audio/';
// Openverse rejects anonymous requests without a client name
const HEADERS = {'User-Agent': 'StoryforgeVideoStudio/0.1 (video editor; music search)', Accept: 'application/json'};

// Licenses that allow putting the track in a video. ND (no derivatives) is left out: trimming and fading is a change.
// NC (non-commercial) only when the user says the video is not commercial.
export const COMMERCIAL_OK = ['cc0', 'pdm', 'by', 'by-sa'];
export const NONCOMMERCIAL_OK = [...COMMERCIAL_OK, 'by-nc', 'by-nc-sa'];
export const allowed = (license, {commercial = true} = {}) => (commercial ? COMMERCIAL_OK : NONCOMMERCIAL_OK).includes(String(license).toLowerCase());
export const needsCredit = (license) => !['cc0', 'pdm'].includes(String(license).toLowerCase());

// One search result, trimmed to what the Finder needs to choose.
export function shapeResult(r) {
  return {
    id: r.id,
    title: r.title,
    creator: r.creator,
    source: r.source,
    license: r.license,
    seconds: r.duration ? Math.round(r.duration / 1000) : null,
    genres: r.genres ?? [],
    tags: (r.tags ?? []).map((t) => t.name).slice(0, 12),
    instrumental: !(r.tags ?? []).some((t) => /^(vocal|vocals|male|female|voice|singing)$/i.test(t.name)),
    page: r.foreign_landing_url,
    attribution: r.attribution,
  };
}

// GET with one or two polite retries when a host rate-limits (429/503), honouring Retry-After up to 6s.
async function getWithRetry(get, url, opts, tries = 3) {
  for (let i = 0; ; i++) {
    const res = await get(url, opts);
    if ((res.status !== 429 && res.status !== 503) || i >= tries - 1) return res;
    const wait = Math.min(6, Number(res.headers?.get?.('retry-after')) || 1.5 * (i + 1));
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

export async function searchMusic(query, {commercial = true, minSeconds = 0, maxSeconds = Infinity, instrumental = false, limit = 12, fetch: get = fetch} = {}) {
  // license_type=commercial casts a much wider net than listing licenses; ND tracks are dropped below
  const base = {q: String(query).slice(0, 200), page_size: '20', mature: 'false', ...(commercial && {license_type: 'commercial'})};
  // full songs first (the music category), then everything else (loops, beds, stems)
  const seen = new Set();
  const results = [];
  for (const extra of [{category: 'music'}, {}]) {
    const res = await getWithRetry(get, `${API}?${new URLSearchParams({...base, ...extra})}`, {headers: HEADERS});
    if (!res.ok) {
      if (results.length) break;
      throw new Error(`Music search failed (${res.status}). Try again in a moment.`);
    }
    for (const r of (await res.json()).results ?? []) if (!seen.has(r.id)) (seen.add(r.id), results.push(r));
  }
  return results
    .filter((r) => r.url && allowed(r.license, {commercial}))
    .map(shapeResult)
    .filter((r) => (r.seconds ?? 0) >= minSeconds && (r.seconds ?? Infinity) <= maxSeconds && (!instrumental || r.instrumental))
    // full tracks before short loops and one-shots
    .sort((a, b) => Number(b.seconds >= 30) - Number(a.seconds >= 30))
    .slice(0, limit);
}

// Download one track by its Openverse id. The id is looked up again, so the file and license always come from the
// catalog itself, never from a URL the agent typed. Returns the local file and the credit line.
export async function downloadMusic(id, dir, {commercial = true, fetch: get = fetch} = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new Error('Not a track id from search_free_music');
  const res = await getWithRetry(get, `${API}${id}/`, {headers: HEADERS});
  if (!res.ok) throw new Error(`Could not look up that track (${res.status})`);
  const r = await res.json();
  if (!allowed(r.license, {commercial})) throw new Error(`"${r.title}" is ${r.license.toUpperCase()}, which does not allow this use`);
  const slug = `${r.creator ?? 'artist'}-${r.title ?? 'track'}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'track';
  const folder = path.join(dir, '.cache', 'music');
  fs.mkdirSync(folder, {recursive: true});
  const tmp = path.join(folder, `${slug}.part`);
  // curl, not fetch: some hosts (Wikimedia) rate-limit Node's HTTP client but serve curl, which every Mac has
  let code = '', type = '';
  for (let i = 0; i < 3; i++) {
    const {stdout} = await exec('curl', ['-sSL', '-A', HEADERS['User-Agent'], '--max-time', '180', '--max-filesize', '60000000', '-o', tmp, '-w', '%{http_code} %{content_type}', r.url], {timeout: 200000}).catch((e) => ({stdout: e.stdout ?? ''}));
    [code, type = ''] = stdout.trim().split(' ');
    if (code !== '429' && code !== '503') break;
    await new Promise((res) => setTimeout(res, 2000 * (i + 1)));
  }
  if (code !== '200' || !fs.existsSync(tmp)) throw new Error(`The track file did not download (${code || 'no answer'}). Try the next candidate.`);
  if (!/audio|octet-stream|ogg/.test(type)) (fs.rmSync(tmp, {force: true}), (() => {
    throw new Error('That link did not return audio. Try the next candidate.');
  })());
  const ext = /wav/.test(type) || r.filetype === 'wav' ? 'wav' : /ogg/.test(type) || r.filetype === 'ogg' ? 'ogg' : /flac/.test(type) ? 'flac' : 'mp3';
  const file = path.join(folder, `${slug}.${ext}`);
  fs.renameSync(tmp, file);
  return {file, title: r.title, creator: r.creator, license: r.license, licenseUrl: r.license_url, page: r.foreign_landing_url, attribution: r.attribution, credit: needsCredit(r.license)};
}

// Keep every credit in notes/credits.md so the attribution can go in the post caption or the description.
export function addCredit(dir, t, src) {
  const file = path.join(dir, 'notes', 'credits.md');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const head = fs.existsSync(file) ? '' : '# Music credits\n\nPaste these into the caption or description when you post.\n\n';
  const line = `- **${t.title}** by ${t.creator} (${t.license.toUpperCase()}) ${t.page}\n  ${t.attribution}${t.credit ? '' : ' (no credit required)'}\n  Used as ${src}\n`;
  fs.appendFileSync(file, head + line);
  return file;
}
