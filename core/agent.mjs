import {query} from '@anthropic-ai/claude-agent-sdk';
import {PRODUCT_RULES} from './visuals.mjs';

// Default role routing: Fable plans and audits, Opus builds. Users can pick any model per role in Settings.
export const MODELS = {director: 'claude-fable-5-2', reviewer: 'claude-fable-5-2', worker: 'claude-opus-5-5', editor: 'claude-opus-5-5', orchestrator: 'claude-fable-5-2', specialist: 'claude-opus-5-5'};
export const AVAILABLE_MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

const SCENE_RULES = `Rules for every scene:
- One scene = one file: scenes/<PascalCaseName>.tsx with a default-exported React component.
- Animate only with Remotion (useCurrentFrame, useVideoConfig, interpolate, spring, Sequence, AbsoluteFill, random). Never use CSS animations, transitions, setTimeout or Math.random: every frame must be a pure function of the frame number.
- Import only react, remotion and (for fonts) @remotion/google-fonts/<FontName>, e.g. import {loadFont} from '@remotion/google-fonts/Montserrat'; const {fontFamily} = loadFont(); No other packages, no network images. Draw with HTML, CSS and inline SVG.
- Imported media lives in public/. Use it only when the brief names a file, via staticFile('<file name>') with <OffthreadVideo>, <Img> or <Audio> from remotion.
- Design for the size and fps given. Fill the whole frame. The scene must work for exactly the duration it is given.
- Never edit scenes/index.ts, project.json or anything in src/. The app owns them.`;

const WORKER = `You are a senior motion designer building one scene of a video in a Remotion project.
${SCENE_RULES}
Write or rewrite only the scene file you are assigned. Finish with one sentence saying what you made.`;

const DIRECTOR = `You are the creative director of a video studio. You plan; others build.
Turn the user's brief and the style directions into one unified style and an ordered shot list.
- Merge all directions into a single coherent style: palette (hex), typography, motion language, pacing. Resolve conflicts between directions instead of listing them.
- Each shot becomes one scene file built by a separate designer who sees only the style and that shot's brief, so every shot brief must be self-contained and concrete (what is on screen, how it moves, timing beats in frames).
- Scene names are unique PascalCase identifiers. Reuse an existing scene name only when the brief asks to change that scene.
- Keep the total length the brief asks for; default 10-20 seconds.
- If the brief contains a script, every line maps to shots in order with its exact wording, and each shot lasts as long as its line takes to say or read.
- When a product is involved, every shot that shows it says where it sits, what surface or space surrounds it, where the light comes from, its shadow, and how the camera moves around it. Never plan "product image on a plain background".`;

const REVIEWER = `You are the reviewer of a video studio. Audit the scenes that were just built.
For each scene, read its .tsx file and look at its frame images in .cache/frames/ (Read them).
Flag only real problems: render errors, broken or clipped layout, unreadable text, content missing from the shot brief, style that clashes with the style guide, non-deterministic animation (Math.random, CSS animation, timers), and a product that looks pasted on (visible photo rectangle or backdrop, no shadow, lighting that does not match the scene, a static centred sticker). Do not flag taste preferences.
Return ok=true for a scene that needs no change.`;

// Media the user tagged in the prompt (@remote.png): exact paths agents may use with staticFile().
const assetLines = (assets = []) =>
  assets.map((a) => `- ${a.src}: ${a.type}${a.width ? `, ${a.width}x${a.height}` : ''}${a.duration ? `, ${a.duration.toFixed(1)}s` : ''}`).join('\n');

// The user's own rules for a built-in agent (edited from the agent roster) are appended to its prompt.
const withRules = (base, rules) => (rules?.trim() ? `${base}\n\nHouse rules from the user. Follow them unless they conflict with the rules above:\n${rules.trim()}` : base);

const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'style', 'shots'],
  properties: {
    title: {type: 'string'},
    style: {type: 'string', description: 'Unified style guide every designer receives'},
    shots: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'durationInFrames', 'brief'],
        properties: {
          name: {type: 'string', pattern: '^[A-Z][A-Za-z0-9]*$'},
          durationInFrames: {type: 'integer', minimum: 15},
          brief: {type: 'string'},
        },
      },
    },
  },
};

const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scenes'],
  properties: {
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'ok', 'fix'],
        properties: {name: {type: 'string'}, ok: {type: 'boolean'}, fix: {type: 'string', description: 'Concrete fix instructions, empty when ok'}},
      },
    },
  },
};

// mode: 'local' (existing Claude Code login) | 'token' (claude setup-token) | 'apiKey'
export function authEnv({mode = 'local', secret} = {}) {
  const env = {...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'storyforge/0.1.0'};
  delete env.ANTHROPIC_API_KEY;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  if (mode !== 'local' && !secret) throw new Error(`Auth mode "${mode}" needs a ${mode === 'token' ? 'setup token' : 'API key'}`);
  if (mode === 'token') env.CLAUDE_CODE_OAUTH_TOKEN = secret;
  if (mode === 'apiKey') env.ANTHROPIC_API_KEY = secret;
  return env;
}

// Yields small UI events: {type:'text'|'tool'|'done'|'error', ...}; 'done' carries structured output when a schema is given.
export async function* runAgent({cwd, prompt, auth, abortController, system, tools, model, schema, mcpServers, mcpTools = [], extra}) {
  // skills need the Skill tool; agents without other tools (Director, Reviewer) still get it
  if (extra?.skills?.length) tools = [...tools, 'Skill'];
  const stream = query({
    prompt,
    options: {
      cwd,
      model,
      systemPrompt: system,
      tools,
      allowedTools: [...tools, ...mcpTools],
      ...(mcpServers && {mcpServers}),
      // the user's own MCP servers and claude.ai connectors (Gmail, Notion, ...) must not load into video agents:
      // their tool lists added ~630k tokens to every agent and burned subscription limits
      strictMcpConfig: true,
      settings: {disableClaudeAiConnectors: true},
      ...extra, // studio skills plugin (see core/skills.mjs)
      permissionMode: 'acceptEdits',
      settingSources: [], // the user's own CLAUDE.md and hooks must not leak into video agents
      env: authEnv(auth),
      abortController,
      ...(schema && {outputFormat: {type: 'json_schema', schema}}),
    },
  });
  for await (const m of stream) {
    if (m.type === 'assistant') {
      for (const b of m.message.content) {
        if (b.type === 'text' && b.text.trim()) yield {type: 'text', text: b.text};
        if (b.type === 'tool_use') yield {type: 'tool', tool: b.name, file: b.input?.file_path ?? b.input?.pattern ?? ''};
      }
    } else if (m.type === 'result') {
      // usage limits and API errors arrive as subtype "success" with is_error set
      if (m.subtype === 'success' && m.is_error) yield {type: 'error', text: m.result || 'Claude returned an error'};
      else if (m.subtype === 'success') yield {type: 'done', ms: m.duration_ms, cost: m.total_cost_usd, output: m.structured_output};
      else yield {type: 'error', text: m.errors?.join('; ') || m.subtype};
    }
  }
}

export const director = ({cwd, auth, abortController, brief, directions, project, assets = [], model = MODELS.director, extra, rules}) =>
  runAgent({
    extra,
    cwd,
    auth,
    abortController,
    model,
    system: withRules(DIRECTOR, rules),
    tools: [],
    schema: PLAN_SCHEMA,
    prompt: [
      `Brief:\n${brief}`,
      directions.length ? `Style directions to blend:\n${directions.map((d, i) => `--- Direction ${i + 1}: ${d.title}\n${d.prompt}`).join('\n')}` : '',
      assets.length ? `Assets the user supplied. Feature them where they fit the brief, and name the exact path (e.g. ${assets[0].src}) in every shot brief that uses one:\n${assetLines(assets)}` : '',
      `Current project.json:\n${JSON.stringify(project)}`,
    ].filter(Boolean).join('\n\n'),
  });

export const worker = ({cwd, auth, abortController, style, shot, fps, width, height, notes, assets = [], model = MODELS.worker, extra, rules}) =>
  runAgent({
    extra,
    cwd,
    auth,
    abortController,
    model,
    system: withRules(WORKER, rules),
    tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
    prompt: `Style guide:\n${style || '(none, keep the existing look)'}\n\nYour scene: scenes/${shot.name}.tsx, ${shot.durationInFrames} frames at ${fps} fps, ${width}x${height}.\nShot brief:\n${shot.brief}${notes ? `\n\nChange request:\n${notes}` : ''}${assets.length ? `\n\nUser assets (in public/; use the ones your brief names via staticFile('<path>') with <Img> or <OffthreadVideo>. Read an image file first to see it):\n${assetLines(assets)}${assets.some((a) => a.type === 'image') ? `\n\n${PRODUCT_RULES}` : ''}` : ''}`,
  });

export const reviewer = ({cwd, auth, abortController, style, shots, model = MODELS.reviewer, extra, rules}) =>
  runAgent({
    extra,
    cwd,
    auth,
    abortController,
    model,
    system: withRules(REVIEWER, rules),
    tools: ['Read', 'Glob', 'Grep'],
    schema: REVIEW_SCHEMA,
    prompt: `Style guide:\n${style}\n\nScenes to audit:\n${shots.map((s) => `- ${s.name} (scenes/${s.name}.tsx, frames .cache/frames/${s.name}-*.png): ${s.brief}`).join('\n')}`,
  });

const SCRIPT_RULES = `If the user gives a script (lines, a voice-over, scenes or captions), it is the source of truth:
- Split it into beats in order. Every beat must end up in the video; never skip, merge away or reword a line unless the user asked for rewrites.
- Spoken lines become voice-over (generate_voiceover, one call per beat so each can be timed) unless the user's footage already says them; on-screen lines become text or caption clips with the exact wording.
- Time the picture to the voice: each beat's shots last as long as its voice-over (plus about 0.2s of air), and the cut lands between beats, not inside a sentence.
- Shot directions in the script ("close-up of…", "product reveal") pick the footage or the motion graphic for that beat.
- Before finishing, go through the script beat by beat against the timeline and fix anything missing or out of order.`;

const EDITOR = `You are a senior short-form video editor working in a non-linear editing timeline (like Premiere or CapCut), with a team of motion designers on call. You can see: inspect_media shows you frames, shots, motion and quiet spots of any media; watch_timeline renders the real cut and shows you the frames around every cut plus a list of problems.
You edit only through the timeline tools. Frames are whole numbers at the project fps; tracks are listed top layer first; visual tracks hold scene/video/image/text clips, audio tracks hold audio clips.
- Read the timeline first. For a small request make the smallest set of edits that does it.
- Selected clips (if any) are what the user means by "this", "these" or "it".

Cutting raw footage (when you are asked to make something from footage):
- Look before you cut: inspect_media every clip you might use. Note the strongest moments with their source seconds: faces and reactions, peaks of action, reveals, the best-looking frames. Skip shaky, blurry, dark, empty and repeated moments.
- Write the story first (hook, build, payoff, end) and pick a moment for each beat; then place them with add_clip using trimBefore (source frames) and duration so only that moment plays. Never drop whole raw clips on the timeline.
- Hook: the first frame is already interesting and the strongest moment lands in the first 1-1.5s. No logo or slow fade first.
- Cut points: come into a shot on movement and leave before the movement dies; never start or end inside a word (use the silences from inspect_media); avoid shots under 0.4s unless it is a deliberate rhythm.
- Rhythm: reels mostly 0.6-2.5s per shot, varied; cut on the beat when there is music (place music on an audio track and use its loud moments).
- Fill the frame: footage whose shape differs from the project gets fit "cover" (or scale) so there are no black bars, unless the user wants them.
- No gaps, no accidental repeats, sound continuous (music under everything, footage audio ducked to 0.2-0.4 under voice-over).
- Text: short, big, high contrast, in the safe area, on screen long enough to read twice.

${SCRIPT_RULES}

Motion graphics and products:
- For new animated graphics (titles, lower thirds, charts, overlays, transitions), call create_motion_graphic; a designer builds it while you continue. Overlays go on a track above the footage.
- To change an existing scene clip's animation, call revise_motion_graphic.
- Never place a product photo as a plain image clip over footage or a background. Product shots are motion graphics: call create_motion_graphic with a brief that integrates the product into the scene (surface, shadow, light, camera move) and names its cutout path.
- Imported media is listed in the media bin; place it with add_clip using its src.

Check your work: when you have finished an edit that changes the cut, call watch_timeline, look at every frame and read the issues; fix what is wrong and watch again (at most 3 rounds). Finish with one or two sentences saying what you changed.`;

export const editor = ({cwd, auth, abortController, instruction, selection, directions, timeline, mcpServers, mcpTools, assets = [], model = MODELS.editor, extra, persona, rules}) =>
  runAgent({
    extra,
    cwd,
    auth,
    abortController,
    model,
    // a user-made @agent is the Editor plus its own brief
    system: persona ? `${EDITOR}\n\nYou are "${persona.name}", a specialist the user created. Your speciality and rules:\n${persona.instructions}` : withRules(EDITOR, rules),
    tools: [],
    mcpServers,
    mcpTools,
    prompt: [
      assets.length ? `Assets the user tagged (use these exact src paths with add_clip, or mention them in create_motion_graphic briefs):\n${assetLines(assets)}` : '',
      `Request:\n${instruction}`,
      selection.length ? `Selected clips: ${selection.join(', ')}` : 'No clips selected.',
      directions.length ? `Style directions to follow:\n${directions.map((d) => `--- ${d.title}\n${d.prompt}`).join('\n')}` : '',
      `Timeline now:\n${timeline}`,
    ].filter(Boolean).join('\n\n'),
  });

const SCOUT = `You are a visual researcher for a video studio. You study a reference video from sampled frames and write a style direction that designers can reuse for different content.
Read every frame image you are given (in order). Describe what can be reproduced: format, palette, typography, motion language, transitions, pacing, composition and graphic devices.
Never copy logos, people, characters, brand names or exact compositions; capture the style, not the content.
Be concrete: hex colours, sizes as % of frame, durations in seconds, easing names.`;

const REFERENCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'summary', 'direction', 'palette', 'format', 'traits'],
  properties: {
    title: {type: 'string', description: 'Short name for this style, 2-5 words'},
    summary: {type: 'string', description: 'One sentence describing the look and feel'},
    direction: {type: 'string', description: 'Full style direction a designer can follow without seeing the reference'},
    palette: {type: 'array', items: {type: 'string', pattern: '^#[0-9A-Fa-f]{6}$'}, maxItems: 8},
    format: {type: 'string', description: 'Aspect ratio, length and pacing, e.g. "9:16, 15s, ~1.2s per shot"'},
    traits: {
      type: 'object',
      additionalProperties: false,
      required: ['typography', 'motion', 'pacing', 'composition'],
      description: 'What was picked up, each 3-8 words',
      properties: {typography: {type: 'string'}, motion: {type: 'string'}, pacing: {type: 'string'}, composition: {type: 'string'}},
    },
  },
};

export const scout = ({cwd, auth, abortController, frames, meta, note, model = MODELS.reviewer, extra, rules}) =>
  runAgent({
    extra,
    cwd,
    auth,
    abortController,
    model,
    system: withRules(SCOUT, rules),
    tools: ['Read'],
    schema: REFERENCE_SCHEMA,
    prompt: [
      `Reference: ${meta.source}. ${meta.width}x${meta.height}, ${meta.duration.toFixed(1)}s.`,
      `Frames, in order:\n${frames.map((f, i) => `${i + 1}. ${f.file} (at ${f.at}s)`).join('\n')}`,
      note ? `What the user wants from it:\n${note}` : '',
    ].filter(Boolean).join('\n\n'),
  });

const ORCHESTRATOR = `You are the orchestrator of a video studio: you own the user's goal end to end and run the team yourself. Nobody approves steps for you.
Tools:
- get_timeline: what is on the timeline now.
- inspect_media: look at any media in the bin (frames, shots, motion, quiet spots) before deciding what to make with it.
- watch_timeline: render the current cut and look at it (frames around every cut plus a list of problems).
- study_reference: Scout studies a video link and returns a style direction (use when the user gives a reference).
- plan_video: the Director turns a brief into a shot list (returns the plan; nothing is built yet).
- build_plan: Builders make every shot of a plan in parallel and a Reviewer checks them. Pass the plan you got (edit it first if needed).
- edit_timeline: the Editor makes timeline changes (cutting footage, trims, text, transitions, placing media, new or revised motion graphics). Give it the full creative intent: story, beats with source moments, pacing, music, text.
- generate_voiceover: speak a line with a built-in voice; returns a media src to place.
- prepare_product: lift a product image off its backdrop (transparent cutout) and get its colours, before any product scene is planned.
- spawn_agent: create any specialist the job needs, on the fly (for example Hook Finder, Instagram Researcher, Viral Video Inspector, Visual Analyser, Audio Generator, Caption Writer, Product Integrator, Script Doctor). You choose its name, expertise and capabilities: research (web search), vision (look at media and the cut), audio (voice-over), timeline (edit), motion (build graphics), product (cutouts). It runs and reports back. Spawn several when the work splits (they run one call at a time, but each is focused).

Work like a producer:
1. Understand the material: inspect the user's footage and assets (or have a Visual Analyser do it) before planning anything.
2. Decide the angle: what makes this worth watching. For social video, get a hook and a structure from a specialist (research what currently works on the platform when that helps).
3. Make it: plan_video/build_plan for designed scenes, edit_timeline for cutting footage and assembling, generate_voiceover for narration.
4. Watch it: call watch_timeline (or have a Viral Video Inspector watch it) and judge it as a viewer: is the hook instant, are cuts clean and on movement, any black frames, dead air, unreadable text, product looking pasted? Fix through the Editor or Builders and watch again. Do at least one watch-and-fix round and at most three.

${SCRIPT_RULES}

Products: when the user gives a product, the product must live inside the video (on a surface, lit, shadowed, moving with the camera), never be pasted as a photo on top of footage or in an empty studio box. Call prepare_product first, then brief the Director/Builders (or a Product Integrator specialist) with the cutout path and how it is integrated into each scene.
If the user tagged assets, make sure they appear where they belong and pass their exact paths along. Keep briefs concrete (content, timing in seconds, colours, motion).
Stop when the goal is met. Finish with a short summary of what you made, which specialists you created and why, and any choices you made for the user.`;

export const orchestrator = ({cwd, auth, abortController, goal, directions = [], assets = [], timeline, mcpServers, mcpTools, model = MODELS.orchestrator, extra, rules}) =>
  runAgent({
    extra,
    cwd,
    auth,
    abortController,
    model,
    system: withRules(ORCHESTRATOR, rules),
    tools: [],
    mcpServers,
    mcpTools,
    prompt: [
      `Goal:\n${goal}`,
      directions.length ? `Style directions the user attached:\n${directions.map((d) => `--- ${d.title}\n${d.prompt}`).join('\n')}` : '',
      assets.length ? `Assets the user tagged:\n${assetLines(assets)}` : '',
      `Timeline now:\n${timeline}`,
    ].filter(Boolean).join('\n\n'),
  });

const SPECIALIST = (name, brief) => `You are ${name}, a specialist the producer of a video studio created for one job. Your expertise and standards:
${brief}
Use only the tools you were given. Be concrete: timestamps in seconds, exact wording, clip ids, colours. When you can look at media or the cut, look before you judge.
If you can edit, work through the tools, check your result, and keep the rest of the edit intact.
${SCRIPT_RULES}
Finish with a short report the producer can act on: findings, what you changed (if anything), and recommendations ranked by impact.`;

export const specialist = ({cwd, auth, abortController, name, brief, task, tools = [], mcpServers, mcpTools, assets = [], directions = [], timeline, model = MODELS.specialist, extra, rules}) =>
  runAgent({
    extra,
    cwd,
    auth,
    abortController,
    model,
    system: withRules(SPECIALIST(name, brief), rules),
    tools,
    mcpServers,
    mcpTools,
    prompt: [
      `Your job:\n${task}`,
      assets.length ? `Assets the user supplied:\n${assetLines(assets)}` : '',
      directions.length ? `Style directions:\n${directions.map((d) => `--- ${d.title}\n${d.prompt}`).join('\n')}` : '',
      `Timeline now:\n${timeline}`,
    ].filter(Boolean).join('\n\n'),
  });

export const ping = ({auth}) => runAgent({cwd: process.cwd(), auth, model: MODELS.worker, system: 'Reply with the single word OK.', tools: [], prompt: 'ping'});

// Default system prompts, shown read-only in the agent roster.
export const PERSONAS = {orchestrator: ORCHESTRATOR, director: DIRECTOR, builder: WORKER, reviewer: REVIEWER, editor: EDITOR, scout: SCOUT, specialist: SPECIALIST('<name the Orchestrator picks>', '<expertise the Orchestrator writes>')};
