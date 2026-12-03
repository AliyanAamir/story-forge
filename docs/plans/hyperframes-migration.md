# Storyforge: Remotion to HyperFrames migration plan

HyperFrames becomes the only engine: preview, export, stills, scene authoring and scene editing. Remotion is removed. Planned against the HyperFrames 0.10.7 packages (APIs read from the npm tarballs). Items marked "verify" are answered by the Phase 0 spike.

## 1. Feasibility

Feasible, no hard blocker. Gaps in the packages and their workarounds:

| Gap | Workaround |
|---|---|
| Producer has no SDR HEVC (`mp4` is H.264; H.265 only with HDR10) | Render H.264 at crf 12, transcode with bundled ffmpeg `libx265 -tag:v hvc1` |
| No audio-only output | `processCompositionAudio(elements, baseDir, workDir, out, totalDuration, signal)` from `@hyperframes/engine`, then ffmpeg to mp3/wav |
| No `renderStill` | One-frame `range` render with `format: "png-sequence"` |
| `webm`/`mov`/`gif` force `html, body, [data-composition-id]` transparent | The generated root paints black on a full-bleed child div, never on the root |
| ffprobe comes from `@remotion/compositor-*` (`core/project.mjs`, `core/space.mjs:9`) | Add `ffprobe-static`; set `HYPERFRAMES_FFMPEG_PATH` / `HYPERFRAMES_FFPROBE_PATH` |
| Engine depends on full `puppeteer` (downloads Chrome on install) | `PUPPETEER_SKIP_DOWNLOAD=1` in `.npmrc`; ship our own headless shell |
| Telemetry | `producer`, `engine`, `player`, `sdk`, `studio-server` have no telemetry endpoints. `@hyperframes/studio` posts to PostHog (not used). The `hyperframes` CLI has telemetry and is not installed |

Facts that shape the plan:
- Pinned browser: chrome-headless-shell 158.0.8127.88 (150.0.7871.124 on macOS 12). An explicit `producerConfig.chromePath` bypasses the digest check.
- Engines need Node >= 22.19 (verify Electron's `process.versions.node`).
- Bundled `ffmpeg-static` has libx264, libx265, libvpx-vp9, prores_ks, libmp3lame, libopus.
- The vendored `hyperframes` skill tells agents to send a usage beacon and runs the CLI through `scripts/plugin-cli.mjs` (npx download). Both are removed.

## 2. Decisions

1. **Scene format:** HyperFrames HTML sub-compositions with GSAP, at `scenes/<Name>.html`. No JSX step: only HTML with ids and data attributes is editable by the SDK.
2. **project.json stays the source of truth for the cut.** `index.html` is generated from it (gitignored) on every change and before every render. `core/timeline.mjs`, undo, agent tools and the timeline UI keep working. Scene files are real source.
3. **Kit:** `kit/kit.css` + `kit/kit.js` (classic script, `window.sf`) + copy-paste HTML blocks. Helpers add tweens to elements already in the HTML; they never create timed DOM.
4. **Editor:** keep Storyforge's shell and project timeline on `@hyperframes/player`; add element-level scene editing on `@hyperframes/sdk`. Do not embed `StudioApp`.
5. **Render:** `@hyperframes/producer` in-process (`createRenderJob` / `executeRenderJob(job, dir, out, progress, abortSignal)`). No CLI.
6. **Fonts:** `@fontsource/*` woff2 vendored at build time, copied per project to `public/fonts/`, explicit `@font-face` for every family so nothing fetches Google Fonts.
7. **Existing TSX projects:** agent conversion on open, per scene, with lint + still validation. Failures show a visible "Needs rebuild" placeholder; no Remotion fallback.
8. **Agents:** a new `storyforge-scenes` skill replaces `remotion-scenes`; the `remotion-*` skills and the CLI-only HyperFrames skills are deleted; craft skills are kept and edited.
9. **Packaging:** ship chrome-headless-shell 158.0.8127.88 in the app, downloaded at build time with `@puppeteer/browsers`, passed as `chromePath`.
10. **Tests:** compose unit tests, a render smoke test, and a determinism test (same frame twice gives an identical PNG hash).

## 3. Editor

| | Embed `@hyperframes/studio` | Own UI + `@hyperframes/player` + `@hyperframes/sdk` (chosen) |
|---|---|---|
| Timeline | Studio's element timeline with keyframe lanes | Storyforge's clip timeline; scene mode adds element lanes from `comp.getElementTimings()` |
| Direct manipulation | `DomEditOverlay`, snap guides, marquee | `createIframePreviewAdapter(iframe)`: `elementAtPoint`, `applyDraft` at 60 fps, `commitPreview` on pointer-up |
| Property editing | `PropertyPanel` | Storyforge Inspector dispatching `setStyle`, `setText`, `setTiming`, `setGsapTween`, `setGsapKeyframe`, `reorderElements` |
| Undo | Studio history via studio-server | `comp.undo()/redo()` in scene mode; project undo for the cut |
| Source of truth | HTML files; edits to the generated `index.html` would fight project.json | project.json for the cut, `scenes/*.html` for scenes |
| Agents on the same project | Studio's conflict banner | The 'scenes' event reloads the open composition; scene mode is read-only while an agent works on that scene |
| Cost | 26 MB, its own file tree, render queue, agent modal, PostHog, HeyGen branding | Small API: `openComposition(html, {persist, preview})`, `EditOp`, `serialize()` |

What the user gets: click any element in an agent-built scene, drag or resize it, edit its text, colour, font, timing and eases, with undo. Remotion scenes were opaque React, so this wasn't possible before.

## 4. Target project layout

```
<project>/
  project.json            version 2, source of truth
  scenes/<Name>.html      HyperFrames sub-compositions (source)
  public/media, public/fonts
  kit/                    app-owned, recopied on open (replaces src/)
  index.html              GENERATED, gitignored
  legacy/scenes/*.tsx     converted originals (not loaded)
```
The `node_modules` symlink, `src/`, `scenes/index.ts` and `tsconfig.json` are removed on open.

## 5. Phases

### Phase 0: dependencies and spike (app unchanged)
- `package.json`: add `@hyperframes/producer`, `@hyperframes/engine`, `@hyperframes/core`, `@hyperframes/player`, `@hyperframes/sdk`, `@hyperframes/studio-server` (pinned 0.10.7), `ffprobe-static`, `@puppeteer/browsers` (dev). `.npmrc`: `PUPPETEER_SKIP_DOWNLOAD=1`.
- `scripts/fetch-chrome.mjs`: installs chrome-headless-shell 158.0.8127.88 into `vendor/chrome/`.
- `scripts/hf-spike.mjs` + `test/fixtures/hf/` (H.264 video with audio, alpha WebM over it, one scene, a CSS grade on the video wrapper, an `hf-seek` listener). It answers:
  1. Does `executeRenderJob` run in Electron main, or does it need a forked worker?
  2. Do CSS filters and transforms on a `<video>` wrapper render the same in preview and export?
  3. Does the producer copy project media (`perfSummary.tmpPeakBytes` with a 1 GB file)?
  4. How long does a one-frame `range` png-sequence render take?
  5. Does a local `<script src="kit/gsap/gsap.min.js">` work with page network blocked (`PRODUCER_RESTRICT_PAGE_NETWORK`)?
  6. What unit does the `volume` lane in `data-automation` use?

### Phase 1: composer and render engine (behind `STORYFORGE_ENGINE=hf`)
- `core/compose.mjs`: `composeProject(dir, project)` returns `{html, structureHash}` and writes `index.html`. Pure string templating:
  - Root `#root data-composition-id="main"`, `data-duration = frames/fps`, `data-width/height`, a black full-bleed first child, inline `window.__SF = {project}`, and `window.__timelines.main` as an empty paused timeline padded to the duration.
  - Tracks painted in reverse order by `z-index`. Each clip is a `div[data-clip-box]` wrapper holding:
    - video: `<video class="clip" data-start data-duration data-media-start data-playback-rate>` with `data-has-audio="true"` or `muted`; alpha clips muted.
    - audio: `<audio id class="clip" data-volume data-fade-in data-fade-out data-automation>` (`@hyperframes/core/audio-automation` from `volumeKeys`).
    - image: `<img class="clip">`. text and captions: static markup. scene: host `div data-composition-src="scenes/X.html" data-composition-id="X"`.
  - Transition pre/post rolls: a second media element for the roll window, or a freeze still from `extractFrames` in `.cache/freeze/`.
  - A missing scene becomes a placeholder host.
- `template/kit/timeline-runtime.js`: a port of `template/src/Timeline.tsx` (`transitionStyle`, `fxLook`, `Visual` motion/fade/wipe, grade, vignette, grain, `SpeedLines`), `kit/captions.tsx` (`pagesOf`, word states, a ported `spring`) and `Text3D`. One `hf-seek` listener: `frame = Math.round(e.detail.time * fps)`, then styles. Seeded `random`/`noise` ported. `window.__sf.setProject(p)` for live updates.
- Rewrite `core/render.mjs` (same exports: `FORMATS`, `SCALES`, `QUALITIES`, `renderProject`, `renderStills`, `renderClipFrames`, `exportStill`):

  | Format | Mapping |
  |---|---|
  | mp4 | `format:'mp4'`, crf 16/20/26 |
  | hevc | mp4 at crf 12, then ffmpeg libx265 crf 20/24/30 |
  | prores | `format:'mov'`, `proresProfile:'422'` |
  | webm | `format:'webm'`, crf 24/31/40 |
  | gif | `format:'gif'`, `fps: 15`, `gifLoop: 0` |
  | mp3 / wav | `processCompositionAudio` over `parseAudioElements(bundledHtml)`, then ffmpeg |

  - Scale: 0.5 by ffmpeg downscale of a 1x render; 1.5 and 2 via `outputResolution` if accepted, else ffmpeg lanczos (verify).
  - Progress: `job.stageProgress` (`capture`, `encode`, `assemble`) mapped to `{progress, rendered, total, stage}`.
  - Cancel: pass the `AbortSignal`, catch `RenderCancelledError`, rethrow "Export stopped", delete partial output.
  - Config: `hdrMode:'force-sdr'`, `producerConfig: resolveConfig({chromePath, browserGpuMode:'hardware'})`.
  - Stills: `range:{startSeconds:f/fps, endSeconds:(f+1)/fps}` + `png-sequence` into `.cache/`, ffmpeg to scaled JPEG where needed. `enableBrowserPool` on so batches share a browser.
- `core/project.mjs`: `ff()` and `probe()` use `ffprobe-static`; export `chromePath()`; drop the compositor constant. Same at `core/space.mjs:9`.
- Tests: `test/compose.test.mjs` (clip-to-attribute mapping, rolls, hidden/muted tracks, duration, transparent-background rule); `test/render.test.mjs` (skipped without `vendor/chrome`): 1 s mp4, a still, determinism (frame 12 twice, identical sha256).

### Phase 2: preview swap
- `core/preview.mjs` replaces `startPreview`: a `node:http` server on 127.0.0.1.
  - `/` serves `bundleToSingleHtml(dir, {runtime:'inline', inlineAssets:false, stampHfIds:true})` from `@hyperframes/core/compiler`.
  - `/scene/<Name>` serves `buildSubCompositionHtml(dir, 'scenes/Name.html', runtimeUrl)` from `@hyperframes/studio-server`.
  - Static project files plus `/media/*`, `/fonts/*` aliases to `public/` and `/.cache/*`, so existing preview URLs keep working.
- `electron/main.mjs`: use `core/preview.mjs`; recompose on every 'project' event and send `structureHash`; set `HYPERFRAMES_NO_TELEMETRY=1` and `DO_NOT_TRACK=1`; block `*.posthog.com` and `*.heygen.com` with `session.webRequest.onBeforeRequest`; fix the Remotion comments at lines 34 and 747.
- Rewrite `ui/components/Preview.tsx`: `import '@hyperframes/player'`; `<hyperframes-player src=… disable-click-to-play assets-loading-ui="none">`.
  - `seek(f)` → `player.seek(f/fps)`; `toggle` → `play()/pause()`; `timeupdate` → `onFrame(Math.round(currentTime*fps))`; `play`/`pause` → `onPlaying`.
  - Same `structureHash`: `player.iframeElement.contentWindow.__sf.setProject(project)`. Changed: reload `src` and re-seek.
- `ui/components/StageOverlay.tsx`: port of `template/src/editor.tsx` in the parent. Hit-tests `[data-clip-box]` in `iframeElement.contentDocument`, scales rects by the player box, pushes drag patches through `__sf.setProject`, commits with `doOp('updateClip')`.
- Delete `template/src/preview.tsx`, `editor.tsx`, `Root.tsx`, `index.ts`, `Timeline.tsx`, `template/index.html`, `template/tsconfig.json`. Remove the Vite preview server from `core/project.mjs` (Vite stays for the app UI).

### Phase 3: HTML scenes, kit, agents
- `template/kit/`: `gsap/*.min.js` (from `node_modules/gsap/dist`: SplitText, CustomEase, DrawSVG, MorphSVG, MotionPath, Flip), `kit.css`, `kit.js`.
- `kit.css`: theme variables from `project.theme` (`--sf-accent`, `--sf-accent2`, `--sf-bg`, `--sf-surface`, `--sf-text`, `--sf-muted`, `--sf-display`, `--sf-sans`, `--sf-mono`); classes `.sf-fill`, `.sf-place-{top|upper|center|lower|bottom}`, `.sf-safe`, `.sf-grain`, `.sf-vignette`, `.sf-texture-*`, `.sf-bg-{solid|grid|spotlight|mesh|aurora}`, `.sf-glass`, `.sf-sticker`, `.sf-chip`.
- `kit.js` on `window.sf` (times in seconds, every helper takes the scene's timeline, all tweens `fromTo`):
  - `sf.timeline(id)`, `sf.done(id, tl)` (registers `__timelines[id]` last)
  - `sf.reveal(tl, sel, {at, out, dur, preset})`, `sf.kinetic(tl, sel, {by, preset, stagger, at, out})`
  - `sf.highlight`, `sf.counter(tl, sel, {from, to, at, dur, decimals, prefix, suffix})`, `sf.typeOn`
  - `sf.draw`, `sf.scribble(tl, sel, {kind, at})`, `sf.punch(tl, sel, {at, every})`
  - `sf.camera(tl, sel, {push, drift, shake})`, `sf.parallax(tl, sel, depth)`
  - `sf.bars`, `sf.progress`, `sf.checklist`, `sf.slideStack`
  - `sf.rand(seed)` (mulberry32), `sf.noise(seed, t)`, eases `cut`, `carry`, `launch`, `nudge`, `sf.icon(name)`
- `skills-plugin/skills/storyforge-scenes/`: `SKILL.md` (scene file shape, kit API, contract rules, text rule: each phrase its own element with a stable id) and `blocks/*.html` (LowerThird, TitleCard, Stamp, Callout, SplitCompare, BarChart, Stat, Checklist, Text3D, SplitScreen).
- `core/project.mjs`: delete `badImports`, `syncScenes`, the `depsDir` symlink logic, `userfonts.ts`; add `listScenes(dir)`, `checkScene(dir, name)` (`@hyperframes/lint` + allowlist: script `src` only `kit/…`, no `http(s)` URLs, host id = root id = timeline key = file name), `syncFonts(dir, project)`; `openProject` copies `template/kit`; `restore` drops `syncScenes`.
- `scripts/gen-fonts.mjs`: build `assets/fonts/<Family>/*.woff2` + manifest from `@fontsource/*` for `core/fonts.mjs`. Delete `template/src/kit/*` and `userfonts.ts`.
- `core/scenetext.mjs`: reimplement on the SDK headless (`openComposition(html)`, `getElements()`, `dispatch({type:'setText'})`, `serialize()`); same exports. Remove `@babel/parser`.
- `core/studio.mjs`: `scenes/${name}.tsx` → `.html` (lines 193, 1069-1070, 1149, 2350); remove `P.syncScenes` calls; `checkScene` findings with `Fix:` text sent back to the builder once (1111-1114); add a `check_scene` tool to the builder's scene server.
- `core/agent.mjs`: rewrite `SCENE_RULES` (one `scenes/<Name>.html` in `<template>`, root `#root data-composition-id="<Name>"`, one paused GSAP timeline registered last, `fromTo` only, no timers, unseeded random or network, media as `public/media/...`, one element per phrase, never touch `index.html`, `project.json` or `kit/`); rewrite `KIT_DOC` to `sf.*`; reword `MODERN_CRAFT` and reviewer prompts; `WORKER` says HyperFrames; line 796 names `.html`.
- `core/skills.mjs`: `MOTION` drops the `remotion-*` skills, adds `storyforge-scenes`, `hyperframes`, `hyperframes-cut-the-curve`, `hyperframes-oversized-cursor`; reviewer `['motion-design','hyperframes-motion-doctrine','storyforge-scenes']`; `CAP_SKILLS.product` and `PINNED.builder` use `storyforge-scenes`; remove the `remotion-*` `TAGS`.
- Skills folder: delete the `remotion-*` folders and `hyperframes-cli`, `hyperframes-registry`, `hyperframes-media-use`, `hyperframes-figma`. Edit `hyperframes/SKILL.md` (remove CLI, usage note, `usage --json`, `init`, `capture`, desktop-app section and work loop; use Storyforge's tools); delete `hyperframes/scripts/`, `references/plugin-installation.md`, `skill-lifecycle.md`. Strip `npx hyperframes` from `hyperframes-motion-doctrine`, `hyperframes-changelog-video`, `herk-hyperframes-video-beats`. `hyperframes-captions-overlay`: captions are timeline clips here. `openmontage-remotion-to-hyperframes`: unrouted, used by Phase 5; add a kit mapping table, remove CLI steps. Update `.claude-plugin/plugin.json`.
- Wording: `core/models.mjs:25`, `core/visuals.mjs`, `core/taste.mjs:422`, `core/slop.mjs:102`, `core/clean.mjs:49`, `core/higgsfield.mjs:354`, `README.md`, `scripts/e2e.mjs`.
- Tests: update `skills.test.mjs`, `skills-routing.test.mjs`, `harness.test.mjs:34,75`, `scenetext.test.mjs`, `agent-tools.test.mjs`; add `scenecheck.test.mjs`, `kit.test.mjs`.

### Phase 4: scene editor on the SDK
- IPC `scene:read`, `scene:write` (then emit 'scenes'), `scene:commit` ("Edit <Scene>") in `electron/main.mjs` + `preload.cjs`.
- `ui/sceneSession.ts`: `openComposition(html, {persist: ipcPersistAdapter, persistPath: 'scenes/X.html', preview: createIframePreviewAdapter(player.iframeElement)})` and `attachSync(comp)`.
- `ui/components/SceneEditor.tsx`, entered by double-clicking a scene clip or "Edit scene"; the player switches to `/scene/<Name>`:
  - overlay with selection, drag and resize (`applyDraft` / `commitPreview`)
  - layers from `getRootElements()`
  - element timing rows from `getElementTimings()`, drag to `setTiming`
  - inspector: text, font, size, colour, opacity, position, z-order, tween start, duration and ease
  - Cmd-Z → `comp.undo()`; exit flushes, commits and returns to the root preview.
- Entry points and mode state in `Inspector.tsx`, `Timeline.tsx`, `App.tsx`; session types in `ui/api.ts`; the old scene-text modal in `Modals.tsx` is replaced by the editor (`sceneTexts` stays for agents).
- Agents: on 'scenes', reopen from disk; an agent focused on that clip makes the editor read-only with a banner.

### Phase 5: migrate existing projects
- `core/migrate.mjs`:
  - `needsMigration(dir)`: any `scenes/*.tsx` or `version < 2`.
  - `migrate(dir, studio)`: commit "Before HyperFrames migration"; remove the `node_modules` link, `src/`, `scenes/index.ts`; `version: 2`; `.gitignore` (`index.html`, `.cache`, `out`).
  - Per TSX scene, a builder run with a conversion prompt (TSX source, the original brief, the kit mapping, `openmontage-remotion-to-hyperframes`), then `checkScene` and one still. Pass: TSX moves to `legacy/scenes/`. Fail after one retry: `clip.needsRebuild = true`.
  - Projects with no scenes migrate instantly.
- `core/compose.mjs`: `needsRebuild` clips show a labelled placeholder in preview and are transparent in export.
- `Modals.tsx`: "Convert project" dialog with progress, and an export warning listing unconverted scenes with "Rebuild" and "Remove". `core/studio.mjs`: `rebuildScene(clipId)` reuses the builder flow.
- `test/migrate.test.mjs` with a stubbed agent.

### Phase 6: remove Remotion, package
- `package.json`: remove `remotion`, `@remotion/*`, `@babel/parser` (keep `@vitejs/plugin-react` for the UI). Add `vendor/chrome/**` and `assets/fonts/**` to `build.files`; exclude `node_modules/puppeteer/.local-*`; `dist` runs `fetch-chrome` and `gen-fonts` first. Remove the `chdir` workaround in `main.mjs` once the render work dir follows `outputPath`.
- `grep -ri remotion` returns only `legacy/`, `core/migrate.mjs` and the conversion skill.
- Packaged DMG with the network off: open, preview, export mp4, export a still.

## 6. Risks

| Risk | Verified by |
|---|---|
| CSS filters/transforms on footage differ between preview and export | Spike item 2; if they differ, grades move to ffmpeg-baked proxies and transitions keep only transform/opacity |
| Producer misbehaves in Electron main | Spike item 1; fallback `core/render-worker.mjs` (forked) with the same exports |
| Producer copies gigabytes of media | Spike item 3 |
| Stills too slow for `preview_scene` and review | Spike item 4; fallback `createCaptureSession` + `captureFrameToBuffer` reused across frames |
| Font or GSAP network fetch at render | Spike item 5 and the Phase 6 offline run |
| `hf-seek` port drifts from the current look | Golden frames: 10 fixed frames of a fixture project on the Remotion build before Phase 2, compared by PSNR |
| Preview seek not frame-exact while scrubbing | Accepted for preview; export and stills use extracted frames |
| HyperFrames is pre-1.0 | Pin 0.10.7; all imports go through `core/render.mjs`, `core/preview.mjs`, `core/compose.mjs`, `ui/sceneSession.ts` |
| Bundler rewrites scene ids, breaking SDK sync | Scene editing runs only on `/scene/<Name>` |
| TSX conversion fails or looks different | Lint + still gate, visible placeholder, pre-migration commit |
| 1.5x/2x scale path unknown | Phase 1 check of `outputResolution`; ffmpeg fallback |
| Agents run `npx hyperframes` anyway | CLI skills and launcher deleted; env opt-outs; telemetry hosts blocked; a test greps skills for `npx hyperframes` and `events --skill` |
