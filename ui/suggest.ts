// Prompt suggestions for the agent box, like an IDE's inline completion:
// - local: instant, from the user's own past prompts and a library of strong prompt patterns aware of the project
// - starters: a few full prompts for an empty box, picked from what is in the project
// The AI fallback (a fast model after a pause) lives in the main process: 'suggest:complete'.

export type SuggestCtx = {
  mode: 'orchestrate' | 'generate' | 'edit';
  media: {src: string; type: string; duration: number; hasAudio?: boolean}[];
  clips: number;
  hasMusic: boolean;
  hasCaptions: boolean;
  styles: string[];
  agents: string[];
  selection: number;
};

const name = (src: string) => src.split('/').pop()!;
const HISTORY = 'vs-prompt-history';

export function remember(prompt: string) {
  const p = prompt.trim();
  if (p.length < 8) return;
  try {
    const list: string[] = JSON.parse(localStorage.getItem(HISTORY) ?? '[]');
    localStorage.setItem(HISTORY, JSON.stringify([p, ...list.filter((x) => x !== p)].slice(0, 80)));
  } catch {}
}
const history = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(HISTORY) ?? '[]');
  } catch {
    return [];
  }
};

// Patterns written the way a good brief reads. {video}, {style}, {audio} fill from the project.
const PATTERNS = [
  'Turn {video} into a 30s vertical reel: cut the pauses and fillers, add word-by-word captions and a music bed that drops on the hook',
  'Make a 15s product teaser with a bold hook in the first second, three benefit beats and a logo end card',
  'Make a reel in the style of {style}, same pacing, transitions and soundtrack feel',
  'Find a soundtrack that fits this video and cut on the beat',
  'Find a free upbeat track for this reel, drop on the reveal and duck it under the voice',
  'Remove the silences and filler words from {video}',
  'Remove the ums and stutters and level the voices',
  'Add captions in the pop style, key words highlighted',
  'Add smooth transitions between every take and a punch-in on jump cuts',
  'Tighten the pacing: no shot longer than 2 seconds, cut on movement',
  'Reframe for 9:16 and keep the speaker centred',
  'Cut the best 3 moments from {video} into shorts with a hook up front',
  'Pick the strongest 20 seconds and open on the hook',
  'Make an explainer with a voice-over, animated diagrams and captions',
  'Make a launch film like an Apple keynote: big type, product hero shots, slow push-ins',
  'Add a title card over the intro and a call to action at the end',
  'Colour grade it warm and add subtle film grain',
  'Break down this reel frame by frame: the track, beat drops, transitions and effects',
  'Export a thumbnail with a bold title from the best frame',
  'Replace the music with something calmer under the talking parts',
  'Make a podcast clip with captions, a waveform and the speaker name',
  'Add sound effects on every transition and text pop',
  'Make the hook stronger: start on the most surprising line',
];

const fill = (p: string, c: SuggestCtx) => {
  const video = c.media.find((m) => m.type === 'video');
  const audio = c.media.find((m) => m.type === 'audio');
  if ((p.includes('{video}') && !video) || (p.includes('{style}') && !c.styles.length) || (p.includes('{audio}') && !audio)) return null;
  return p.replace('{video}', video ? `@${name(video.src)}` : '').replace('{style}', c.styles[0] ?? '').replace('{audio}', audio ? `@${name(audio.src)}` : '');
};

// The rest of a suggestion that continues what the user typed, or ''. Only offered at the end of the text.
export function completeLocal(text: string, c: SuggestCtx): string {
  if (text.length < 3 || /\n$/.test(text)) return '';
  const lower = text.toLowerCase();
  const pool = [...history(), ...PATTERNS.map((p) => fill(p, c)).filter((p): p is string => !!p)];
  // the whole text as a prefix
  const hit = pool.find((p) => p.length > text.length + 2 && p.toLowerCase().startsWith(lower));
  if (hit) return hit.slice(text.length);
  // the last sentence as a prefix (people write several asks in one box)
  const tail = text.match(/(?:^|[.!?,;]\s+|\band\s+)([^.!?,;]{3,})$/i)?.[1];
  if (tail && tail.length < text.length) {
    const t = tail.toLowerCase();
    const h = pool.find((p) => p.length > tail.length + 2 && p.toLowerCase().startsWith(t));
    if (h) return h.slice(tail.length);
  }
  return '';
}

// A few full prompts for an empty box, from what is in the project right now.
export function starters(c: SuggestCtx): string[] {
  const out: string[] = [];
  const talking = c.media.find((m) => m.type === 'video' && m.hasAudio !== false && m.duration > 8);
  const video = c.media.find((m) => m.type === 'video');
  if (c.selection) out.push('Tighten these clips and add a transition between them');
  if (talking && !c.clips) out.push(`Turn @${name(talking.src)} into a 30s reel with captions and music`);
  if (c.styles.length) out.push(`Make a reel in the style of ${c.styles[0]}`);
  if (c.clips && !c.hasMusic) out.push('Find a soundtrack that fits and cut on the beat');
  if (c.clips && !c.hasCaptions && c.media.some((m) => m.hasAudio)) out.push('Add pop captions to everything spoken');
  if (c.clips) out.push('Watch the cut and fix anything that looks off');
  if (video && c.clips) out.push('Remove fillers and silences, then level the voices');
  if (!c.media.length) out.push('Make a 15s product teaser with a bold hook');
  if (!c.media.length) out.push('Make an animated explainer with a voice-over');
  out.push('Break down a reel: paste an Instagram or TikTok link');
  return [...new Set(out)].slice(0, 4);
}
