# Plan: video subject mask and "text behind the subject"

Goal: cut the main character out of a video clip, frame by frame, so the timeline can stack
**original footage → text/graphics → the character (with alpha)**. The text then sits behind the person.

## What already exists (reuse it)
- `core/rembg.mjs`: rembg in its own Python venv (`~/Library/Application Support/Storyforge/tools/rembg`),
  run under `sandbox-exec`. The `birefnet-portrait` model is already downloaded on this Mac.
  `cutoutSubjects(pairs, {subject})` takes `[input, output]` image pairs and writes RGBA PNGs.
- `core/project.mjs`: `ff()` uses the bundled full ffmpeg (ffmpeg-static), which has libvpx-vp9 for alpha WebM.
- `template/src/Timeline.tsx`: tracks paint top layer first, and `OffthreadVideo` plays the clip.

## Steps

### 1. Mask a video clip: `core/matte.mjs`
`matteClip(dir, clip, {subject = 'person', fps})`:
1. **Extract frames:** use only the clip's used range (`trimBefore` … `trimBefore + duration*speed`), at the
   project fps, as PNG: `ffmpeg -ss <from> -t <len> -i src -vf fps=<fps>,scale=-2:<≤1080> frames/%05d.png`.
2. **Segment:** run `cutoutSubjects` over all frames, in batches of ~60 so progress can be reported (the runner
   already prints one JSON line per frame). Speed: rembg uses BiRefNet for both `person` and `object`
   (`birefnet-portrait` / `birefnet-general`), around 0.5–1.5 s per frame on CPU, which is slow (300 frames ≈
   3–6 min), so offer `fast` (`isnet-general-use`) and run it in the queue's `cutout` lane.
   - Better quality and speed later: a video model such as RVM (Robust Video Matting, ONNX, temporally
     stable, ~20–40 fps on CPU at 512p), installed in the same venv. It is the right long-term choice because
     per-frame models flicker at the edges.
3. **Smooth edges and flicker** (cheap fix while staying per-frame): pull out alpha only, then
   `tmix=frames=3` on the alpha channel plus a 1 px `gblur` before merging it back.
4. **Encode the foreground with alpha:**
   `ffmpeg -framerate <fps> -i out/%05d.png -c:v libvpx-vp9 -pix_fmt yuva420p -b:v 0 -crf 30 -auto-alt-ref 0 media/<name>-subject.webm`
   - Optionally also write a grayscale **mask** MP4 (`-vf alphaextract`) for other effects (blur the
     background, colour the background, outline glow).
5. **Cache:** key on `src + trim + duration + model` in `.cache/matte/`, delete the frame folders afterwards
   (same clean-up rule as Scout), and import the WebM into the bin with `hasAlpha: true`.

### 2. Play it with alpha
- In `ClipView` (`template/src/Timeline.tsx`), pass `transparent` to `<OffthreadVideo>` when
  `c.src` ends in `.webm` or `c.alpha` is true (Remotion needs `transparent` for alpha WebM in render).
  The preview `<video>` in Chromium plays VP9 alpha as is.
- Add `alpha` to `EDITABLE` in `core/timeline.mjs` and to the `Clip` type in `ui/api.ts`.

### 3. Text behind the subject: one action
`behindSubject(project, clipId, {text, style})` in `core/timeline.mjs`:
1. Keep the original clip on its track (the background).
2. Make sure there are two video tracks above it: insert a **"Behind"** track right above the original
   and a **"Subject"** track above that (tracks list top-first, so the order is Subject, Behind, original).
3. Put the text (or a scene/graphic) on "Behind".
4. Put the subject WebM on "Subject" with the same `start`, `duration`, `x/y/scale/fit/motion` as the
   original and `trimBefore = 0` (the matte is cut to the used range already), `volume 0`.
5. Keep them in sync: when the original clip is moved or trimmed, move or trim the matte with it
   (link by `matteOf: <clipId>`), or re-run the matte if the trim grows past the matted range.

### 4. Agent tool and UI
- **Studio tool** `text_behind_subject` (in `finishTools`): `{clipId, text, at?, duration?, font?, size?, color?, subject?}`
  → runs the matte (with progress messages), then `behindSubject`. Also `mask_subject` on its own for agents
  that want only the cut-out (for example, a new background or a subject over a graphic).
- **Editor prompt:** a line saying big hook words read best behind the speaker's head in the top band, in a
  heavy condensed font, partly covered by the head, for a short hold (1–2 s).
- **UI:**
  - Clip right-click: "Cut out subject (video)…" and "Text behind subject…" (asks for the text).
  - The Inspector shows "Subject mask: ready / making… %".
  - The progress card uses the existing queue (`cutout` lane).
- **IPC:** `clip:matte`, `clip:behind-text` in `electron/main.mjs`, and add both to `preload.cjs` CALLS.

### 5. Tests
- `matte.test.mjs`: a synthetic clip (a white disc moving on blue, made with ffmpeg lavfi). With a fake
  segmenter that thresholds colour, check the WebM has alpha (`ffprobe` shows `yuva420p` /
  `alpha_mode=1`), the frame count matches, and the cache hits on the second run.
- `timeline` test for `behindSubject`: track order Subject > Behind > original, same timing, and a move of
  the original moves the matte.
- Render one frame with Remotion and check that a pixel in the subject area is the person and a pixel in
  the text area shows the text.

## Costs and limits
- No model API cost: everything runs locally (rembg/RVM on CPU).
- Long clips are slow with per-frame BiRefNet, so limit the matte to the used range and recommend clips under 30 s.
- Edge flicker with per-frame models: steps 1.3 or RVM fix it.
