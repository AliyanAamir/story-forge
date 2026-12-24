// The whole creation loop on this Mac, without a Claude login: node scripts/loop-check.mjs <project with footage> [pace]
// Everything is real (the studio, the agents' processes, their tools, the renders, the commits) except the model: a
// stand-in for the Messages API on localhost plays each agent, taking as long per turn as the real ones do
// (pace 1; pace 0.1 checks the wiring quickly). It works on a copy and ends with a report: how long each step took,
// what ran side by side, and whether the video was finished inside ten minutes.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync, spawn} from 'node:child_process';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [from, paceArg = '1'] = process.argv.slice(2);
if (!from) throw new Error('Give the folder of a project that has talking footage');
const pace = Number(paceArg);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// a Mac that dozes off in the middle makes every number here wrong (the app holds sleep off itself while agents work)
if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(process.pid)], {stdio: 'ignore'}).unref();

// ---- the stand-in model ----
const text = (t) => ({type: 'text', text: t});
let calls = 0;
const use = (name, input = {}) => ({type: 'tool_use', id: `tu_${++calls}`, name, input});
const st = (name, input) => use(`tool:${name}`, input); // the server's name is looked up in the request
const system = (b) => (typeof b.system === 'string' ? b.system : (b.system ?? []).map((s) => s.text).join('\n'));
const prompt = (b) => JSON.stringify(b.messages[0]?.content ?? '');
const turnOf = (b) => b.messages.filter((m) => m.role === 'assistant').length + 1;
const answer = (o) => use('StructuredOutput', o);
const last = (b) => JSON.stringify(b.messages.at(-1)?.content ?? '');

const beat = (name, at, line, intensity) => ({name, at, line, visual: 'speaker, tight', intent: 'keep them', intensity});
const STORY = {
  premise: 'What shipping faster really costs', archetype: null, length: 30, hooks: [{type: null, line: 'It is not working', visual: 'tight face', why: 'names the pain'}],
  beats: [], loops: [], payoff: {what: 'the fix', at: 24}, emotion: [], ending: 'cta', picks: [], shots: [], exemplars: [], notes: '',
};
const shots = ['HookWord', 'ProofCount', 'EndCard'].map((name, i) => ({name, durationInFrames: 60, start: [0, 300, 840][i], brief: `A title card: "${['The real cost', 'Three checks', 'Ship it'][i]}", masked reveal, holds, settles by frame 24.`}));
const scene = (name) => fs.readFileSync(path.join(app, 'skills-plugin/skills/storyforge-scenes/blocks/TitleCard.html'), 'utf8').replaceAll('TitleCard', name).replaceAll('titlecard', name.toLowerCase());
const score = (n) => ({story: n, hook: n, typography: n, motion: n, color: n, soundSync: n, slop: n, overall: n});

let critiques = 0, footage, storySchema;
// each role: seconds per turn (medians of real runs), and what it does on turn n
const CAST = [
  {name: 'Orchestrator', is: /^You are the Orchestrator/, sec: 9, play: (n) => [
    [st('plan_story', {brief: 'A 30 second vertical reel from the talking footage: hook, three points, payoff.'}), st('set_tasks', {tasks: [{title: 'Cut the footage', owner: 'editor'}, {title: 'Hook and end card', owner: 'builders'}, {title: 'Soundtrack', owner: 'music'}]})],
    [st('hand_to_director', {brief: 'A 30 second vertical reel from the talking footage. Cut the footage, a hook word and an end card, music under the voice, captions.'})],
    [text('The reel is finished: hook, three points, payoff.')],
  ][n - 1]},
  {name: 'Story Architect', is: /Story Architect/, sec: 40, play: (n, b) => {
    const p = b.tools.find((t) => t.name === 'StructuredOutput').input_schema.properties;
    const names = p.beats.items.properties.name.enum;
    return [answer({...STORY, archetype: p.archetype.enum[0], hooks: [{...STORY.hooks[0], type: p.hooks.items.properties.type.enum[0]}], beats: [beat(names[0], 0, 'It is not working', 'high'), beat(names[1] ?? names[0], 6, 'Three checks', 'calm'), beat(names.at(-1), 24, 'Ship it', 'high')].map((x) => ({...x, intensity: {high: 0.9, calm: 0.3}[x.intensity]}))})];
  }},
  {name: 'Director', is: /^You are the Director of a video studio and you are in charge/, sec: 18, play: (n, b) => {
    if (/All iterations are finished/.test(last(b))) return [text('Report: the cut is complete; the last fixes are on the timeline.')];
    return [
      [st('edit_timeline', {instruction: 'Cut the footage to 30 seconds: six moments on the main track.'}), st('build_plan', {title: 'Cards', style: 'Editorial, warm, one accent', at: 0, shots}), st('soundtrack', {brief: 'Warm, driving, 100 BPM, instrumental'})],
      [st('smooth_cuts', {style: 'minimal'}), st('add_captions', {style: 'minimal'}), st('duck_music', {amount: 0.2})],
      [st('critique_render', {focus: 'shipping faster'})],
      [st('edit_timeline', {instruction: 'Tighten: shift the second moment earlier.'}), st('set_look', {})],
      [st('critique_render', {focus: 'shipping faster'})],
      [text('Report: story 8, overall 8.')],
    ][n - 1] ?? [text('Report: done.')];
  }},
  {name: 'Editor', is: /^You are a senior short-form video editor/, sec: 11, play: (n, b) => (/Tighten/.test(prompt(b)) ? [[st('get_timeline')], [st('watch_timeline', {from: 0, to: 8, max: 6})], [text('Tightened.')]] : [
    [st('get_timeline'), st('inspect_media', {src: footage})],
    [0, 5, 10, 16, 22, 28].map((s, i) => st('add_clip', {type: 'video', src: footage, track: 'v1', start: i * 150, duration: 150, trimBefore: s * 30})),
    [st('watch_timeline', {})],
    [text('Six moments, 30 seconds.')],
  ])[n - 1] ?? [text('Done.')]},
  {name: 'Builder', is: /motion.?(graphics|designer)/i, sec: 11, only: (b) => b.tools?.some((t) => t.name === 'mcp__scene__preview_scene'), play: (n, b) => {
    const name = prompt(b).match(/scenes\/(\w+)\.html/)[1];
    const dir = studioDir;
    return [
      [use('Read', {file_path: path.join(app, 'skills-plugin/skills/storyforge-scenes/SKILL.md')}), use('Read', {file_path: path.join(dir, 'scenes', `${name}.html`)})],
      [use('Write', {file_path: path.join(dir, 'scenes', `${name}.html`), content: scene(name)})],
      [use('mcp__scene__check_scene')],
      [use('mcp__scene__preview_scene')],
      [text('Built.')],
    ][n - 1] ?? [text('Built.')];
  }},
  {name: 'Soundtrack Finder', is: /^You are the soundtrack finder/, sec: 9, play: (n) => [[st('compose_music', {mood: 'driving', seconds: 30})], [text('Placed a bed.')]][n - 1] ?? [text('Done.')]},
  {name: 'Critic', is: /Critic/, only: (b) => b.tools?.some((t) => t.name === 'StructuredOutput' && t.input_schema.properties?.scores), sec: 35, play: (n, b) => {
    const p = b.tools.find((t) => t.name === 'StructuredOutput').input_schema;
    return [answer({...fill(p), scores: score(++critiques === 1 ? 6 : 8.5), verdict: 'Close.', fixes: critiques === 1 ? [{...fill(p.properties.fixes.items), priority: 1, owner: 'editor', at: 5, issue: 'slow second beat', fix: 'start it half a second earlier'}] : []})];
  }},
  {name: 'Slop Killer', is: /Slop Killer/, sec: 9, play: (n, b) => [answer(fill(b.tools.find((t) => t.name === 'StructuredOutput').input_schema))]},
];
// the smallest value a JSON schema accepts
function fill(s) {
  if (s.enum) return s.enum[0];
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === 'object') return Object.fromEntries((s.required ?? []).map((k) => [k, fill(s.properties[k])]));
  if (type === 'array') return Array.from({length: s.minItems ?? 0}, () => fill(s.items));
  if (type === 'number' || type === 'integer') return s.minimum ?? 0;
  return type === 'boolean' ? false : 'ok';
}

const heard = []; // every model call: who, turn, effort, model, images
let studioDir;
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', async () => {
    if (!req.url.includes('/messages') || req.url.includes('count_tokens')) return res.writeHead(200, {'content-type': 'application/json'}), res.end('{"input_tokens":10,"data":[]}');
    const b = JSON.parse(raw);
    const sys = system(b);
    const role = CAST.find((r) => (r.only ? r.only(b) : true) && sys.split('\n').some((l) => r.is.test(l.trim())));
    const n = turnOf(b);
    let blocks = [text('ok')];
    if (role) {
      heard.push({who: role.name, n, model: b.model, effort: b.output_config?.effort, images: (raw.match(/"type":"image"/g) ?? []).length});
      // a step that went wrong is shown: a wrong input in this script reads like a fault in the studio otherwise
      for (const c of b.messages.at(-1)?.content ?? []) if (c.type === 'tool_result' && c.is_error) console.log(`!! ${role.name}: ${JSON.stringify(c.content).slice(0, 300)}`);
      await wait(role.sec * 1000 * pace);
      try {
        const full = (x) => (x.name?.startsWith('tool:') ? {...x, name: b.tools.find((t) => t.name.endsWith(`__${x.name.slice(5)}`))?.name ?? x.name} : x);
        blocks = [{type: 'thinking', thinking: `${role.name} weighs turn ${n}`, signature: ''}, ...role.play(n, b).map(full)];
      } catch (e) {
        console.log(`!! ${role.name} turn ${n}: ${e.message}`);
      }
    } else if (b.tools?.length) console.log('!! nobody plays this agent:', sys.slice(-200).replace(/\s+/g, ' '));
    if (res.destroyed) return;
    const stop = blocks.some((x) => x.type === 'tool_use') ? 'tool_use' : 'end_turn';
    const usage = {input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0};
    const msg = {id: `msg_${heard.length}`, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage};
    if (!b.stream) return res.writeHead(200, {'content-type': 'application/json'}), res.end(JSON.stringify({...msg, content: blocks, stop_reason: stop}));
    res.writeHead(200, {'content-type': 'text/event-stream'});
    const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({type, ...d})}\n\n`);
    ev('message_start', {message: msg});
    blocks.forEach((x, index) => {
      const empty = {text: {type: 'text', text: ''}, thinking: {type: 'thinking', thinking: '', signature: ''}, tool_use: {type: 'tool_use', id: x.id, name: x.name, input: {}}}[x.type];
      const delta = {text: {type: 'text_delta', text: x.text}, thinking: {type: 'thinking_delta', thinking: x.thinking}, tool_use: {type: 'input_json_delta', partial_json: JSON.stringify(x.input ?? {})}}[x.type];
      ev('content_block_start', {index, content_block: empty});
      ev('content_block_delta', {index, delta});
      if (x.type === 'thinking') ev('content_block_delta', {index, delta: {type: 'signature_delta', signature: 'c2ln'}});
      ev('content_block_stop', {index});
    });
    ev('message_delta', {delta: {stop_reason: stop, stop_sequence: null}, usage: {output_tokens: 10}});
    ev('message_stop', {});
    res.end();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
Object.assign(process.env, {ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'});

// ---- a fresh project with only the footage in its bin ----
const {readProject} = await import('../core/project.mjs');
const {Studio} = await import('../core/studio.mjs');
const old = readProject(from);
const clip = old.media.filter((m) => m.type === 'video' && m.hasAudio !== false).sort((a, b) => b.duration - a.duration)[0];
footage = clip.src;
studioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-loop-'));
const put = (rel) => fs.existsSync(path.join(from, rel)) && (fs.mkdirSync(path.dirname(path.join(studioDir, rel)), {recursive: true}), fs.cpSync(path.join(from, rel), path.join(studioDir, rel), {mode: fs.constants.COPYFILE_FICLONE, preserveTimestamps: true}));
put(path.join('public', footage));
for (const f of ['transcripts', 'waves', 'thumbs']) put(path.join('.cache', f, `${path.basename(footage)}.json`));
const blank = JSON.parse(fs.readFileSync(path.join(app, 'template/project.json'), 'utf8'));
fs.writeFileSync(path.join(studioDir, 'project.json'), JSON.stringify({...blank, title: 'loop check', width: old.width, height: old.height, fps: old.fps, media: [clip]}));
fs.writeFileSync(path.join(studioDir, '.gitignore'), 'public/media\n.cache\nout\n');
for (const a of [['init', '-q'], ['config', 'user.name', 'loop check'], ['config', 'user.email', 'loop@example.com'], ['add', '.'], ['commit', '-qm', 'start']]) execFileSync('git', ['-C', studioDir, ...a]);

const studio = new Studio(studioDir, {mode: 'apiKey', secret: 'sk-ant-test'});
const t0 = Date.now();
let asleep = 0, seen = t0;
setInterval(() => {
  const t = Date.now();
  if (t - seen > 15000) (asleep += t - seen), console.log(`-- the Mac slept ${Math.round((t - seen) / 1000)} s`);
  seen = t;
}, 1000).unref();
const now = () => Date.now() - t0 - asleep; // time awake
const at = () => (now() / 1000).toFixed(0).padStart(4);
const spans = new Map();
let thoughts = 0;
studio.on('agent', (a) => {
  const s = spans.get(a.id) ?? spans.set(a.id, {name: a.name, start: now()}).get(a.id);
  const e = a.log.at(-1);
  if (e?.type === 'think') thoughts++;
  if (a.status !== 'running' && !s.end) Object.assign(s, {end: now(), status: a.status, last: e?.text});
  if (e && e !== s.seen && ['text', 'error'].includes(e.type)) console.log(`${at()}s ${a.name}: ${String(e.text).split('\n')[0].slice(0, 130)}`);
  s.seen = e;
});
studio.on('clock', (c) => console.log(`${at()}s == ${c ? `${c.label}, ${Math.round(c.left / 1000)} s` : 'clock off'}`));
let failed;
await studio.orchestrate({goal: 'Turn this talking footage into a premium 30 second reel.'}).catch((e) => (failed = e));
const total = now() / 1000;

const p = studio.project;
const kinds = p.clips.reduce((o, c) => ({...o, [c.type]: (o[c.type] ?? 0) + 1}), {});
console.log('\nWho worked when (seconds):');
for (const s of spans.values()) console.log(`  ${s.name.padEnd(24)} ${(s.start / 1000).toFixed(0).padStart(4)} → ${((s.end ?? 0) / 1000).toFixed(0).padStart(4)}  ${s.status ?? 'running'}${s.status === 'error' ? `: ${s.last}` : ''}`);
const team = [...spans.values()].filter((s) => /Editor|Builder|Soundtrack/.test(s.name));
const together = team.filter((s) => team.some((o) => o !== s && o.start < s.end && s.start < o.end)).length;
console.log('\nModel calls:', Object.entries(Object.groupBy(heard, (h) => `${h.who} ${h.model} ${h.effort}`)).map(([k, v]) => `${k} ×${v.length} (${Math.max(...v.map((x) => x.images))} images)`).join('; '));
const clean = execFileSync('git', ['-C', studioDir, 'status', '--short'], {encoding: 'utf8'}).trim();
const checks = {
  'finished without an error': !failed, 'inside ten minutes': total <= 600, 'the whole cut is on the timeline': (kinds.video ?? 0) >= 6, 'graphics sit on their beats, above the footage': shots.every((s) => p.clips.some((c) => c.scene === s.name && c.start === s.start && p.tracks.find((t) => t.id === c.track).name === 'Graphics')), 'every scene was built': shots.every((s) => fs.existsSync(path.join(studioDir, 'scenes', `${s.name}.html`))),
  'music and captions are on it': !!kinds.audio && !!kinds.captions, 'the team worked side by side': together >= 3, 'the Critic judged it': critiques >= 1, 'the reasoning is shown': thoughts > 0, 'everything is committed': !clean, 'the clock is off': studio.iter === null,
};
console.log(`\nTimeline: ${JSON.stringify(kinds)}, critiques ${critiques}, thoughts ${thoughts}\n${Object.entries(checks).map(([k, v]) => `${v ? 'ok  ' : 'FAIL'} ${k}`).join('\n')}\nTotal ${total.toFixed(0)} s at pace ${pace}${asleep ? ` (awake time; the Mac also slept ${Math.round(asleep / 1000)} s)` : ''}${failed ? `\n${failed.stack}` : ''}${clean ? `\nnot committed:\n${clean}` : ''}`);
studio.close();
server.close();
if (process.env.KEEP) console.log(studioDir);
else fs.rmSync(studioDir, {recursive: true, force: true});
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
