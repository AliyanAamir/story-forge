---
name: anti-slop
description: The studio's single anti-AI-slop rulebook for video, motion graphics and on-screen copy. Numbered rules (S-xx) with dose caps, used by the Slop Killer, the Reviewer and the free lint. Use when checking or fixing work that looks generic, templated or AI-made.
---

# Anti-slop rulebook (Storyforge)

Slop is technique without purpose: anything a viewer reads as "an AI made this" or "a template made this". Nothing below is banned outright except the hard gate. Each rule fails only when the technique is a default with no reason this video can name. One tell alone can be fine; several stacked together are slop.

**Swap test.** Swap the brand, the person and the words. If the frame would still look the same, it is generic: fix it.

**Process.** The lint (code) finds candidates, never verdicts. Look at the rendered frames, judge each candidate against its rule, and fix the real ones with the smallest change. For anything you keep, give the reason. Model judgement of "is this AI?" is unreliable, so judge the rule (is the dose over the cap? does it serve hierarchy?), not the vibe.

## Hard gate (always fix)
- **S-01 Invented facts.** No numbers, stats, claims, logos, testimonials or names that are not in the brief, the script or the footage.
- **S-02 Broken frame.** Text off the frame or clipped, a graphic over the speaker's face or the caption band (about 65-78% of the height on vertical video), overlapping elements, unreadable contrast, flash frames, black bars, non-deterministic motion (Math.random, CSS animations or transitions).

## Look (purpose required, dose caps)
- **S-10 AI palette.** Purple-to-blue, blue-to-cyan or purple-to-pink gradients, neon on black, radial orbs, rainbow washes. Allowed only as the brand's own colours.
- **S-11 Glass.** Backdrop blur or frosted cards: at most one element per video, never the look of the whole piece.
- **S-12 Decorative backgrounds.** Mesh, aurora or blob gradients, grid or dot-paper backgrounds with no reason in the subject.
- **S-13 Glow and particles.** Glow, light sweeps, particles or lens flares: at most one focal accent at a time. Light on type is the exception when it is done as a lens would: a soft bloom in one colour (white or the accent) on the hero word, the step caption or the captions, never on body text and never in two colours. Glowing grid lines are a backdrop, thin and soft, behind the person.
- **S-14 Floating.** A soft shadow on everything. Shadows mark elevation or contact with a surface, nothing else.
- **S-15 Card kit.** Identical rounded cards with one radius and the same grey shadow, centred card after centred card, icon-in-a-rounded-square grids.
- **S-16 Template chrome.** Tracked ALL-CAPS eyebrow labels above every heading; meta strings joined with middle dots ("A · B · C"); "→" on every label; 01 / 02 / 03 numbering on content that is not a sequence; a mono font for every small label; near-black (#0B0B0B, #111) standing in for black.
- **S-17 Default looks.** Cream background with a serif and a terracotta accent, near-black with one acid-green or vermilion accent, the generic SaaS look. Allowed when the brief asks for it.
- **S-18 Trend stacking.** Several of S-10 to S-17 in one frame.

## Type
- **S-20 Default fonts.** Inter, Geist, Space Grotesk or a system font on headlines, chosen with no reason. The font must fit this video's mood.
- **S-21 Tiny text.** Readable text under about 36px on a 1080-wide frame (small corner labels can go to about 28px).
- **S-22 Template emphasis.** One accented word in every headline, the same word-by-word slide-up on every title.
- **S-23 Walls of words.** More than about 12 words on screen at once (captions excepted), or text that leaves before it can be read twice.

## Motion and edit
- **S-30 Template animation.** Every element fades up, scales or bounces in the same way.
- **S-31 Dead timing.** Linear easing, uniform durations, everything entering at once, idle wobble with no cause, things vanishing with no exit, no hold before a hit.
- **S-32 Transition spam.** A transition on most cuts, the same transition everywhere, glitch, flash, whip or zoom used as filler. Most cuts are clean; a transition marks a change.
- **S-33 Sound effect spam.** A whoosh on every cut. About 3-6 effects per 30 s, each on a real moment.
- **S-34 Effect budget, per 30 s.** Impact frames on 2-5 hits; aura 1-3 times, on the hero only; 3D or sparkle type 2-3 times at most (the hook and the payoff); zoom punches only on key words. Grain at most 0.5, vignette at most 0.6.
- **S-35 Repeats.** A showy effect is a one-off: each transition type, each impact style, the light streak, the glow ring, aura, blank frames and each designed scene appears once per video (a clean punch hit up to three times). The second big moment gets a different treatment, not the first one again. Inside scenes the same holds for how type arrives: do not pop, blur-in or type-on every line.
- **S-36 Looks stay behind the person.** A look that recolours the picture (impact frames, a tint, a wash, a glow, a background blow-up) goes on the room, never on the speaker: their cut-out stays on top in its real colours.

## Copy (every on-screen word; captions keep the speaker's words)
- **S-40 Buzzwords.** Unlock, unleash, elevate, empower, supercharge, seamless, effortless, revolutionise, game-changer, next-level, cutting-edge, state-of-the-art, AI-powered, leverage, synergy, delve, embark, realm, tapestry, landscape, "the future of", "transform your", "like never before", "say goodbye to", "the ultimate", powerful, intelligent.
- **S-41 AI punctuation.** Em-dash chains, Title Case Every Word, stacked exclamation marks, ellipses for drama, emoji as decoration.
- **S-42 Generic CTA.** "Learn more", "Get started", "Discover", "Explore", "Try now" with no specific. Say what happens: "Comment AUDIT", "Link in bio for the checklist".
- **S-43 Empty claims.** Hype with no specific, three-adjective lists, rhetorical questions with no answer. Rewrite short and concrete in the same voice, keeping names, numbers and the user's words.

## After removing slop, add life (or the result goes sterile)
- One focal point per frame; everything else defers to it.
- One accent colour or gesture, used at the key moment only.
- One identity motif from the subject's own world (a material, a shape, a typographic voice), repeated.
- Motion with cause: a cut, a beat or a word makes things move.

Sources: adapted for video from antislop by miqdadbadjuber (MIT), Anthropic's frontend-design skill (its list of generated-design defaults), and AgriciDaniel/anti-slop (code checks first, judge the rule rather than the vibe).
