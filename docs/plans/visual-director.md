# Plan: Visual Director, signature effects and character lock

Goal: the studio can produce the "edit" look from the reference reel without copying its character:
sparkly 3D fonts, character lock, smooth slides inside the frame, main-character aura, blank (silhouette)
character frames and impact frames. A new **Visual Director** agent decides, across the whole cut, which
frames get which treatment. The Director stays in charge of scenes and story.

Base: `main` at 3e835dd (Higgsfield connector, skill routing, usage telemetry, builder `preview_scene`).
Run `npm test` before starting (90 passing).

## How rendering works today (what to build on)

- `template/src/Timeline.tsx` renders every clip. `Visual` applies opacity, legacy fades, camera `motion`,
  and centred `transitionIn` styles from `transitionStyle(type, role, p, seed, frame)`. A `Style` can carry
  `transform`, `filter`, directional `blur`, an `overlay` node and `hidden`.
- `core/timeline.mjs`: `EDITABLE` (fields agents may set), `TRANSITIONS`, `MOTIONS`, `checkFx()` validation,
  `behindSubject()` and `syncMattes()`. A subject cut-out is an alpha WebM clip (`alpha: true`, `matteOf: <clipId>`)
  on a "Subject" track above the original. It follows the original's position, framing and motion.
- `core/studio.mjs`:
  - `subjectMatte(clipId, {subject, text})` makes the cut-out (rembg, cached by `matteKeyOf`).
  - `timelineTools()` defines `clipShape`/`patchShape` (zod) for `add_clip`/`update_clip`.
  - `finishTools()` holds set_theme, set_look, smooth_cuts, captions, sfx and so on.
  - `directReel()` builds the Director's tools (build_plan, edit_timeline, soundtrack).
  - `soundtrack()` is the model to copy for a new agent run (spawn → tools → `drive` → commit).
- `core/agent.mjs`: role prompts, `PERSONAS`, `MODELS`. `core/skills.mjs` has `ROLE_SKILLS`, `CAP_SKILLS`, routing.
- Kit: `template/src/kit/index.tsx` (scene components). Fonts are in `core/fonts.mjs` / `template/src/kit/fonts.ts`.

## 1. Clip effects: `fx` on a clip (timeline.mjs + Timeline.tsx)

Add one field, `fx`, to visual clips. It is a list of timed treatments:

```js
fx: [{type: 'impact' | 'aura' | 'blank', at: <frame from clip start>, frames: <n>, ...options}]
```

- `core/timeline.mjs`: add `fx` to `EDITABLE`, `export const FX_TYPES = ['impact','aura','blank']`, and validation in `checkFx`:
  - `at` is ≥ 0, and `at + frames` is ≤ the clip duration;
  - `frames` is 1–90 (`impact` 1–8);
  - options are validated per type (below);
  - at most 12 entries per clip.
  Include `fx` in `describe()` output so agents see it.
- `Timeline.tsx`: in `Visual`, after the transition style, compute the active fx at `local` and merge its Style.
  Add one new Style key, `underlay` (a node drawn *before* children, inside the clip box), for effects that
  replace the background.

### impact (any visual clip): anime impact frames
- Options: `style: 'invert' | 'mono' | 'tint'` (default `mono`), `color` (tint, default theme accent), `lines: boolean` (default true), `shake: 0..1`.
- Look per frame inside the window:
  - `mono` → `grayscale(1) contrast(4) brightness(1.1)`;
  - `invert` → mono + `invert(1)` on alternating frames;
  - `tint` → mono plus a `mix-blend-mode: multiply` colour overlay.
- First frame: white flash overlay (opacity 0.9 → 0).
- `lines`: SVG overlay of 48–72 radial speed lines from a centre point (deterministic `random(seed)` for angle and width), thin
  black (or white on invert) wedges.
- Shake: `translate(±(random)*24px)` per frame scaled by `shake`; scale 1.06 punch on frame 0 easing back.
- When the clip has a subject cut-out, the tool applies the same fx to the cut-out clip too, so the subject doesn't stay in colour.

### aura (on a subject cut-out clip, `alpha: true`): main character aura
- Options: `color` (default accent), `strength: 0..1` (default 0.7), `rays: boolean`, `dim: 0..1` (background dim, default 0.35).
- Children filter: stacked `drop-shadow(0 0 R1 color) drop-shadow(0 0 R2 color)`. Drop-shadow follows the
  alpha, so it draws a glowing outline around the person. Radius pulses with `noise()` (±15%). Ramp in over 6 frames, out over 6.
- `underlay`: a semi-transparent black plate (`dim`) that dims the original footage under the subject, plus
  optional `rays` (conic-gradient light rays behind the subject, slowly rotating, `mix-blend-mode: screen`).
- Needs the cut-out: the tool calls `subjectMatte()` first (no text).

### blank (on a subject cut-out clip): blank character frames
- Options: `fill: '#fff' | '#000' | hex` (subject colour), `bg: hex` (flat background, default accent or black/white contrast),
  `outline: boolean`.
- Children filter: `brightness(0)` (black silhouette), or `brightness(0) invert(1)` for white, or for a
  hex fill `brightness(0)` plus a colour overlay using the subject as mask. Simplest is `drop-shadow` trick / CSS `mask` with the
  video frame; start with black/white only, and add hex later if cheap.
- `underlay`: a full-frame flat `bg` colour that hides the original footage for those frames.
- Typical use: 2–12 frames on a reveal, a beat drop, or between two impact frames.

## 2. Smooth slides inside the frame

New transition types in `TRANSITIONS` and `transitionStyle()`:
- `slide`: both clips move together horizontally (outgoing −100%, incoming from +100%) with `inOut` easing and
  directional blur at mid-point (re-use the `blur` key). This differs from `push` (which scales and darkens the outgoing).
- `slide-up`: the same, vertically.
- `panel`: the incoming clip enters as an inset rounded panel (scale 0.6, radius 32px, shadow) sliding in from the
  right over the outgoing clip, then expands to full frame in the second half (scale 1, radius 0). The outgoing clip dims to 0.6.
- `smooth_cuts` (finishTools) gets a `slides` style option that rotates slide / slide-up / panel.
- Kit: `<SlideStack items={[node,...]} at every={frames} direction="left|up" />` for in-scene slides (cards or frames
  sliding through the frame with the same easing). Document it in `KIT_DOC` (agent.mjs).

## 3. Sparkly 3D fonts

Kit component in `template/src/kit/index.tsx`, exported:

```tsx
<Text3D text at out size face="chrome|gold|candy|ice|accent" depth={12} sparkle={0..1} glint family="display" />
```

- Extrusion: stacked `text-shadow` layers (1px steps × depth) in a darker shade of the face colour, then one soft drop shadow.
- Face: `background: linear-gradient(...)` + `background-clip: text` per preset (chrome: white→grey→white bands;
  gold: #fff6b0→#e0a400→#8a5a00; candy: pink/purple; ice: white→cyan). Top bevel: an inner highlight via a second
  clipped layer offset 1–2px.
- Glint: a diagonal light band sweeping across the face once, clipped to the text (`mask` with the text layer).
- Sparkles: 6–14 four-point star SVGs at deterministic positions around the glyph box, each twinkling (scale and rotate
  with `noise`, staggered), `mix-blend-mode: screen`.
- Entry: the `Reveal`-style pop with a slight back-ease, plus a depth grow from 0 to `depth`.
- Timeline text clips get a `textFx` field (EDITABLE + enum `['3d-chrome','3d-gold','3d-candy','3d-ice','3d-accent']`).
  `TextClip` renders through `Text3D` when it is set. Add it to `clipShape` in `timelineTools`.
- Heavy display fonts suit it: Bowlby One, Luckiest Guy, Bagel Fat One, Titan One, Anton (already in `FONTS`).
- Add one line to `MODERN_CRAFT` (agent.mjs): 3D or sparkle type only for hooks, titles and payoff words, never body text.

## 4. Character lock

- Project field: `characters: [{name, description, refs: [media src], cutout?: src}]` in `project.json`, with a setter in
  `timeline.mjs` (`setCharacters`), max 4.
- Tool `lock_character({name, description, refs})` for Editor, Director, Orchestrator, Visual Director (put it in
  `finishTools` or a small `characterTools()`).
  - It validates that refs exist in the bin.
  - It optionally runs `cutout()` on the first ref to make a clean reference.
- `unlock_character({name})` removes an entry.
- Injection: in `Studio.common()`, when `project.characters` is non-empty, append to `systemAddendum` a short block:
  the locked characters, their refs, and the rule. The rule:
  - every generated shot passes these refs (Higgsfield: `upload_to_higgsfield` then reference);
  - builders use the cut-out;
  - the look (hair, outfit, colours, accessories) never changes between shots.
  This means the router and builders also see it (builders get it via the shot brief: append to `notes` in `buildScene`).
- Update `HIGGSFIELD_RULES` and `skills-plugin/skills/higgsfield-generate/SKILL.md`: when a character is locked, its refs are
  always the first references.

## 5. Visual Director agent (new role `visual`)

Purpose: the Director decides story and scenes. The Visual Director decides **frame-level treatments across the whole
suite**: where the impact frames, aura, blank frames, slides and 3D titles go. Every pick needs a reason in the cut.

### Agent (core/agent.mjs)
- `MODELS.visual = 'claude-opus-5-5'`. Add a `VISUAL_DIRECTOR` prompt, export a `visualDirector({...})` factory
  (same shape as `soundtrackFinder`), and add it to `PERSONAS`.
- Prompt essentials:
  1. Look first: `get_timeline`, `watch_timeline` (whole cut), `inspect_media` on hero footage, and music beats and drops
     (`dropFrames`/`beatFrames` from the music clip or `place_music`), plus transcript key words (`transcribe_media`).
  2. Build a **treatment map** before touching anything. List every candidate moment with its timeline frame, the
     treatment, and why. Sources: beat drops, the hook's first second, the payoff line, reveals, a hard cut between
     contrasting shots, and the main character's strongest pose or reaction.
  3. Budget (default, per 30 s):
     - impact frames on 2–5 hits, 2–4 frames each, only on drops or punches;
     - aura on 1–3 hero moments, 0.5–2 s each;
     - blank frames 1–2 times, 2–8 frames, as a beat between impact and reveal;
     - slides only between related shots (a list, a sequence, before/after);
     - 3D/sparkle type on the hook word and the payoff, at most 2–3 times.
     Restraint wins: a treatment on every beat is noise.
  4. Apply with the fx tools, then `watch_timeline` the affected windows and fix it, at most 2 rounds.
  5. Respect character lock: aura and blank only on the locked main character's cut-out.
- Output schema (optional, for logging and the UI): `{moments: [{frame, seconds, treatment, clipId, why}]}`.

### Tools (core/studio.mjs): `visualTools(agent)`
- `impact_frames({clipId, at, frames, style, color, lines, shake})`: frame in timeline frames; converts to clip-local;
  also applies to the clip's cut-out if one exists.
- `main_character_aura({clipId, at, frames, color, strength, rays, dim, subject})`: ensures `subjectMatte()`, then
  adds `aura` fx on the cut-out clip.
- `blank_frames({clipId, at, frames, fill, bg})`: ensures the cut-out, then adds `blank` fx.
- `slide_between({clipId, type: 'slide'|'slide-up'|'panel', frames})`: sets `transitionIn` on the later clip.
- `title_3d({text, at, duration, face, font, size, y})`: adds a text clip with `textFx` on a top track (or a scene via
  `create_motion_graphic` when it needs more than a word or two).
- `clear_fx({clipId, type?})`.
- Long mattes: re-use the existing guard from `text_behind_subject` (split the clip to the needed range first; about 0.3 s
  of processing per frame).
- Plus the read-only look tools: `get_timeline`, `watch_timeline`, `inspect_media`, `transcribe_media`, `find_moments`,
  and `lock_character`.

### Run and wiring
- `Studio.visualDirect({task, directions, parent})`: copy `soundtrack()` (spawn `'visual', 'Visual Director'`, `retryable`
  with job kind `'visual'`, MCP server `studio`, `drive`, `P.commit`). Add `'visual'` to `runJob` and to `CONTINUABLE`.
- Director (`directReel`): new tool `visual_direction({brief})` → `this.visualDirect(...)`. In `DIRECTOR_LEAD`, step 4
  (finish) calls it once after the cut and music are locked, before captions.
- Orchestrator: allow task owner `visual` in `set_tasks`, and mention it in `ORCHESTRATOR`.
- Editor: may not call it (avoids loops). The user can run it directly.
- `ROLE_MODELS` (studio.mjs), `ROLES` (electron/main.mjs, both lists incl. the reserved-name check),
  `Role` type and `ROLE_NAME`/`ROLE_JOB` (ui/api.ts), `CLASS`/`ROLE_CAPS` (CrewCard.tsx), the roster entry (Roster.tsx),
  and the Space team groups (Space.tsx).
- IPC: `'agent:visual'` in electron/main.mjs (like `'agent:soundtrack'`) and in preload `CALLS`; an `@visual` mention
  in the chat box starts it (check how `invocable` roles are routed in AgentPanel/App).
- Skills: `ROLE_SKILLS.visual = ['motion-design', 'hyperframes-motion-doctrine', 'reel-breakdown']` (routed as usual).
- Scout: add the new names to its vocabulary so breakdowns map onto them: "impact frame", "aura",
  "blank frame", "slide", "panel slide", "3D sparkle text". In the `REFERENCE_SCHEMA` recipe, allow owner `visual`.

## 6. Tests (node --test)

- `test/fx.test.mjs`:
  - `checkFx` accepts and rejects `fx` (range, types, max count);
  - `describe()` includes fx;
  - `syncMattes` keeps fx on a cut-out when the original moves;
  - the new transitions are in `TRANSITIONS`;
  - `textFx` enum validation.
- Character lock: `setCharacters` validation; `common()` adds the addendum only when characters exist.
- Visual Director: `skillsFor('visual')`; `PERSONAS.visual` exists; `MODELS.visual` is not Fable.
- Render smoke: a script or test that renders 4 stills of a sample project with each fx and each new transition via
  `renderStills(..., {sub: 'fx-check'})`. Look at them before calling it done.

## 7. Done when

- An agent can set impact, aura, blank, slide and 3D-title treatments with tools, and they render in preview and export.
- The Visual Director runs from the Director, the Orchestrator task board and `@visual`. It writes a treatment map,
  applies it within the budget, watches the result, and reports moments with reasons.
- Character lock is stored in the project and reaches every generating agent and builder.
- `npm test` passes; `npx vite build` passes; the stills from the render smoke look right.

## Order of work

1 (fx field + impact) → 2 (slides) → 3 (Text3D/textFx) → render smoke → 4 (character lock) → 5 (Visual Director
role, tools, wiring, UI) → 6 tests → commit on a branch `feat/visual-director`, push to `AliyanAamir/story-forge`.
