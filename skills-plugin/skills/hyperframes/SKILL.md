---
name: hyperframes
description: HyperFrames craft for Storyforge scenes (HTML + GSAP rendered to video): the render contract, what each kind of video needs (launch, explainer, music, data, vertical, 3D, character), motion, captions, overlays, look, story and review. Read with storyforge-scenes when designing or fixing a scene.
---

**In Storyforge.** Storyforge renders with HyperFrames. The app owns the video: project.json is the cut, and the app
writes the root composition (`index.html`) from it and renders it. You write scenes: `scenes/<Name>.html`, one
HyperFrames sub-composition each, mounted on the timeline by the app (`storyforge-scenes` has the file shape and the
kit). There is no HyperFrames CLI here and nothing is sent anywhere. Where a reference below says:

| The reference says | In Storyforge |
| --- | --- |
| `npx hyperframes check` / `lint` / `validate` / `inspect` | the app checks your scene after you write it and sends back what to fix |
| `npx hyperframes snapshot`, `preview`, `--review`, `--at` | `preview_scene` (frames of your scene as it plays on the timeline) |
| `npx hyperframes render`, `play`, `open`, Studio, the desktop app | not yours: the user exports from the app |
| `npx hyperframes timeline --json` | `get_timeline` (or the project you were given) |
| `npx hyperframes init` / `capture` / `catch-up` / `history` | not available; the app made the project |
| `index.html` (the root, its variables, its audio) | written by the app from the timeline: never edit it |
| `compositions/<name>.html` | `scenes/<Name>.html` |
| `assets/<file>` (media, fonts) | `public/media/<file>`; fonts are already installed (any curated font by name, or `var(--sf-display)`) |
| `/media-use`, `media-treatment`, TTS, music, SFX | the timeline's tools (look, grade, voice-over, music, sound) belong to the editor, director and sound agents |
| `/hyperframes-registry` blocks | `storyforge-scenes/blocks` |
| `<script src=…gsap…>`, plugin script tags | GSAP, every plugin and the kit are already loaded |
| `window.__timelines["<id>"] = tl` | `sf.done('<Name>', tl)` (the same thing) |
| a usage note, `events`, `usage --json`, `feedback` | never: Storyforge sends nothing to HeyGen |

# HyperFrames

HyperFrames renders HTML to video by seeking a paused timeline frame by frame, so every render is identical and the
preview is the export.

## Contract (for a scene)

1. Every timed element (`<video>`, `<img>` with its own window) has `class="clip"`, `data-start` and `data-duration` in seconds, and shows over `[start, start + duration)`: land an end state just before its end. Plain elements animated by the timeline need none of this.
2. The scene's length is its clip on the timeline; the scene must work for exactly that long.
3. The scene builds one paused timeline and registers it after its tweens: `sf.done('<Name>', tl)`.
4. No `Date.now()`, unseeded `Math.random()`, network fetches, timers or `repeat: -1`. Everything visible is a function of timeline time.
5. Never tween `display`, `visibility` or `autoAlpha` on a `.clip`; animate a child.
6. No CSS `transform` on an element GSAP transforms; animate transforms, not `left`/`top`/`width`/`height`.
7. Never `play()`, `pause()` or seek media. A `<video>` in a scene is `muted`; sound lives on the timeline.
8. Fonts: any curated font by name, or the theme's `var(--sf-display)` / `var(--sf-sans)`.
9. Media paths: `public/media/...` (no leading `/`).
10. Grades, grain and vignettes on footage belong to the timeline's look (the director's `set_look`), not CSS filters on a scene's video.
11. Everything inside `<template>`, root styled as `#root`. Intended overflow or overlap: `data-layout-allow-overflow`, `data-layout-allow-overlap`.

## Keep it editable

- One scene per file, short readable ids prefixed with the scene name.
- Timed elements are written in the HTML, not made by script, each with a stable `id`.
- Every phrase the viewer reads is its own element with `data-sf-text` (the user edits words from the timeline).
- Content stays inside the 90% action-safe box, captions and key text inside 80% title-safe.

## Work loop (a builder's)

- Read your shot brief and the style. For a film over ~15 s that tells something, the director already did `references/story.md` and the spec; build the shot you were given.
- Write the scene, call `preview_scene`, look at the frames like a design lead (`references/review.md` is the bar), fix and preview once more.

## What to read

| The request | Read |
| --- | --- |
| Another film's style on a new topic | `references/look.md` |
| Launch, promo, feature | `references/types/launch.md` |
| Explainer, tutorial | `references/types/explainer.md` |
| Music video | `references/types/music.md` |
| Chart, numbers | `references/types/data.md` |
| Vertical or social clip | `references/types/vertical.md` |
| 3D, simulation, generative | `references/types/3d.md` |
| Character, mascot, story short | `references/types/character.md` |
| A real place or map; a website, PR or script; kinetic type | `references/film.md` |
| Captions; cards over a talking head | `references/captions.md`; `references/overlays.md` |
| Motion: eases, titles, cuts, punch-ins, speed, holds | `references/motion.md` |
| Scene attributes, media, lint; GSAP, Lottie, 3D, canvas | `references/format.md`; `references/runtimes.md` |
| Story and spec (directors) | `references/story.md`; `references/spec.md`; `references/storyboard.md` |
| Sound design (sound agents) | `references/sound.md` |

Remotion source to convert: `/openmontage-remotion-to-hyperframes`.
