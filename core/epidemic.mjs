// Epidemic Sound: licensed music (55k+ tracks, stems, cut-to-length edits) and sound effects (250k+) on the user's
// own Epidemic Sound subscription, through Epidemic's remote MCP server.
//
// Epidemic only allows OAuth from a fixed list of established clients, so a desktop app like Storyforge connects with
// an MCP Server API key (epidemicsound.com → Account → API keys; valid one year). The key lives only in the store the
// app hands in (encrypted by Electron's safeStorage) and is sent as a bearer token from this process; agents never see it.
// Like Higgsfield, agents get the remote tools through an in-process server, plus import_epidemic_audio to bring a
// downloaded track or effect into the media bin.
import fs from 'node:fs';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {createSdkMcpServer, tool} from '@anthropic-ai/claude-agent-sdk';
import {z} from 'zod';

export const EPIDEMIC_URL = 'https://www.epidemicsound.com/a/mcp-service/mcp';
// voice replicas the user made of themselves stay theirs to use by hand
const HIDDEN = /UserGeneratedVoices/i;

export class Epidemic {
  constructor({store}) {
    this.store = store;
    const d = store.load() ?? {};
    this.key = d.key ?? null;
    this.tools = [];
    this.error = null;
    this.checkedAt = null;
    this.client = null;
  }

  get connected() {
    return !!this.key;
  }

  get ready() {
    return this.connected && !this.error && this.tools.length > 0;
  }

  status() {
    return {connected: this.connected, tools: this.tools.map((t) => t.name), error: this.error, checkedAt: this.checkedAt, keyHint: this.key ? `…${this.key.slice(-4)}` : null};
  }

  async close() {
    const c = this.client;
    this.client = null;
    await c?.close().catch(() => {});
  }

  async connect() {
    if (this.client) return this.client;
    if (!this.key) throw new Error('Epidemic Sound is not connected (Settings → Connections)');
    const client = new Client({name: 'storyforge', version: '0.1.0'});
    const transport = new StreamableHTTPClientTransport(new URL(EPIDEMIC_URL), {requestInit: {headers: {Authorization: `Bearer ${this.key}`}}});
    await client.connect(transport);
    this.client = client;
    return client;
  }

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

  async refresh() {
    try {
      const c = await this.connect();
      const all = [];
      let cursor;
      do {
        const r = await c.listTools(cursor ? {cursor} : {});
        all.push(...r.tools);
        cursor = r.nextCursor;
      } while (cursor);
      this.tools = all;
      this.error = null;
    } catch (err) {
      await this.close();
      this.error = /401|unauthori/i.test(String(err?.message)) ? 'The API key was refused. Create a new one under Account → API keys on epidemicsound.com (keys last one year).' : `Could not reach Epidemic Sound: ${err.message}`;
    }
    this.checkedAt = Date.now();
    return this.status();
  }

  async login(key) {
    const k = String(key ?? '').trim();
    if (k.length < 16) throw new Error('Paste the MCP Server API key from epidemicsound.com → Account → API keys');
    await this.close();
    this.key = k;
    const s = await this.refresh();
    if (s.error) {
      this.key = null;
      await this.close();
      throw new Error(s.error);
    }
    this.store.save({key: k});
    return this.status();
  }

  async logout() {
    await this.close();
    this.key = null;
    this.tools = [];
    this.error = null;
    this.store.save(null);
    return this.status();
  }

  agentServer({dir, importFile, onDownload = () => {}}) {
    const remote = this.tools.filter((t) => !HIDDEN.test(t.name));
    const schemaOf = (t) => {
      try {
        return z.fromJSONSchema(t.inputSchema ?? {type: 'object'}).shape ?? {};
      } catch {
        return {};
      }
    };
    const forward = (t) =>
      tool(t.name, `${(t.description ?? '').slice(0, 1500)}${/^Download/.test(t.name) ? '\n(Downloads count against the user\'s Epidemic Sound subscription. Then call import_epidemic_audio with the URL.)' : ''}`, schemaOf(t), async (args) => {
        if (/^Download/.test(t.name)) onDownload(t.name, args);
        const r = await this.call(t.name, args);
        return {content: r.content ?? [{type: 'text', text: JSON.stringify(r.structuredContent ?? {})}], isError: !!r.isError};
      });
    const local = [
      tool('import_epidemic_audio', 'Bring a downloaded Epidemic Sound track, stem, edit, sound effect or voiceover (the https URL a Download tool returned) into this project\'s media bin, so it can be placed with add_clip / place_music / add_sfx. Returns the media src.', {
        url: z.string().url(),
        name: z.string().max(80).optional().describe('Short file name, e.g. "noir-strings-30s" or "sfx-glass-clink"'),
      }, async ({url, name}) => {
        try {
          if (!/^https:\/\//.test(url)) throw new Error('Only https URLs');
          const res = await fetch(url);
          if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
          const type = res.headers.get('content-type') ?? '';
          const ext = path.extname(new URL(url).pathname).slice(0, 6) || (/wav/.test(type) ? '.wav' : /aac|mp4/.test(type) ? '.m4a' : '.mp3');
          const base = (name ?? path.basename(new URL(url).pathname, ext)).replace(/[^\w.-]+/g, '-').slice(0, 60) || 'epidemic';
          const file = path.join(dir, '.cache', 'epidemic', `es-${base}${ext}`);
          fs.mkdirSync(path.dirname(file), {recursive: true});
          fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
          return {content: [{type: 'text', text: JSON.stringify(await importFile(file))}]};
        } catch (err) {
          return {content: [{type: 'text', text: `import_epidemic_audio failed: ${err.message}`}], isError: true};
        }
      }),
    ];
    const tools = [...remote.map(forward), ...local];
    return {server: createSdkMcpServer({name: 'epidemic', version: '1.0.0', timeout: 30 * 60 * 1000, tools}), names: tools.map((t) => `mcp__epidemic__${t.name}`)};
  }
}

export const EPIDEMIC_RULES = `Epidemic Sound is connected (the epidemic tools): licensed music and sound effects on the user's own subscription. Prefer it over free libraries for music and sound effects, unless the brief asks for free or openly licensed music: then use search_free_music only, and no Epidemic track.
- Music: SearchRecordings with mood, genre, BPM and energy filters from the brief (SearchExternalReferences turns "sounds like <artist or song>" into a reference for SearchRecordings; SearchSimilarToRecording widens a good find). Listen with your judgement against the cut: the mood of the footage, the pace of the edit, where the hits land.
- Fit the music to the cut, not the cut to the music: EditRecording with targetDurationMs = the video length, pinning the drop or chorus at the hero moment with requiredRegionsAtOffsets; poll PollEditRecordingJob until COMPLETED, then DownloadRecordingEdit. DownloadRecording gives the full track or its stems.
- Sound effects: SearchSoundEffects for each real moment (a cap twisting, a spray, glass, a page turn, a riser into the reveal, a low hit on the logo). About 3-6 effects per 30 s, each on a real moment, never a whoosh on every cut.
- After a Download tool, call import_epidemic_audio with the URL, then place it yourself: music with place_music (one continuous clip, never chopped), effects with add_sfx src (it lands the hit on the frame). Credit is covered by the subscription; do not add credit lines to the video.
- If a download comes back FORBIDDEN, the user's plan doesn't include that kind of download. Say so once and do not retry it. For sound effects, fall back to add_sfx with a precise search (e.g. "perfume atomizer spray close", "glass bottle tap", "deep sub impact") and pick by the result, never a generic whoosh, riser or reverse.
- Audio is never a motion graphic: never ask builders (build_plan) for music or sound effects.`;
