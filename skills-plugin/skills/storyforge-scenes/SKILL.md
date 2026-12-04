---
name: storyforge-scenes
description: Use when writing or fixing a Storyforge motion-graphic scene (scenes/<Name>.html, a HyperFrames sub-composition animated with GSAP and the Storyforge kit). Covers the file shape, the render contract, the kit (window.sf), ready-made blocks, text the user can edit, and the mistakes that make scenes render blank, flicker or drift.
---

# Storyforge scenes (HyperFrames + GSAP)

A scene is one HTML file the app mounts on the timeline as a HyperFrames sub-composition. The renderer seeks a
paused GSAP timeline frame by frame, so every frame is a pure function of timeline time: preview and export match.

## File shape

```html
<template>
  <style>
    #root { position: absolute; inset: 0; }
    #hook-title { font-size: 168px; text-transform: uppercase; }
    #hook-sub { font-size: 52px; margin-top: 24px; }
  </style>
  <div id="root" data-composition-id="Hook" data-width="1080" data-height="1920">
    <div id="hook-cam" class="sf-fill">
      <div class="sf-place sf-place-top" data-depth="0.6">
        <h1 id="hook-title" class="sf-display" data-sf-text="title">Still not using AI?</h1>
        <p id="hook-sub" class="sf-sans sf-muted" data-sf-text="sub">Here is <span id="hook-why" class="sf-accent">why</span> it hurts</p>
      </div>
    </div>
  </div>
  <script>
    (function () {
      const tl = sf.timeline();
      sf.camera(tl, '#hook-cam', {push: 0.05, drift: [0, -30], dur: 3.7});
      sf.kinetic(tl, '#hook-title', {at: 0.15, by: 'word', preset: 'mask', accent: ['AI?']});
      sf.reveal(tl, '#hook-sub', {at: 0.9, preset: 'rise'});
      sf.scribble(tl, '#hook-why', {kind: 'underline', at: 1.5});
      sf.exit(tl, '#hook-cam', {at: 3.3});
      sf.done('Hook', tl);
    })();
  </script>
</template>
```

- File name, `data-composition-id` and the `sf.done` key are all the scene's name (`Hook`). A mismatch renders static frames.
- Everything lives inside `<template>`. Styles and scripts outside it are dropped.
- `#root` is `position: absolute; inset: 0`. Never hard-code the canvas in pixels on the root; size children from the given width and height.
- Prefix every other id with the scene name in lowercase (`#hook-title`): ids are unique across the whole video.
- Wrap the script in `(function () { … })();` so its variables stay private.

## The render contract

1. ONE paused timeline: `const tl = sf.timeline()`, tweens on it, `sf.done('<Name>', tl)` LAST.
2. Times are seconds from the scene's start. The scene lasts exactly the seconds you are given: enter, hold and exit inside it.
3. `fromTo`, never `from` (the kit helpers are all fromTo). `from` records its start state once and drifts on seek-back.
4. No `Math.random` (use `sf.rand(seed)`), `Date`, `setTimeout`, `setInterval`, `requestAnimationFrame`, `repeat: -1`, `tl.play()`, CSS `@keyframes`, `animation` or `transition`.
5. Nothing from the network: no `<script src>`, `<link>`, CDN, web fonts or remote images. GSAP, every plugin and the kit are already loaded.
6. Media the brief names: `<img src="public/media/<file>">`, `<video src="public/media/<file>" muted playsinline>` (no sound in scenes). The footage on the timeline comes in through footage layers instead (below).
7. Animate transforms and opacity, not `left`/`top`/`width`/`height`. Don't put a CSS `transform` on an element GSAP also transforms; put it on a wrapper.
8. A `<span>` you transform needs `display: inline-block`.
9. Measure layout (offsetWidth) once while building the timeline, never in `onUpdate`.

The app checks every scene after you write it (HyperFrames lint plus these rules) and sends back what to fix.

## Text the user edits

Every word the viewer reads is in the HTML, one phrase per element, marked `data-sf-text="<key>"`. The user changes
words from the timeline without rebuilding the scene, so never write visible words in the script. Split letters or
words with `sf.kinetic` (by `word`, `char` or `line`), never by spelling them out.

## Variables the user can change without an agent

Declare the scene's key colours, swappable words and switches on the root, then use them:

```html
<div id="root" data-composition-id="Hook" data-width="1080" data-height="1920"
  data-composition-variables='[{"id":"accent","type":"color","label":"Accent","default":"#E91F27"},{"id":"tag","type":"string","label":"Tag","default":"NEW"}]'>
  <span id="hook-tag" data-var-text="tag" style="background: var(--accent)">NEW</span>
```

Types: `string`, `number` (`min`, `max`, `step`), `color`, `boolean`, `enum` (`options: [{value, label}]`). The inspector shows
each as a control, and each clip of the scene can set its own values. Keep 2-5, named for what they change.

## The kit (window.sf, kit.css)

Theme: `var(--sf-accent) --sf-accent2 --sf-bg --sf-surface --sf-text --sf-muted`, fonts `var(--sf-display) --sf-sans --sf-mono`.
Classes: `.sf-display .sf-sans .sf-mono .sf-accent .sf-muted .sf-upper`, layout `.sf-fill .sf-safe .sf-place .sf-place-top|upper|center|lower|bottom (.sf-left .sf-right)`.

| Helper | What it does |
|---|---|
| `sf.reveal(tl, sel, {at, out, dur, preset, stagger, bouncy})` | in (and out); presets `rise blur mask scale pop left right down fade` |
| `sf.exit(tl, sel, {at, dur, to})` | fade, blur and drop away |
| `sf.kinetic(tl, sel, {at, out, by, preset, stagger, accent})` | headline split by word/char/line (SplitText) and revealed |
| `sf.highlight(tl, sel, {at, color})` | marker swipe behind a word |
| `sf.counter(tl, sel, {from, to, at, dur, prefix, suffix, decimals})` | rolling number |
| `sf.typeOn(tl, sel, {at, cps})` | typewriter |
| `sf.draw(tl, 'svg path', {at, dur})` | strokes draw in (DrawSVG) |
| `sf.scribble(tl, sel, {kind, at, color, width})` | hand-drawn circle, underline, double, scribble, strike, check, cross, box |
| `sf.punch(tl, sel, {at, every, stack})` | children hard-cut in one per beat |
| `sf.camera(tl, '#cam', {push, drift, shake, dur})` | slow camera; children with `data-depth` get parallax |
| `sf.bars(tl, '#chart', {at, stagger, horizontal})` | bars (children with `data-value`) grow in |
| `sf.progress(tl, '.sf-bar-fill', {value, at})` | fill bar |
| `sf.checklist(tl, '#list', {at, step})` | rows in one by one |
| `sf.slideStack(tl, '#stack', {at, every, direction})` | frames slide through one after another |
| `sf.text3d(tl, sel, {at, out, face, depth, glint})` | extruded chrome/gold/candy/ice/accent type |
| `sf.pop(tl, sel, {at, out, by, stagger, tilt, wobble, accent})` | playful pop-up type: letters jump in with a tilt, squash as they land, and bob with `wobble`; add class `sf-poptype` for an outlined sticker look |
| `sf.place(tl, sel, {at, out, from, tilt, float, stagger})`, `sf.press`, `sf.toggle`, `sf.cursor` | motion objects (`sf-o-*`: cards, buttons, switches, banners, chat bubbles, a pointer): see `references/motion-objects.md` |
| `sf.fit(sel, {width})` | shrink big type until it fits that share of the frame width; call it before animating |
| `sf.extrude(tl, sel, {at, dur, from, to, drift, hold, tilt, depth, color, side, out})` | solid 3D type with real depth: swings in, then keeps turning slowly; put it before a subject layer to stand it in the room behind the speaker |
| `sf.focus(tl, sel, {at, dur, from, out})` | rack focus: the type starts as a soft blur of light and the lens finds it; softens away on `out`. Looks filmed |
| `sf.flow(tl, sel, {at, path: [[x,y],[x,y],[x,y]], step, life, blur, tilt})` | words stream along a curve with depth: each arrives far (small, soft), passes through sharp, leaves soft. Curve the path around the speaker |
| `sf.glow(tl, sel, {at, amount, color, pulse, out})` | light comes up around the letters (class `sf-glowtype`), like a sign switching on; one glow colour per video |
| `sf.orbit(tl, sel, {at, dur, turns, radius, tilt, roll, side, copy, out})` | type on a 3D ring that turns; `side: 'back'` and `'front'` on two elements wrap it around a subject layer |
| `sf.icons()` / `sf.icon(name, {size, color})` | fill `<span data-sf-icon="rocket">`, or markup |
| `sf.rand(seed)`, `sf.noise(seed, t)` | seeded random 0..1, smooth noise -1..1 |

Eases: `cut` (default arrival), `carry` (in-out), `launch` (exits), `nudge` (small overshoot), `slide`, or any GSAP ease.
Plugins ready to use directly on `tl`: SplitText, DrawSVG, MorphSVG, MotionPath, CustomEase, CustomWiggle, TextPlugin, ScrambleText, Flip.

Surfaces: `.sf-bg-solid|grid|spotlight|mesh|aurora`, `.sf-grain`, `.sf-vignette`, `.sf-texture-paper|halftone|film-burn|vhs|photocopy`, `.sf-glass`, `.sf-card`, `.sf-sticker`, `.sf-chip`, `.sf-stamp`, `.sf-bar-track > .sf-bar-fill`.

## Footage layers: the video inside your scene

An overlay only sits on top of the footage. A footage layer puts the picture itself in your scene, as an element you
mask, blur, scale, stack and animate like any other. Write an EMPTY div with an id; the app fills it with the right
video, in sync with the timeline, wherever the scene clip sits (it follows when the scene or the footage moves).

| Layer | What the app puts in it |
|---|---|
| `<div id="x-room" data-sf-footage="under"></div>` | the footage playing under the scene |
| `<div id="x-me" data-sf-footage="subject"></div>` | the same footage with the background cut away (the person or product only) |
| `<div id="x-a" data-sf-footage="out"></div>` | for a scene placed across a cut: the shot before the cut, running on past it |
| `<div id="x-b" data-sf-footage="in"></div>` | the shot after that cut, already running before it |

- Each layer fills the frame (`position: absolute; inset: 0`) and already has the project's colour grade. Style and
  animate the div by its id (filter, clip-path, transform, opacity, mix-blend-mode); never write a `<video>` for
  timeline footage yourself and never put children in the div.
- A scene that uses a layer covers the footage under it, so give `#root` a background and include `under` whenever
  the room should still be seen. HTML order is depth: room, things behind the person, `subject`, things in front.
- `subject` is cut out by AI (about 0.3 s per frame, made once): keep such scenes to a few seconds, 20 s at most.
- The clip's own camera move (push-in, drift) does not reach the layer. Add your own with `sf.camera` or a tween.
- A layer shows nothing where the timeline has no footage under the scene; `out`/`in` need a cut inside the scene.

What this is for: text and shapes between the room and the speaker; words orbiting the head (`sf.orbit`); the room
blurred, darkened or recoloured while the speaker stays sharp; the speaker popping out of a frame or card, or
duplicated as a stroke/echo; the picture inside letters or a shape; split and tiled frames; and transitions that
carry the real picture (iris, tear, shape wipe, zoom through, card flip) built from `out` and `in`.

## Ready-made blocks

`blocks/` holds a working scene per block: copy the markup and script into your scene and rename the ids.
LowerThird, TitleCard, Stamp, Callout, SplitCompare, BarChart, Stat, Checklist, Text3D, SplitScreen, PopWords (letters pop up and bob like stickers).
Fonts in scenes come from the theme: `var(--sf-display)`, `var(--sf-sans)`, `var(--sf-mono)` and `var(--sf-serif)` (the italic serif for the accent word: set `font-style: italic`).
Lit and filmed type: WordFlow (an italic serif word holds, then the sentence flows along a curve past the speaker with depth blur), GlowType (a small line, then the big word is found by the lens and its light comes up). Infographic with the footage: ScreenInfo (the product's detailed screen over the top of the frame, the speaker below, a lit step caption on the seam).
Motion objects (read `references/motion-objects.md` before designing any card, button or interface piece): ObjectCards (a notification and a stat card), ObjectButton (a field types, the pointer presses a button), ObjectChat (chat bubbles).
With footage layers: SubjectRing (words orbit the speaker), Word3D (a solid 3D word turning behind the speaker), FootageInType (the picture inside huge letters), ShapeTransition (a transition you design across a cut).

## Motion craft

Load the motion doctrine (`hyperframes-motion-doctrine`) for how scenes hand over to each other, and
`hyperframes-cut-the-curve` for the seam transitions. Those skills are written for HyperFrames projects: their GSAP
code runs here unchanged on your scene timeline. Where they mention files, commands or tools, see "In Storyforge"
in each skill.

## Translating a Remotion recipe

Some craft skills show React/Remotion code. `references/remotion-mapping.md` maps each piece to HTML + GSAP.

## Checklist before finishing

1. `scenes/<Name>.html`, one `<template>`, root id `root`, composition id and `sf.done` key = `<Name>`.
2. The first and last frames both look intentional.
3. Nothing depends on wall-clock time or randomness.
4. Text never overflows the frame; every visible phrase has `data-sf-text`.
5. You called `preview_scene` and looked at the frames.
