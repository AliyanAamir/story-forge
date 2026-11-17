---
name: remotion-scenes
description: Use when writing or fixing a Remotion scene (.tsx) for Storyforge. Covers deterministic animation, timing helpers, layout, text fitting and the mistakes that make scenes render blank or flicker.
---

# Remotion scenes that render right the first time

## Determinism (the #1 cause of broken exports)
- Every visual value must be a pure function of `useCurrentFrame()`. No `Date.now()`, `Math.random()`, `setTimeout`, `requestAnimationFrame`, CSS `transition`/`animation`/`@keyframes`.
- Random but stable: `random('seed-' + i)` from `remotion` gives the same value every render.
- No network: no remote images, fonts or fetch. Draw with HTML/CSS/SVG.

## Timing toolkit
```tsx
const frame = useCurrentFrame();
const {fps, durationInFrames, width, height} = useVideoConfig();
const t = (s: number) => Math.round(s * fps);                    // seconds -> frames
const inOut = interpolate(frame, [0, t(0.5), durationInFrames - t(0.5), durationInFrames], [0, 1, 1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
const pop = spring({frame: frame - t(0.3), fps, config: {damping: 14, stiffness: 160, mass: 0.6}});
```
- Always clamp `interpolate` unless you want overshoot.
- Stagger lists: `spring({frame: frame - i * 4, fps})`.
- Use `<Sequence from={t(1)} durationInFrames={t(2)}>` to schedule beats; children see a local frame starting at 0.
- Easing: `Easing.bezier(0.16, 1, 0.3, 1)` (expo-out) for entrances, `Easing.bezier(0.7, 0, 0.84, 0)` for exits.

## Layout
- Root is `<AbsoluteFill>` filling `width`x`height`. Never assume 1920x1080: size type and spacing from `width`/`height` (e.g. `fontSize: height * 0.07`).
- Keep important content inside the title-safe area: 5% inset on 16:9, and the social safe zones in the `social-formats` skill for 9:16.
- Fit long text: cap width (`maxWidth: width * 0.8`), allow wrapping, prefer 1-2 lines; shrink font for strings over ~24 chars.
- Transparent scenes (overlays, lower thirds): do not paint a full background.

## Look
- Fonts: system stacks (`-apple-system, 'SF Pro Display', Inter, system-ui, sans-serif`) or Google Fonts through `@remotion/google-fonts/<FontName>` (PascalCase, e.g. `CormorantGaramond`): `import {loadFont} from '@remotion/google-fonts/CormorantGaramond'; const {fontFamily} = loadFont('normal', {weights: ['500']});` at module level, then `style={{fontFamily}}`. Always keep a system fallback after it. No other font packages. Weight and tracking carry the style: big headlines 700-800 with `letterSpacing: '-0.03em'`.
- Depth without blur-heavy filters: layered shapes, subtle gradients, soft `boxShadow`. Large `filter: blur()` is slow to render; keep under ~20px.
- Motion blur feel: combine a quick translate with a short opacity ramp.

## Checklist before finishing
1. Default export is the component; file is `scenes/<PascalName>.tsx`.
2. Frame 0 and the last frame both look intentional (no half-built first frame unless it is an entrance).
3. Nothing depends on wall-clock time or randomness.
4. Text never overflows the frame at the given size.
