# Storyforge

A macOS video editor with a team of Claude agents built in. Edit footage on a multi-track timeline like a normal NLE, and ask agents to generate motion graphics or make edits for you. You watch each agent's cursor work on the timeline live.

## What it does

- **Timeline editor.** Video, image, text, audio and motion-graphic clips on any number of video and audio tracks. Move, trim, split, ripple delete, duplicate, snap, hide, mute and lock tracks, set opacity, scale, position, volume and fades, and undo/redo everything.
- **Generate.** Write a brief and pick presets to blend. The **Director** (Claude Fable 5.2) returns a shot list you can edit and approve. **Builders** (Claude Opus 5.5) build each scene in parallel as Remotion code. The **Reviewer** (Fable) renders frames, inspects them, and sends fixes back once.
- **Edit.** The **Editor** (Opus) changes the timeline through the same operations you use (it can't break the rules your own edits follow). It can call Builders for new titles, lower thirds and overlays.
- **Multi-cursor.** Every running agent has a named, coloured cursor that moves to the clip it's working on. The clip glows in the agent's colour.
- **Prompt library.** 16 original presets in 11 categories. **Sync prompt-motion.com** pulls that gallery's prompts into a local library with creator credit.
- **History.** Every agent run and export is a git commit in the project folder. Restore any version from History.
- **Export.** Renders an H.264 MP4 with Remotion.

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

Projects live in `~/Storyforge/<name>/` (older installs keep using `~/VideoStudio/`). Each one is a Remotion project: `project.json` (the timeline), `scenes/*.tsx` (motion graphics), `public/media/` (imported files), `out/` (exports).

## Develop

```bash
npm install
npm run dev        # build the UI and start Electron
npm test           # timeline engine tests
npm run dist       # build release/Storyforge-<version>-arm64.dmg
node scripts/e2e.mjs   # full agent run against your Claude login (uses real usage)
```

Layout: `electron/` (main process, preload), `core/` (timeline engine, agents, project, render, library), `ui/` (React renderer), `template/` (new-project template), `presets/`.

## Licences and content

- Code: MIT.
- **Remotion** is free for individuals and companies of up to 3 people. Larger companies need a [company licence](https://remotion.pro).
- **prompt-motion.com** prompts belong to their creators. The sync stores them only on your Mac, keeps credit links, and is never committed or redistributed. Don't ship synced content in a build.
