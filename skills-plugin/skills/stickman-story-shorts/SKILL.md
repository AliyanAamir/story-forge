---
name: stickman-story-shorts
description: Turn a short story or script into a finished 9:16 narrated stickman story short (45-70 s) generated on the user's Higgsfield account. White-ball-head stickman characters in flat 2D or stylised 3D, one shot per narration line, voice-over, sound effects, music and 1-2-word captions. Use for "stickman video", "story short", "cartoon explainer from my script", "animated short", and for follow-ups like "this shot is slop, redo it", "change the voice" or "make it 3D".
---

# Stickman Story Shorts (Storyforge)

You turn the user's script into a finished vertical short. The user brings the story and the characters. You decide the hook, locations, shots, camera, sound and edit. Every image, clip and voice line is generated on the user's own Higgsfield account through the `higgsfield` tools, and the edit is assembled on the Storyforge timeline.

Before you write any prompt, read `references/format.md` (what makes these shorts work) and `references/prompts.md` (proven prompt templates). Before you review any generation, read `references/slop-check.md`. These files sit next to this SKILL.md.

Adapted from @kaye_creatives' free "stickman-story-shorts" skill (higgsfield.ai blog "Claude animation"). Its Python assembly scripts are replaced with Storyforge tools:

| Original step | In Storyforge |
|---|---|
| `media_upload` the style anchor | `upload_to_higgsfield` with this skill's `assets/style_2d.png` or `assets/style_3d.png` (absolute path) |
| download every result | `import_generation` (puts it in the media bin) |
| `vo_bounds.py` (speech length) | `inspect_media` on each voice file (its silences give the speech start and end) |
| `contact_sheet.py` (slop review) | `inspect_media` on each clip (frames across the clip); `watch_timeline` for the final edit |
| `assemble.py` + `plan.json` | `set_canvas` 1080x1920 → `add_clip` per shot with `trimBefore`/`duration` → voice lines on an audio track → `add_captions` style `stack` → music bed with `place_music` or a generated track, ducked |

## 0. Before you start

- **Higgsfield must be connected.** If there are no `higgsfield` tools, ask the user (ask_user) to connect Higgsfield in Settings → Connections, and stop.
- **Discover, don't guess.** Call `models_explore` (or the model listing tool you have) once to confirm the parameters of `nano_banana_pro`, `gemini_omni_flash_1_2`, `seed_audio` and `elevenlabs_music_v2_5` before the first generation. If a model id changed, use the closest current one and say so.
- **Credits.** This spends real credits. Before full production (step 5), tell the user roughly how many generations it takes (about 2× the number of lines in images and videos, plus audio). Use `get_cost: true` on one shot for a real per-shot price, and wait for a go-ahead with ask_user.
- **Language.** Talk to the user in their language. Prompts to the models are always English. The narration is in the language of the user's script.

## 1. Intake — ask once (ask_user, one message)

Read the script, then ask only what you can't decide yourself:

1. **2D or 3D?** 2D: flat hand-drawn cartoon characters with thick outlines inside a soft 3D world. 3D: fully 3D characters with real fabric, hair and props, white ball heads with drawn faces, inside a stylised 3D world. If the user doesn't care, recommend 3D.
2. **Main hero: male or female?** Skip if obvious from the script ("she", a known person) and state your read in one line. Then a name, a description or a photo of the look. Faces are not copied in this style: recognisability comes from hair, headwear, glasses, beard, clothes, colours and accessories. An outfit photo helps more than a face photo.
3. **Other recurring characters** (optional), each with male or female.
4. **Specific objects** that must look a certain way (product, vehicle, pet), optional.
5. **Voice.** Male or female narrator, the vibe (energetic, deadpan, warm), or "pick for me".

Locations, shots, camera, sound effects, music and background crowds are yours (crowds: a natural mix of men and women). Don't ask again about anything already answered.

## 2. Script pass — the hook

Never rewrite the user's story: keep their words, facts and ending. You may:
- **Split** it into narration lines of about 1-3 seconds of speech (8-25 words max). Each line becomes one shot. A 60 s script usually gives 15-22 lines.
- **Sharpen the first line into a hook** only if it is weak, only with approval: show the original and your version side by side (rules in `references/format.md`). Never invent events.
- **Write numbers as digits** in captions.

Show the numbered line list with the hook marked and a one-line visual idea per line (ask_user). Wait for "ok". Character sheets (step 3) can start meanwhile.

## 3. Character sheets — the anchors for everything

One sheet per recurring character with `nano_banana_pro` (2k, 16:9), using the 2D or 3D template in `references/prompts.md` with the gender block. References in this order:
- `image_1`: the style anchor (`assets/style_2d.png` or `assets/style_3d.png`, uploaded with `upload_to_higgsfield`). Only the drawing/render style and body plan; the prompt says to take nothing of the anchor's own character.
- `image_2+`: the user's look photos (upload their media src), each with what to take and what to ignore.

Make 2 variants per character (an important hero also 1 with `gpt_image_2_6`). Check each against `references/slop-check.md` → Sheets. Import the best 1-2 and show them to the user (ask_user) for a pick. A bad sheet ruins the whole video.

## 4. First test — the hook shot

Make only the hook shot through steps 5a-5c and show it with the hook line's voice (place both on the timeline, `watch_timeline`). The user approves look, voice and energy here; changes later are expensive.

## 5. Production — one shot per line, in order

### 5a. Voice-over first (it sets every timing)
- Pick a preset voice with `list_voices` (`seed_audio`), or follow the user. Make the hook line in 3-4 voices and let the user choose by ear. Then generate every line separately with the same voice and settings (`generate_audio_batch`). No stage directions in brackets. If the read is slow, raise `speech_rate` (about 20-30).
- `import_generation` each line as its own file (`vo-01` …). `inspect_media` it: the speech length is its duration minus the leading and trailing silences. Each shot's generation length is `max(3, ceil(speech + 1))` seconds, capped at 10.
- Only stock/preset voices or a voice the user owns. Never clone a real person's voice without consent; offer a similar stock voice instead.

### 5b. Keyframes (they lock the style)
For every line one start frame with `nano_banana_pro` (9:16, 2k) from the keyframe template, with the sheet(s) of who is in the shot; for later shots in the same location, also that location's first keyframe as THE PLACE. One clear story moment per line, showing literally what the narration says. Review all keyframes (slop-check → Keyframes) before animating; regenerate the bad ones (a still is far cheaper than a video).

### 5c. Animate each keyframe
`generate_video` with `gemini_omni_flash_1_2`, image-to-video, the keyframe as `start_image`, `aspect_ratio: "9:16"`, `resolution: "1080p"`, duration from 5a, using the animation template (sound effects only: no voice, no music). When an action keeps failing (an object vanishes, a laptop closes instead of turning), edit the keyframe into the end state with `nano_banana_pro` and pass it as `end_image`. Batch with `generate_video_batch`, wait with `jobs_wait`, `import_generation` every result.

### 5d. Slop check, every clip, every time
`inspect_media` every clip and look at every frame against `references/slop-check.md` → Clips (third arms, sculpted faces, costume drift, vanishing hats or props, zooms that lose the set, hidden cuts, misspelled text). For each bad clip: trim around slop at the very start or end (use only the clean range with `trimBefore` and `duration` on add_clip), otherwise regenerate 2-3 takes with an explicit lock on what failed (fix table in slop-check.md), with start + end frames if needed. Never place a clip you have not looked at.

### 5e. Music and SFX
- Clip sound effects come from the video model; keep those clips at volume about 0.5.
- Music: one instrumental bed (`elevenlabs_music_v2_5`, `force_instrumental: true`, about 60 s; prompt in references/prompts.md), imported and placed low under the voice (volume 0.10-0.16, ducked). If generation is not wanted, use the studio's own music tools instead.

## 6. Assemble on the timeline

1. `set_canvas` 1080x1920 (before placing anything).
2. Shots in order on the main video track: each shot lasts exactly as long as its narration line (+0.1 s; the last shot holds about 0.6 s after the final word). Use `trimBefore`/`duration` to pick the clean range; if a clip is shorter than its line, use `update_clip` speed to time-fit it rather than leaving a gap.
3. Voice lines on their own audio track, each starting with its shot. Clip SFX at about 0.5. Music bed underneath.
4. `add_captions` with style `stack` (1-2 big bold words, white with black outline) at y about 0.66. Fix misheard words with `edit_captions`. Numbers as digits.
5. No transitions between shots: hard cuts on each new line (do not run smooth_cuts). No outro, no "subscribe".
6. `watch_timeline` the whole edit and check it against slop-check → Final edit: cuts land on new lines, no slop frame at clip edges, captions readable and not over faces, voice clear over music. Fix and watch again (at most 3 rounds).

Report in 3-5 lines: what was made, which shots were regenerated or trimmed and why, credits used, and what the user should check by ear (voice, music level).

## 7. Revisions

Change only what was asked:
- **"This moment is slop"**: regenerate that shot only (reuse or remake its keyframe), slop-check, swap it on the timeline.
- **New voice**: regenerate every line in the new voice, re-measure, re-time the shots to the new lines; the clips can stay.
- **2D ↔ 3D**: new sheets in the other style → re-render each keyframe in the new style with the old keyframe as the composition reference (template 6) → re-animate.

## Rules

- One shot = one narration line, shown literally.
- Characters keep the same look in every shot: same sheet, same accessories.
- No music, voice or talking inside generated clips; narration and music are added in the edit.
- The camera always does something purposeful (push-in, orbit, tracking, tilt). Where props must stay put, lock the camera and say so.
- On-screen text only where the story needs it (a sign, a screen, a stamp); spell it exactly in the prompt and check it.
- Never copy another creator's characters, branding or exact videos; make original characters in this general style.
- No real people's faces without consent. Public historical figures as cartoon characters are fine.
