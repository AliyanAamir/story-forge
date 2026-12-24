# Storyforge

A macOS video editor with a team of Claude agents built in. Edit footage on a multi-track timeline like a normal NLE, and ask agents to generate motion graphics or make edits for you. You watch each agent's cursor work on the timeline live.

## What it does

- **Timeline editor.** Video, image, text, audio and motion-graphic clips on any number of video and audio tracks. Move, trim, split, ripple delete, duplicate, snap, hide, mute and lock tracks, set opacity, scale, position, volume and fades, and undo/redo everything.
- **A whole video in five to ten minutes.** Give the **Orchestrator** a goal. The story plan starts at once from your footage's transcript and your own reference reels; the **Director** then runs the Editor, the Builders and the soundtrack side by side, a **Critic** scores the render, and the fixes go in. The job runs in at most three iterations on one clock (`core/iterations.mjs`), shown in the agent panel, and ends inside ten minutes.
- **Generate.** Write a brief and pick presets to blend. The **Director** returns a shot list you can edit and approve. **Builders** build each scene in parallel as HyperFrames scenes (HTML + GSAP). The **Reviewer** renders frames, inspects them, and sends fixes back once.
- **Models.** Claude Opus 5.6 for planning, taste and scene code, Sonnet 5.5 for everyday edits and checks, Haiku 5.5 for short jobs; Settings changes the model of any role (`core/models.mjs`). Opus 5.6 needs an account with 30-day data retention; without it, those jobs run on Opus 5.5.
- **Edit.** The **Editor** changes the timeline through the same operations you use (it can't break the rules your own edits follow). It can call Builders for new titles, lower thirds and overlays.
- **Multi-cursor.** While an agent acts, its named, coloured cursor glides to the clip it is changing, on the timeline and on the preview, and clicks; several agents show at once. No cursors sit idle.
- **Edit inside motion graphics.** Double-click a motion graphic in the preview to enter it: click any element, drag to move, drag a corner to resize, double-click to retype, and change colour, size, weight or opacity from its toolbar. Edits save into the scene file and undo like any other edit.
- **Prompt library.** 16 original presets in 11 categories. **Sync prompt-motion.com** pulls that gallery's prompts into a local library with creator credit.
- **History.** Every agent run and export is a git commit in the project folder. Restore any version from History.
- **Export.** Renders with [HyperFrames](https://github.com/heygen-com/hyperframes) in a headless Chrome shipped with the app: MP4 (H.264 or HEVC), ProRes, WebM, GIF, MP3 or WAV, with optional cinematic motion blur. Nothing is sent anywhere.

## Claude access

Pick a mode under **Claude access** (top right):

| Mode | Setup | Billing |
|---|---|---|
| Claude Code login (default) | Install Claude Code, run `claude` once and log in | Your Claude subscription |
| Setup token | Run `claude setup-token`, paste the token | Your Claude subscription |
| API key | Paste a Claude Console key | Pay per use |

Tokens and keys are encrypted with the macOS Keychain (Electron `safeStorage`). Agents run on Claude Code through the Claude Agent SDK. They load none of your own `CLAUDE.md`, hooks or settings, and can only touch files inside the project folder.

Subscription use draws on your plan's limits. Parallel agents use them faster; set **Parallel agents** to fewer if you hit limits.

## Install

Download the DMG from Releases, drag **Storyforge** to Applications. The build is not notarised yet, so the first time, right-click the app and choose **Open** (or run `xattr -cr "/Applications/Storyforge.app"`).

Projects live in `~/Storyforge/<name>/` (older installs keep using `~/VideoStudio/`). Each one is a HyperFrames project: `project.json` (the timeline), `scenes/*.html` (motion graphics), `public/media/` (imported files), `out/` (exports). `index.html` is written from `project.json` and `kit/` is the app's (both are recreated). Projects from before the move to HyperFrames keep their old scenes in `legacy/scenes/` and offer to convert them when opened.

## Develop

```bash
npm install
node scripts/fetch-chrome.mjs   # the headless Chrome renders use (once)
node scripts/fetch-ffprobe.mjs  # ffprobe matching the bundled ffmpeg (once)
npm run dev        # build the UI and start Electron
npm test           # timeline engine tests
npm run dist       # build release/Storyforge-<version>-arm64.dmg
node scripts/e2e.mjs   # full agent run against your Claude login (uses real usage)
node scripts/loop-check.mjs <project folder>   # the whole creation loop, timed, with a scripted model (no login)
```

Layout: `electron/` (main process, preload), `core/` (timeline engine, agents, project, compose and render, preview, library), `ui/` (React renderer), `template/` (new-project template and the scene kit in `template/kit/`), `presets/`, `assets/fonts/` (the curated fonts, from `scripts/gen-fonts.mjs`).

## Licences and content

- Code: MIT.
- **HyperFrames** is Apache-2.0. Its usage reporting is never used: Storyforge does not install its CLI, sets its opt-outs and blocks its analytics hosts.
- **GSAP** and its plugins are free under GSAP's standard licence.
- Fonts in `assets/fonts` are from Google Fonts (OFL / Apache).
- **prompt-motion.com** prompts belong to their creators. The sync stores them only on your Mac, keeps credit links, and is never committed or redistributed. Don't ship synced content in a build.
