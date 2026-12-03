# Motion objects: interface pieces with a premium finish

A reel that is only footage and type reads flat. Objects (a card, a button, a switch, a notification, a chat bubble,
a search field, a pointer) give the eye something to hold and make an abstract line concrete: "it shipped" becomes a
notification that lands; "click here" becomes a pointer pressing a button.

## The pieces (classes, all on top of `sf-o`)

| Class | What it is |
|---|---|
| `sf-o sf-o-card` | a card: `sf-o-label`, `sf-o-title`, `sf-o-text`, `sf-o-big` (a hero number), `sf-o-rule`, `sf-o-meter > i` |
| `sf-o sf-o-banner` | a notification: `sf-o-icon` + a column of title and line + a small label |
| `sf-o sf-o-btn` | a button pill; `.accent` (the one primary), `.ghost` (secondary) |
| `sf-o sf-o-bubble them` / `me` | chat bubbles inside a flex column |
| `sf-o sf-o-field` | a search or input field with an icon |
| `sf-o-tag` (`.up`, `.down`, `.accent`) | a small pill: a trend, a status |
| `sf-o-toggle` | a switch |
| `sf-o-icon` (`.accent`) | an icon tile; fill it with `data-sf-icon="name"` and `sf.icons()` |
| `sf-o-cursor` | the pointer (empty div) |

Add `dark` to any `sf-o` for the ink version. Set `font-size` on the object to scale all of it. `data-tilt="-3"`
rests an object at a small angle; two objects at opposite small angles look placed by hand.

## How they move

| Helper | Motion |
|---|---|
| `sf.place(tl, sel, {at, out, from, tilt, float, stagger})` | arrives with weight (travel + a tilt in space + settle), then floats gently; `from: 'pop'` for a springy arrival |
| `sf.press(tl, sel, {at})` | a press: dips, springs back, sends a ring out |
| `sf.toggle(tl, sel, {at, on})` | the switch flips |
| `sf.cursor(tl, sel, {at, from, to, click, out})` | the pointer travels on a curve and clicks; follow it with `sf.press` on what it lands on |
| `sf.counter`, `sf.progress`, `sf.typeOn` | the number counts, the meter fills, the field types |

Ready blocks: `ObjectCards` (notification + stat card), `ObjectButton` (field, pointer, button press), `ObjectChat` (bubbles).

## Infographics combined with the footage

An infographic is not a slide that replaces the speaker. It shares the frame with them: the graphic takes the top
55-60% on a dark plate that fades into the picture, the speaker stays visible below, and one lit caption on the seam
names the step ("Upload your footage"). Block: `ScreenInfo`.

- Detail is the point. A product screen has its brand mark, a headline, a sub line, a prompt field, a drop zone, a row
  of thumbnails, a title bar: `sf-screen`, `sf-screen-bar`, `-body`, `-brand`, `-h`, `-p`, `-prompt`, `-drop`, `-thumbs`.
  Use the product's real words and real screenshots (`background-image` on a thumb) when the project has them.
- It gets used: the prompt types (`sf.typeOn`), the pointer travels and picks (`sf.cursor`), the picked item lights up
  (tween `--sel` 0 to 1). A screen that only sits there is a screenshot.
- If the speaker's face would sit under the graphic, move the speaker first (keyframes: scale down and push low), then
  place the scene.

## Lit type, filmed type, glowing lines

- `sf.focus(tl, sel, {at, dur, out})`: the lens finds the word, from a soft blur of light to sharp. Type that arrives
  out of focus looks shot in camera, which is what makes it feel real. `.sf-lens` keeps a breath of softness on it.
- `sf.glow(tl, sel, {at, amount, color, pulse, out})` and `.sf-glowtype`: light blooming around the letters. Glow comes
  up after the word has landed. White on white-ish type, or the one accent; never two glow colours in a video.
- Captions take the same finish: `add_captions` / `edit_captions` with `glow` (0.5-0.8) and `focus`.
- `.sf-gridglow` (set `--line`, `--cell`): a canvas of softly glowing lines for a dark plate. Behind the speaker use
  `matte_background` style `grid`. Lines are thin, the bloom is soft, the centre is brightest, the edges fall to black.

## What makes it premium, not AI slop

- One surface colour (light or ink), a hairline edge, a real layered shadow. No glass, no gradient fills, no glow on the object itself (light belongs to type and to the grid plate behind).
- One accent, on one thing: the primary button, the one tag, the icon tile. Everything else is ink and grey.
- Real content: the actual number, the actual product words, a real label. Never "Lorem", "Feature 1", "99.9%".
- Few parts: a card carries one idea (a label, a number, one line). If it needs a paragraph it is a slide, not an object.
- The object is used, not just shown: something counts, flips, types or gets pressed within its time on screen.
- Size: an object is 50-80% of the frame width and sits in the free part of the frame, never over the face.

## Balance across a video

- Alternate the three voices: footage alone, footage + type, footage + an object. Never the same voice three times running.
- About one object moment per 6-8 seconds; two objects on screen at most, three only for a chat.
- Playful and calm take turns: a pop-up or a pressed button is followed by a quiet shot, so the next playful beat lands.
- Each object kind once per video (rule S-35): one notification, one button press, one chat, not three notifications.
