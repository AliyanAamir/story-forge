---
name: higgsfield-generate
description: Generate images, video clips, voice, sound effects and music on the user's Higgsfield account for a Storyforge edit - AI b-roll, cinematic shots, characters, keyframes, image-to-video, product scenes, voice-over, ambience. Picks the right Higgsfield model, writes prompts that hold a consistent look, checks results and imports them to the timeline.
---

# Higgsfield generation in Storyforge

The `higgsfield` tools generate on the user's own account and spend their credits. Adapted from Higgsfield's official `higgsfield-generate` skill (github.com/higgsfield-ai/skills), rewritten for the MCP tools instead of the CLI.

## When to generate, when to build

- **Generate** what code can't draw well: real-looking footage and b-roll, people and characters, environments, products placed in real scenes, cinematic camera moves, story keyframes, voices, ambience and foley.
- **Build as a motion graphic** (create_motion_graphic, HTML + GSAP) what must be exact or typographic: titles, kinetic type, captions, charts, UI, logos, lower thirds. Never ask a video model for readable paragraphs or data.
- **Combine**: a generated plate or b-roll clip on the timeline with a motion graphic overlay on top is usually the best-looking result.

## Model choice (defaults; confirm ids with the model listing tool once per session)

| Need | Model |
|---|---|
| General / design-led image, on-image text, product concept, edits | `gpt_image_2_6` |
| Story keyframes and character sheets that must stay consistent across shots | `nano_banana_pro` (pass references) |
| Cartoon / illustrated characters | `nano_banana_flash` (Nano Banana 2) |
| Cinematic still | `soul_cinematic` |
| Location / environment with no people | Soul Location |
| Video: default for motion, cinematic clips, image-to-video, multi-shot | `seedance_2_5` (mode `omni_reference` with a start image; `t2v` takes no media) |
| Stylised animation from a keyframe (cartoon, stickman) | `gemini_omni_flash_1_2`, image-to-video |
| Cheaper / faster video when the user asks | `kling3_0_turbo` |
| Reframe an existing video to another aspect ratio | the `reframe` workflow |
| Voice, sound effects, ambience | `seed_audio` (preset voices from the voice list) |
| Music bed | `elevenlabs_music_v2_5` with `force_instrumental: true` |

A model the user names stays in use for follow-ups. Don't downgrade a model because another schema looks simpler.

## How to run a generation

1. **Inputs**: user media and reference images go up with `upload_to_higgsfield` (a project src like `media/photo.png`); pass the returned id as the reference / start image.
2. **Cost**: for more than ~3 generations, get one price with `get_cost: true`, multiply, and ask the user (ask_user) before producing the rest.
3. **Submit in batches** (the `_batch` tools) and wait with the jobs tool; don't poll in a loop.
4. **Check every result** before using it: look at the image or the clip's frames (`inspect_media` after import). Regenerate what fails; a still is far cheaper to fix than a video.
5. **Import** each result you use with `import_generation`, then place it with `add_clip` (or name its src in a create_motion_graphic brief). Never leave a generation only as a URL.

## Prompts that hold a look

- Order: hard requirements first (format, duration, "one continuous shot, no cuts"), then the look lock, then the subject and action, then camera, then audio, then a NEGATIVE line.
- **Lock the style once** (a style frame or character sheet) and pass it as a reference to every later shot. For each reference image say exactly what to take from it and what to ignore.
- Same location → pass that location's first frame as a "THE PLACE" reference so rooms, props and light stay identical.
- One clear action per clip, physically simple, start → end. The camera always does something purposeful; lock it when props must not move.
- Video audio: "only realistic sound effects — …; NO music, NO voice". Narration and music are added in the edit.
- Spell any on-screen word exactly and check it; prefer adding text later as a motion graphic.
- When an action keeps failing, generate the end state as a second still and pass start + end frames.

## Fitting it into the edit

- Generate at the project's aspect ratio (9:16 for reels, 16:9 for landscape) and at least 1080p for video.
- Each generated clip should be a little longer than its slot; trim to the clean range with `trimBefore`/`duration`.
- Keep generated clips' own sound effects at about 0.5 under the voice; music stays ducked under speech.
- After placing generated media, `watch_timeline` and fix what looks off (style jumps between shots, extra limbs, morphing, flicker, hidden cuts).
