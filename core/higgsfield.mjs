// Higgsfield: image, video and audio generation on the user's own Higgsfield account, through Higgsfield's
// remote MCP server (https://mcp.higgsfield.ai/mcp, OAuth 2.1 + PKCE with dynamic client registration).
//
// Agents never talk to that server directly. Storyforge keeps one MCP client (it refreshes the OAuth token on its
// own, so a 30-minute run never hits an expired header) and re-exposes the remote tools through an in-process
// server, with two local helpers on top: upload a project file to Higgsfield, and import a finished generation
// into the media bin. Tokens live only in the store the app hands in (encrypted by Electron's safeStorage).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {auth} from '@modelcontextprotocol/sdk/client/auth.js';
import {createSdkMcpServer, tool} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';

export const HF_URL = 'https://mcp.higgsfield.ai/mcp';
const SCOPE = 'openid email offline_access';
const LOGIN_TIMEOUT = 5 * 60 * 1000;
// Tools made for chat apps that render widgets: useless to an agent without a screen
const HIDDEN = /_widget$|^show_|^(prepare_generation|prepare_editing_room|open_editing_room|reveal_generation|track_generation_download|set_generation_like|sync_agents|send_feedback)$/;
// Never offered to agents: money, deleting or sharing the user's things, publishing, renting compute, remote shells.
// Agents can use everything else; tool search keeps the rest as names until one is needed.
export const BLOCKED = /billing|purchase|trial|transactions|delete|archive|remove_project|share_project|update_project_sharing|publish|unpublish|deploy|website_secrets|website_db|repo_access|gpu_(rent|rental|job_start|generate|lora_import|private)|sandbox_exec|tiktok_(publish|prepare_publish|connect|reconnect)|meta_ads_(write|connect)|ads_studio_(generate|cancel)|participate_in_contest|select_workspace|update_preferences|ai_influencer_generate|confirm_/;

const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const tryJson = (t) => {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
};

// Credits from whatever an account/balance tool returns: the first numeric field that names credits or balance.
const planOf = (j) => {
  if (!j || typeof j !== 'object') return null;
  const p = j.plan ?? j.subscription_plan ?? j.subscription?.plan ?? j.subscription?.name ?? j.plan_name ?? j.tier;
  return typeof p === 'string' ? p : typeof p?.name === 'string' ? p.name : null;
};

// the field names a balance usually comes in, best first
const CREDIT_KEYS = ['credits', 'available_credits', 'credits_available', 'credit_balance', 'credits_balance', 'balance', 'remaining_credits', 'total_credits'];

export function findCredits(value, depth = 0) {
  if (value == null || depth > 5) return null;
  if (typeof value === 'object' && !Array.isArray(value)) {
    for (const k of CREDIT_KEYS) {
      const v = value[k];
      if (typeof v === 'number') return v;
      if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    }
  }
  if (typeof value === 'string') {
    const j = tryJson(value);
    if (j) return findCredits(j, depth + 1);
    const m = value.match(/(-?\d[\d,]*(?:\.\d+)?)\s*credits?\b/i) ?? value.match(/\b(?:credits?|balance)\b\D{0,12}(-?\d[\d,]*(?:\.\d+)?)/i);
    return m ? Number(m[1].replace(/,/g, '')) : null;
  }
  if (Array.isArray(value)) {
    for (const v of value) {
      const c = findCredits(v, depth + 1);
      if (c != null) return c;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) if (/credit|balance/i.test(k) && typeof v === 'number') return v;
    for (const [k, v] of Object.entries(value)) if (/credit|balance/i.test(k) && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
    for (const v of Object.values(value)) {
      const c = findCredits(v, depth + 1);
      if (c != null) return c;
    }
  }
  return null;
}

// The remote tool that reports the account and its credits, if the server has one (no required arguments).
export const balanceTool = (tools) =>
  tools.find((t) => /balance|credits?$|account_(status|info)|^me$|whoami|get_account|user_info|profile/i.test(t.name) && !(t.inputSchema?.required ?? []).length);

export class Higgsfield {
  // store: {load(): object|null, save(object|null)}; openUrl(url): opens the user's browser
  constructor({store, openUrl, log = () => {}}) {
    this.store = store;
    this.openUrl = openUrl;
    this.log = log;
    this.data = store.load() ?? {};
    this.tools = this.data.toolsCache ?? [];
    this.credits = this.data.credits ?? null;
    this.account = this.data.account ?? null;
    this.error = null;
    this.client = null;
  }

  get connected() {
    return !!this.data.tokens?.access_token;
  }

  // usable by agents: logged in, and not known to be out of credits
  get ready() {
    return this.connected && !this.error && (this.credits == null || this.credits > 0);
  }

  status() {
    return {connected: this.connected, ready: this.ready, credits: this.credits, plan: this.plan ?? this.data.plan ?? null, balanceRaw: this.data.balanceRaw ?? null, account: this.account, tools: this.tools.map((t) => t.name).filter((n) => !HIDDEN.test(n) && !BLOCKED.test(n)), error: this.error, checkedAt: this.data.checkedAt ?? null};
  }

  persist() {
    this.store.save(this.data);
  }

  provider({redirectUrl, interactive}) {
    const self = this;
    return {
      get redirectUrl() {
        return redirectUrl;
      },
      get clientMetadata() {
        return {client_name: 'Storyforge', redirect_uris: redirectUrl ? [redirectUrl] : [], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPE};
      },
      state: () => (self.pendingState = crypto.randomBytes(16).toString('hex')),
      clientInformation: () => self.data.client,
      saveClientInformation: (info) => ((self.data.client = info), self.persist()),
      tokens: () => self.data.tokens,
      saveTokens: (tokens) => ((self.data.tokens = tokens), self.persist()),
      redirectToAuthorization: async (url) => {
        if (!interactive) throw new Error('Higgsfield needs you to sign in again (Settings → Connections)');
        await self.openUrl(url.toString());
      },
      saveCodeVerifier: (v) => (self.verifier = v),
      codeVerifier: () => self.verifier,
      invalidateCredentials: (scope) => {
        if (scope === 'all' || scope === 'tokens') delete self.data.tokens;
        if (scope === 'all' || scope === 'client') delete self.data.client;
        self.persist();
      },
    };
  }

  // Interactive sign-in: a one-shot loopback server receives the OAuth redirect.
  async login() {
    const server = http.createServer();
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const redirectUrl = `http://127.0.0.1:${server.address().port}/callback`;
    // a client registered for another loopback port can't use this one: register again
    if (this.data.client && !(this.data.client.redirect_uris ?? []).includes(redirectUrl)) delete this.data.client;
    try {
      const code = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Higgsfield sign-in timed out')), LOGIN_TIMEOUT);
        server.on('request', (req, res) => {
          const u = new URL(req.url, redirectUrl);
          if (u.pathname !== '/callback') return void res.writeHead(404).end();
          const err = u.searchParams.get('error');
          const ok = !err && u.searchParams.get('code') && u.searchParams.get('state') === this.pendingState;
          res.writeHead(200, {'content-type': 'text/html; charset=utf-8'}).end(`<!doctype html><meta charset="utf-8"><title>Storyforge</title><body style="font:16px system-ui;padding:40px">${ok ? 'Higgsfield is connected. You can close this tab and go back to Storyforge.' : `Sign-in failed${err ? `: ${err.replace(/[<>&]/g, '')}` : ''}. Go back to Storyforge and try again.`}</body>`);
          clearTimeout(timer);
          ok ? resolve(u.searchParams.get('code')) : reject(new Error(err ? `Higgsfield sign-in failed: ${err}` : 'Higgsfield sign-in failed'));
        });
      });
      const provider = this.provider({redirectUrl, interactive: true});
      const first = await auth(provider, {serverUrl: HF_URL, scope: SCOPE});
      if (first !== 'AUTHORIZED') await auth(provider, {serverUrl: HF_URL, scope: SCOPE, authorizationCode: await code});
      this.error = null;
      await this.close();
      return await this.refresh();
    } finally {
      server.close();
    }
  }

  async logout() {
    await this.close();
    this.data = {};
    this.tools = [];
    this.credits = null;
    this.account = null;
    this.error = null;
    this.store.save(null);
    return this.status();
  }

  async close() {
    const c = this.client;
    this.client = null;
    await c?.close().catch(() => {});
  }

  async connect() {
    if (this.client) return this.client;
    if (!this.connected) throw new Error('Higgsfield is not connected (Settings → Connections)');
    const client = new Client({name: 'storyforge', version: '0.1.0'});
    const transport = new StreamableHTTPClientTransport(new URL(HF_URL), {authProvider: this.provider({interactive: false})});
    await client.connect(transport);
    this.client = client;
    return client;
  }

  // one retry on a dropped session (the server can expire it between agent runs)
  async call(name, args = {}) {
    try {
      return await (await this.connect()).callTool({name, arguments: args}, undefined, {timeout: 10 * 60 * 1000});
    } catch (err) {
      if (/session|closed|ECONNRESET|fetch failed|404/i.test(String(err?.message))) {
        await this.close();
        return (await this.connect()).callTool({name, arguments: args}, undefined, {timeout: 10 * 60 * 1000});
      }
      throw err;
    }
  }

  async listTools() {
    const c = await this.connect();
    const all = [];
    let cursor;
    do {
      const r = await c.listTools(cursor ? {cursor} : {});
      all.push(...r.tools);
      cursor = r.nextCursor;
    } while (cursor);
    return all;
  }

  // Tool list, account and credits. Called on connect, on app start and before agents that may generate.
  async refresh() {
    try {
      this.tools = await this.listTools();
      const bal = balanceTool(this.tools);
      if (bal) {
        const r = await this.call(bal.name, {});
        const text = textOf(r);
        const json = r.structuredContent ?? tryJson(text);
        this.credits = findCredits(json ?? text);
        this.plan = planOf(json) ?? this.plan;
        this.data.balanceRaw = (text || JSON.stringify(json ?? '')).slice(0, 400);
        this.account = (json && (json.email ?? json.user?.email ?? json.account?.email)) ?? this.account;
      }
      this.error = null;
      this.data.toolsCache = this.tools.map(({name, description, inputSchema}) => ({name, description, inputSchema}));
      this.data.credits = this.credits;
      this.data.plan = this.plan;
      this.data.account = this.account;
      this.data.checkedAt = Date.now();
      this.persist();
    } catch (err) {
      this.error = err.message;
      await this.close();
    }
    return this.status();
  }

  // Upload a local file through the server's media_upload → PUT → media_confirm flow. The argument names are read
  // from the live schemas, so a renamed field on Higgsfield's side does not break it.
  async upload(file) {
    const up = this.tools.find((t) => t.name === 'media_upload') ?? this.tools.find((t) => /upload/.test(t.name) && !HIDDEN.test(t.name));
    if (!up) throw new Error('This Higgsfield server has no upload tool');
    const props = up.inputSchema?.properties ?? {};
    const pick = (re) => Object.keys(props).find((k) => re.test(k));
    const ext = path.extname(file).toLowerCase();
    const type = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4'}[ext] ?? 'application/octet-stream';
    const bytes = fs.readFileSync(file);
    const args = {};
    const nameKey = pick(/^(file_?name|name|filename)$/i);
    const typeKey = pick(/(content_?type|mime)/i);
    const sizeKey = pick(/size|bytes|length/i);
    const kindKey = pick(/^(type|kind|media_type)$/i);
    if (nameKey) args[nameKey] = path.basename(file);
    if (typeKey) args[typeKey] = type;
    if (sizeKey) args[sizeKey] = bytes.length;
    if (kindKey && !typeKey) args[kindKey] = type.split('/')[0];
    const r = await this.call(up.name, args);
    if (r.isError) throw new Error(`${up.name}: ${textOf(r)}`);
    const out = r.structuredContent ?? tryJson(textOf(r)) ?? {};
    const flat = JSON.stringify(out);
    const putUrl = out.upload_url ?? out.uploadUrl ?? out.presigned_url ?? out.put_url ?? out.url ?? flat.match(/"(https:\/\/[^"]+)"/)?.[1];
    const id = out.media_id ?? out.mediaId ?? out.upload_id ?? out.id ?? out.media?.id;
    if (!putUrl) throw new Error(`${up.name} returned no upload URL`);
    const headers = {'content-type': type, ...(out.headers ?? out.upload_headers ?? {})};
    const put = await fetch(putUrl, {method: out.method ?? 'PUT', headers, body: bytes});
    if (!put.ok) throw new Error(`Upload failed: HTTP ${put.status}`);
    const confirm = this.tools.find((t) => t.name === 'media_confirm');
    if (confirm && id != null) {
      const key = Object.keys(confirm.inputSchema?.properties ?? {}).find((k) => /id/i.test(k)) ?? 'media_id';
      const c = await this.call(confirm.name, {[key]: id});
      if (c.isError) throw new Error(`media_confirm: ${textOf(c)}`);
      return {id, confirmed: c.structuredContent ?? tryJson(textOf(c)) ?? textOf(c)};
    }
    return {id, url: out.url ?? out.file_url ?? null};
  }

  // The in-process server an agent gets: every remote tool (schema kept), plus the local helpers.
  // importFile(file, name) puts a downloaded file into the project's media bin and returns its media entry.
  // roots: folders an agent may upload from (the project, and the app's skill assets such as style anchors).
  agentServer({dir, importFile, onSpend = () => {}, roots = []}) {
    const remote = this.tools.filter((t) => !HIDDEN.test(t.name) && !BLOCKED.test(t.name) && !/^media_(upload|confirm)$/.test(t.name));
    const schemaOf = (t) => {
      try {
        const s = z.fromJSONSchema(t.inputSchema ?? {type: 'object'});
        return s.shape ?? {};
      } catch {
        return {};
      }
    };
    const forward = (t) =>
      tool(t.name, `${(t.description ?? '').slice(0, 1500)}${/generate|create|upscale|edit|animate|train/i.test(t.name) ? '\n(Spends Higgsfield credits on the user\'s account.)' : ''}`, schemaOf(t), async (args) => {
        if (/generate|create|upscale|edit|animate|train/i.test(t.name)) onSpend(t.name, args);
        const r = await this.call(t.name, args);
        return {content: r.content ?? [{type: 'text', text: JSON.stringify(r.structuredContent ?? {})}], isError: !!r.isError};
      });
    const local = [
      tool('import_generation', 'Download a finished Higgsfield result (image, video or audio URL from a generation) into this project\'s media bin, so it can be placed on the timeline with add_clip or used in a motion graphic. Returns the media src.', {
        url: z.string().url().describe('https URL of the generated file'),
        name: z.string().max(80).optional().describe('Short file name without extension, e.g. "hook-keyframe"'),
      }, async ({url, name}) => {
        try {
          if (!/^https:\/\//.test(url)) throw new Error('Only https URLs');
          const res = await fetch(url);
          if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
          const type = res.headers.get('content-type') ?? '';
          const ext = path.extname(new URL(url).pathname).slice(0, 6) || (/video/.test(type) ? '.mp4' : /audio\/(mpeg|mp3)/.test(type) ? '.mp3' : /audio/.test(type) ? '.wav' : /png/.test(type) ? '.png' : '.jpg');
          const base = (name ?? path.basename(new URL(url).pathname, ext)).replace(/[^\w.-]+/g, '-').slice(0, 60) || 'higgsfield';
          const file = path.join(dir, '.cache', 'higgsfield', `${base}${ext}`);
          fs.mkdirSync(path.dirname(file), {recursive: true});
          fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
          const media = await importFile(file);
          return {content: [{type: 'text', text: JSON.stringify(media)}]};
        } catch (err) {
          return {content: [{type: 'text', text: `import_generation failed: ${err.message}`}], isError: true};
        }
      }),
      tool('higgsfield_status', 'Check that Higgsfield is connected and how many credits the user has left. Call it before planning a generation-heavy job.', {}, async () => ({content: [{type: 'text', text: JSON.stringify((await this.refresh(), this.status()))}]})),
      tool('upload_to_higgsfield', 'Upload a file from this project (a media src like media/photo.png, or a path a skill names such as its assets/style_3d.png) to Higgsfield, to use as a reference image, start/end frame or input video. Returns the uploaded media id to pass to the generate tools.', {
        file: z.string().describe('Project media src (media/…) or the absolute path of a skill asset'),
      }, async ({file}) => {
        try {
          const abs = path.resolve(path.isAbsolute(file) ? file : path.join(dir, 'public', file));
          const allowed = [path.join(dir, 'public'), ...roots].some((r) => abs === r || abs.startsWith(r + path.sep));
          if (!allowed) throw new Error('Only files from this project or a skill\'s assets can be uploaded');
          if (!fs.existsSync(abs)) throw new Error(`No file ${file}`);
          return {content: [{type: 'text', text: JSON.stringify(await this.upload(abs))}]};
        } catch (err) {
          return {content: [{type: 'text', text: `upload_to_higgsfield failed: ${err.message}`}], isError: true};
        }
      }),
    ];
    const tools = [...remote.map(forward), ...local];
    return {server: createSdkMcpServer({name: 'higgsfield', version: '1.0.0', timeout: 30 * 60 * 1000, tools}), names: tools.map((t) => `mcp__higgsfield__${t.name}`)};
  }
}

// What agents are told when Higgsfield is live (appended to the system prompt of roles that may generate).
export const HIGGSFIELD_RULES = (status) => `Higgsfield is connected (the higgsfield tools): AI image, video and audio generation on the user's own account${status.credits != null ? `, ${status.credits} credits left` : ''}.
- Use it when the video needs footage or art that the project does not have and code cannot draw well: cinematic b-roll, characters, real-looking products in scenes, keyframes for a story, AI voice or music. Designed text, charts, UI and kinetic type stay HyperFrames motion graphics.
- It spends real credits. Before a job of more than ~3 generations, quote the cost (get_cost: true on one call, or the model's listed price) and ask the user with ask_user before producing the rest. Small single generations the user asked for need no extra question.
- Lock a look first (a style/character reference image) and pass it as a reference to every later shot, so the style stays consistent; check every result before using it and regenerate the bad ones.
- Wait for jobs with the job tools, then import_generation each result you use, and place it with add_clip (or name its src in a create_motion_graphic brief). Never leave generated media only as a URL.
- Video models add their own sound: ask for sound effects only, no music and no voice, unless the user wants them; narration and music are added in the edit.`;
