---
name: motion-design
description: Use when designing how things move: easing, timing, hierarchy, transitions and pacing for titles, UI demos, logos and kinetic type.
---

# Motion design principles

## Timing (at 30 fps)
| Element | Duration |
|---|---|
| Small UI change, icon pop | 6-10 frames |
| Text line entrance | 10-16 frames |
| Card / panel move | 14-22 frames |
| Full-screen transition | 12-20 frames |
| Hold for reading | ~1 s per 3-4 words, minimum 1 s |

## Easing
- Entrances decelerate (ease-out / expo-out). Exits accelerate (ease-in). Moves between two states use ease-in-out.
- Springs for playful UI (damping 12-16); critically damped (damping 20+) for premium/minimal.
- Never linear for position or scale, except continuous motion (scrolling tickers, rotating loaders).

## Hierarchy and choreography
- One focal motion at a time; everything else is still or subtle.
- Stagger related items by 3-6 frames; order follows reading order.
- Lead with the subject, then supporting text, then details.
- Overlap animations by ~30%: the next starts before the previous fully settles.

## Kinetic type
- Animate by word for emphasis lines, by line for body copy, by character only for very short words.
- Mask reveals (text sliding up inside an overflow-hidden box) read as premium; fades alone read as cheap.
- Emphasise one word per line with colour, weight or an underline sweep.

## Transitions
- Match the edit: cut on action for energy, dissolve for time passing, push/slide for sequences of related items, zoom for "going deeper".
- Keep transitions 10-20 frames. If every cut has a transition, none of them mean anything.

## Style consistency
- Pick one easing family, one corner radius, 2-3 colours plus neutrals, and reuse them in every scene.
