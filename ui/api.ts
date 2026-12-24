export type Clip = {
  id: string; track: string; type: 'scene' | 'video' | 'image' | 'audio' | 'text' | 'captions'; start: number; duration: number;
  name?: string; scene?: string; brief?: string; src?: string; trimBefore?: number; sourceDuration?: number;
  volume?: number; opacity?: number; scale?: number; x?: number; y?: number; fadeIn?: number; fadeOut?: number;
  text?: string; fontSize?: number; color?: string; background?: string; align?: 'top' | 'center' | 'bottom'; fontWeight?: number;
  speed?: number; transition?: 'fade' | 'slide' | 'zoom' | 'wipe'; fit?: 'contain' | 'cover';
  transitionIn?: {type: string; frames: number} | null; motion?: string; motionAmount?: number; role?: 'music' | 'sfx'; duck?: number; volumeKeys?: [number, number][];
  words?: {text: string; start: number; end: number}[]; captionStyle?: string; highlight?: string[]; captionY?: number;
  captionColor?: string; captionAccent?: string; captionBg?: string; captionStroke?: boolean; captionGlow?: number; captionFocus?: boolean; glow?: number; focus?: boolean; captionScale?: number; font?: string; captionFont?: string; alpha?: boolean; matteOf?: string;
  keys?: ClipKey[]; origin?: [number, number]; ramp?: [number, number][];
  grade?: Grade | null; backdrop?: Backdrop | null;
};
// one keyframe: frames from the clip start, the properties it sets, and how the clip arrives at it
export type ClipKey = {at: number; x?: number; y?: number; scale?: number; rotate?: number; opacity?: number; blur?: number; ease?: string};
export type Track = {id: string; kind: 'video' | 'audio'; name: string; muted?: boolean; hidden?: boolean; locked?: boolean};
export type Media = {src: string; type: 'video' | 'audio' | 'image'; duration: number; width?: number; height?: number; hasAudio?: boolean; thumb?: string | null};
export type Grade = {grade?: string; exposure?: number; contrast?: number; saturation?: number; temperature?: number; tint?: number; fade?: number; shadows?: string; highlights?: string; split?: number};
export type Look = Grade & {grain?: number; vignette?: number; subject?: 'same' | 'natural'};
export type Backdrop = {color: string; style?: string; line?: string; shadow?: number; at?: number; frames?: number};
export type Project = {title: string; fps: number; width: number; height: number; style: string; tracks: Track[]; clips: Clip[]; media: Media[]; look?: Look};
export type Snapshot = {project: Project; canUndo: boolean; canRedo: boolean};
export type AgentEvent = {type: 'text' | 'tool' | 'done' | 'error' | 'ask' | 'user' | 'answer' | 'restart'; text?: string; tool?: string; file?: string; cost?: number; ms?: number; at: number};
export type Agent = {id: string; role: Role; name: string; model: string; color: string; status: 'running' | 'done' | 'error'; log: AgentEvent[]; focus: string | null; startedAt: number; retryable?: boolean; continuable?: boolean; job?: {kind: string; args: Record<string, any>}; parent?: string; parentName?: string; purpose?: string; capabilities?: string[]; question?: {id: string; text: string; options: string[]} | null; queued?: string};
export type LibraryItem = {
  id: string; source: 'preset' | 'prompt-motion' | 'reference'; kind: 'prompt' | 'skill'; title: string; categories: string[]; prompt?: string | null;
  creator?: string; credit?: string; url?: string; poster?: string; preview?: string; skill?: {install?: string; repo?: string} | null; palette?: string[]; thumb?: string; summary?: string; format?: string; traits?: {typography: string; motion: string; pacing: string; composition: string};
};
export type Shot = {name: string; durationInFrames: number; brief: string};
export type Plan = {title: string; style: string; shots: Shot[]; assets?: string[]};
export type Direction = {title: string; prompt: string};
export type Commit = {sha: string; when: string; message: string; at?: number};

declare global {
  interface Window {
    studio: {
      call: <T = any>(channel: string, ...args: any[]) => Promise<T>;
      on: (channel: string, cb: (data: any) => void) => () => void;
      pathForFile: (f: File) => string;
    };
  }
}

export const call = <T = any,>(channel: string, ...args: any[]) => window.studio.call<T>(channel, ...args);
export const on = (channel: string, cb: (data: any) => void) => window.studio.on(channel, cb);
export const op = (name: string, args: object) => call<string | string[] | null>('op', name, args);

export const end = (c: Clip) => c.start + c.duration;
export const projectDuration = (p: Project) => Math.max(0, ...p.clips.map(end));
// "claude-opus-5-6" → "Opus 5.6"; the family ("opus") picks the colour
export const modelFamily = (m: string) => m.match(/fable|opus|sonnet|haiku/)?.[0] ?? '';
export const modelLabel = (m: string) => {
  const [, family, version] = m.match(/(fable|opus|sonnet|haiku)-(\d+(?:-\d{1,2})?)(?!\d)/) ?? [];
  return family ? `${family[0].toUpperCase()}${family.slice(1)} ${version.replace('-', '.')}` : m;
};
// what the running job's clock says (core/iterations.mjs face())
export type JobClock = {n: number; max: number; label: string; left: number; of: number; endsAt: number | null; paused: boolean};
export type Role = 'orchestrator' | 'director' | 'builder' | 'reviewer' | 'editor' | 'scout' | 'specialist' | 'music' | 'soundtrack' | 'visual' | 'slop';
export type CustomAgent = {name: string; instructions: string; model: string; capabilities?: string[]};
// what each ability unlocks for a saved @agent (no list = everything)
export const AGENT_CAPS: Record<string, string> = {timeline: 'Cut, trim, add clips, captions, music, transitions', vision: 'Watch footage and the cut, transcribe, find moments', audio: 'Voice-over, sound levels, music ducking', motion: 'Have Builders make animated scenes', product: 'Cut people and products out of images', research: 'Search and read the web for trends'};
export type ModelPick = {model: string; why: string};
export type Settings = {concurrency: number; models: Record<Role, string>; available: string[]; recommended?: Partial<Record<Role, ModelPick>>; tasks?: Record<string, ModelPick>; fablePlan?: boolean; stepByStep?: boolean; customAgents: CustomAgent[]; disabledSkills: string[]; rules: Partial<Record<Role, string>>; slopAuto?: boolean};
export type Skill = {id: string; name: string; description: string; builtin: boolean; source: string | null; enabled: boolean; roles?: string[]};
export const ROLE_NAME: Record<Role, string> = {orchestrator: 'Orchestrator', director: 'Director', builder: 'Builders', reviewer: 'Reviewer', editor: 'Editor', scout: 'Scout', specialist: 'Specialists', music: 'Music Researcher', soundtrack: 'Soundtrack Finder', visual: 'Visual Director', slop: 'Slop Killer'};

// Links pasted into prompts are shown as their own chips with the platform they come from.
const PLATFORMS: [RegExp, string][] = [[/instagram\.com/, 'Instagram'], [/(facebook\.com|fb\.watch)/, 'Facebook'], [/tiktok\.com/, 'TikTok'], [/(youtube\.com|youtu\.be)/, 'YouTube'], [/vimeo\.com/, 'Vimeo'], [/(twitter\.com|x\.com)/, 'X'], [/dribbble\.com/, 'Dribbble'], [/behance\.net/, 'Behance'], [/github\.com/, 'GitHub']];
export const platformOf = (url: string) => PLATFORMS.find(([re]) => re.test(url))?.[1] ?? 'Link';
export const linksIn = (text: string) => [...new Set(text.match(/https?:\/\/[^\s<>"')]+/g) ?? [])];
// Settings changes are announced so every open picker stays in sync.
export const saveSettings = async (patch: Partial<Omit<Settings, 'available'>>) => {
  await call('settings:set', patch);
  window.dispatchEvent(new Event('vs-settings'));
};
export const tc = (frame: number, fps: number) => {
  const s = Math.floor(frame / fps);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}:${String(Math.floor(frame % fps)).padStart(2, '0')}`;
};

export function snap(value: number, points: number[], threshold: number) {
  let best = value;
  let dist = threshold + 1;
  for (const pt of points) {
    const d = Math.abs(pt - value);
    if (d < dist) [best, dist] = [pt, d];
  }
  return dist <= threshold ? best : value;
}

// One colour per agent, shared by avatars, the roster and @tags in prompts.
export const AGENT_COLORS: Record<string, string> = {orchestrator: '#f783ac', director: '#ff6b6b', builder: '#fcc419', reviewer: '#22b8cf', editor: '#4dabf7', scout: '#51cf66', specialist: '#b197fc', music: '#ff922b', soundtrack: '#20c997', visual: '#e599f7', 'visual director': '#e599f7', slop: '#ff8787', 'slop killer': '#ff8787', 'music researcher': '#ff922b', 'soundtrack finder': '#20c997'};
const CUSTOM_COLORS = ['#f06595', '#ff922b', '#94d82d', '#b197fc', '#20c997', '#e599f7'];
export const agentColor = (name: string) => AGENT_COLORS[name.toLowerCase()] ?? CUSTOM_COLORS[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % CUSTOM_COLORS.length];

// A real timeline change made by an agent, acted out by a short-lived cursor.
export type Gesture = {
  id: string; agentId: string; name: string; role: Agent['role']; color: string; clipId: string;
  kind: 'move' | 'trim' | 'split' | 'add' | 'delete' | 'update';
  from: {start: number; duration: number; track: string}; to: {start: number; duration: number; track: string};
  edge?: 'left' | 'right'; at?: number;
};

// The events of an agent's latest run: a Run again / Continue keeps earlier runs in the log after a 'restart' marker
export const currentRun = (log: AgentEvent[]) => {
  for (let i = log.length - 1; i >= 0; i--) if (log[i].type === 'restart') return log.slice(i + 1);
  return log;
};
