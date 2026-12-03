# Remotion / React recipe → Storyforge scene (HTML + GSAP)

Craft skills sometimes show Remotion code. Translate it like this. Frames become seconds: `seconds = frames / fps`.

| Remotion | Storyforge scene |
|---|---|
| `export default function Scene() { return <AbsoluteFill>…</AbsoluteFill> }` | `<template>` with `<div id="root" data-composition-id="Scene">…</div>` and one `<script>` |
| `useCurrentFrame()` + `interpolate(frame, [a, b], [x, y])` | `tl.fromTo(el, {prop: x}, {prop: y, duration: (b - a) / fps, ease: 'none'}, a / fps)` |
| `interpolate(..., {easing: Easing.bezier(0.16, 1, 0.3, 1)})` | `ease: 'cut'` (or `CustomEase.create('name', 'x1,y1,x2,y2')`) |
| `spring({frame: f - at, fps, config})` | `ease: 'back.out(1.6)'` for a bouncy arrival, `'power4.out'` for a stiff one; duration ~0.5-0.7 s |
| `<Sequence from={30} durationInFrames={60}>` | tweens placed at `30 / fps` on the same timeline; hide with `tl.set(el, {autoAlpha: 0}, end)` |
| `random('seed')` | `sf.rand('seed')` |
| a value from `noise` per frame | `tl.fromTo(state, {t: 0}, {t: n, duration, ease: 'none', onUpdate: () => gsap.set(el, {x: sf.noise('s', state.t) * 20})}, 0)` |
| `<Img src={staticFile('media/x.png')} />` | `<img src="public/media/x.png">` |
| `<OffthreadVideo src={staticFile(...)} />` | `<video src="public/media/x.mp4" muted playsinline>` |
| `useVideoConfig().width/height` | the data-width/data-height you were given; CSS `%` and `vw`-free sizes in px |
| `<KineticText text=… preset="mask" />` | `<h1 id="x" data-sf-text="title">…</h1>` + `sf.kinetic(tl, '#x', {preset: 'mask'})` |
| `<Reveal preset="rise" at={10}>` | `sf.reveal(tl, '#x', {preset: 'rise', at: 10 / fps})` |
| `<Counter to={99} />` | `sf.counter(tl, '#x', {to: 99})` |
| `<Scribble kind="circle">word</Scribble>` | `<span id="x">word</span>` + `sf.scribble(tl, '#x', {kind: 'circle'})` |
| `<Camera push drift><Layer depth={0.5}>` | wrapper `#cam` with children `data-depth="0.5"` + `sf.camera(tl, '#cam', {push, drift, dur})` |
| `<Background preset="grid" />` | `<div class="sf-bg-grid"></div>` |
| `<Text3D text face="gold" />` | `<div id="x" data-sf-text="title">GOLD</div>` + `sf.text3d(tl, '#x', {face: 'gold'})` |
| `<SlideStack items={[…]} />` | `<div id="stack" class="sf-fill">` with one `.sf-fill` child per item + `sf.slideStack(tl, '#stack')` |
| `@remotion/three` / three.js | a `<canvas>` drawn from timeline time: `tl.fromTo(st, {t: 0}, {t: dur, duration: dur, ease: 'none', onUpdate: () => draw(st.t)}, 0)`; three.js is not loaded, draw with canvas 2D or SVG |
| `@remotion/google-fonts/X` | any curated font by name (`font-family: 'X'`), already installed; or `var(--sf-display)` |
| `npx remotion render / still` | not yours: the app previews (`preview_scene`) and exports |
