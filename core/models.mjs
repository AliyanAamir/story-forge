// Which model each job runs on, and why. One place for the routing so the harness, Settings and the docs agree.
//
// What each model is for (Anthropic's model guidance, Dec 2026):
// - Fable 5.2: the most capable model, for the hardest reasoning. The slowest and most expensive, and Pro/Max plans
//   need usage credits for it, so no job uses it unless the user picks it in Settings and says the plan has it;
//   otherwise those jobs run on Opus 5.6.
// - Opus 5.6: the default for work where quality decides the result: planning, taste, and code that must look right.
//   It needs an account with 30-day data retention; without it, its jobs run on Opus 5.5.
// - Opus 5.5: the previous Opus, still served: the fallback for 5.6 and a choice in Settings.
// - Sonnet 5.6: fast and capable for everyday agent and coding work: tool-driven edits, research, checking frames
//   against rules. About half the price of Opus. Sonnet 5.5 only steps in where an account does not have 5.6 yet.
// - Haiku 5.5: the fast, cheap model for high-volume, short jobs with checkable output: ranking, routing,
//   extraction, quick text help, connection checks. Not for long agent loops.
export const FABLE = 'claude-fable-5-2';
export const OPUS = 'claude-opus-5-6';
export const OPUS_55 = 'claude-opus-5-5';
export const SONNET = 'claude-sonnet-5-6';
export const SONNET_55 = 'claude-sonnet-5-5';
export const HAIKU = 'claude-haiku-5-5';
export const AVAILABLE_MODELS = [FABLE, OPUS, OPUS_55, SONNET, HAIKU];

// Bumped when the recommended routing changes, so settings saved under an older map are brought up to date.
export const MAP_VERSION = 3;

// The model choices saved in Settings, as they should be read today. Map 2 only knew "Opus" (5.5): those choices
// move to the current Opus. Sonnet 5.5 is no longer a choice, so it becomes Sonnet 5.6 wherever it was saved. Every
// other choice stays. Older maps pinned every role, so they start over.
export const upgradeModel = (model, map) => (model === SONNET_55 ? SONNET : map === 2 && model === OPUS_55 ? OPUS : model);
export function savedModels({models = {}, modelMap} = {}) {
  if (modelMap !== MAP_VERSION && modelMap !== 2) return {};
  return Object.fromEntries(Object.entries(models).map(([role, m]) => [role, upgradeModel(m, modelMap)]).filter(([, m]) => AVAILABLE_MODELS.includes(m)));
}

// role -> {model, why}. Roles match Settings → Agents.
export const MODEL_MAP = {
  orchestrator: {model: OPUS, why: 'Divides the work and hands it over within the first minutes: it has to be right and quick, and Opus 5.6 is both.'},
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

// How hard each job thinks. Set for every run: left out, the model's own default decides and the same job takes a
// different time on each model. A job that only routes, checks or searches runs low; taste and code run medium.
// Nothing runs above medium, because a whole video has to fit in ten minutes (core/iterations.mjs).
export const EFFORT = {
  orchestrator: 'low', director: 'medium', builder: 'medium', visual: 'medium', editor: 'medium', critic: 'medium',
  reviewer: 'low', scout: 'medium', specialist: 'low', music: 'low', soundtrack: 'low', slop: 'low',
};
