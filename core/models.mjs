// Which model each job runs on, and why. One place for the routing so the harness, Settings and the docs agree.
//
// What each model is for (Anthropic's model guidance, Nov 2026):
// - Fable 5.2: the most capable model, for the hardest reasoning and long agentic work with many steps. Most
//   expensive, and Pro/Max plans need usage credits for it, so it only runs when Settings says the plan has it;
//   otherwise its jobs run on Opus 5.5.
// - Opus 5.5: the default for work where quality decides the result: planning, taste, and code that must look right.
// - Sonnet 5.5: fast and capable for everyday agent and coding work: tool-driven edits, research, checking frames
//   against rules. About half the price of Opus.
// - Haiku 5.5: the fast, cheap model for high-volume, short jobs with checkable output: ranking, routing,
//   extraction, quick text help, connection checks. Not for long agent loops.
export const FABLE = 'claude-fable-5-2';
export const OPUS = 'claude-opus-5-5';
export const SONNET = 'claude-sonnet-5-5';
export const HAIKU = 'claude-haiku-5-5';
export const AVAILABLE_MODELS = [FABLE, OPUS, SONNET, HAIKU];

// Bumped when the recommended routing changes, so settings saved under an older map start from the new one.
export const MAP_VERSION = 2;

// role -> {model, why}. Roles match Settings → Agents.
export const MODEL_MAP = {
  orchestrator: {model: FABLE, why: 'Plans the whole video and coordinates many agents over a long run: the hardest, longest job. Runs on Opus when the plan has no Fable.'},
  director: {model: OPUS, why: 'Makes the creative calls: story, pacing and shot plan. Taste decides the result.'},
  builder: {model: OPUS, why: 'Writes the HyperFrames (HTML + GSAP) code for each scene. Code that has to look right is where Opus pays off.'},
  visual: {model: OPUS, why: 'Judges frames across the whole video to place impact, aura and 3D moments.'},
  editor: {model: SONNET, why: 'Turns your requests into timeline tool calls. Everyday agent work: Sonnet is fast and accurate at it.'},
  reviewer: {model: SONNET, why: 'Checks rendered frames against the brief and the rules.'},
  scout: {model: SONNET, why: 'Studies a reference video and writes down its style.'},
  specialist: {model: SONNET, why: 'Focused one-off tasks brought in by other agents.'},
  music: {model: SONNET, why: 'Web research on what the soundtrack should be.'},
  soundtrack: {model: SONNET, why: 'Searches free libraries, picks a track and lays it in.'},
  slop: {model: SONNET, why: 'Applies the anti-slop rulebook to lint findings and frames, then makes small fixes.'},
};

// Jobs that are not a Settings role: short, single-purpose runs.
export const TASK_MODELS = {
  librarian: {model: SONNET, why: 'Searches the whole library, looks at stills and code, writes direction and builds from what it picks: a multi-step tool job, so Sonnet rather than Haiku.'},
  check: {model: HAIKU, why: 'Connection test: one word back.'},
  writing: {model: HAIKU, why: 'Inline text help while you type.'},
  draft: {model: SONNET, why: 'Turns a goal into a first project draft.'},
};

export const ROLE_DEFAULTS = Object.fromEntries(Object.entries(MODEL_MAP).map(([r, v]) => [r, v.model]));
