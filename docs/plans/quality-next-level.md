# Quality: next level (Taste Base + Sound Pass + Critic loop)

Goal: output that looks and sounds like the SSS+ reels the user collects. **Story comes first: every visual, cut and sound decision is derived from the story plan**, and the story is studied, planned and scored like everything else. Three systems, built in this order:

1. **Taste Base**: a knowledge base learned from hundreds of reference reels, that the Director reads before planning.
2. **Sound Pass**: a post-render audio pipeline (music + SFX + mix + master) with a hard quality gate.
3. **Critic loop**: render, score against the Taste Base rubric, fix, re-render, until it clears the bar.

## 0. What exists today (so nothing is rebuilt)

| Piece | File | State |
|---|---|---|
| Scout: study one reference link, breakdown, save as style | `core/inspire.mjs`, `core/breakdown.mjs` | works, one video at a time, prose output |
| Library index for agents | `core/librarian.mjs`, `core/library.mjs` | flat keyword search over styles/presets/skills |
| Openverse music search + license + credit | `core/music.mjs` | works, used by Soundtrack Finder |
| SFX: CC0 pack + Openverse search + trim/level/hit-point | `core/sfxlib.mjs`, `assets/sfx` | works, no quality gate |
| Synth SFX + synth music beds | `core/sound.mjs` | **the source of the cheap swooshes; retire from final mixes** |
| Epidemic Sound (licensed music + 250k SFX) via MCP | `core/epidemic.mjs` | connected by API key |
| Ducking, cut-SFX mapping | `core/mix.mjs` (`autoDuck`, `CUT_SFX`) | runs during edit, not after render |
| Graph decision | `docs/plans/context-graph-evaluation.md` | said "graph-lite"; still right for *agent context*. The Taste Base below is a different job and does get a real index. |

**Earshot** (https://github.com/Leonxlnx/earshot, MIT, Python, CPU-only) is the sound engine of the Sound Pass. What it gives us:
- `make` / `make_set film`: 922 designs (309 learned from public-domain recordings), new take per call, built-in check (clicks, cut tails, clipping, DC), reports peak time + LUFS.
- `sfx` / `kit` bank: 252 film/motion effects stored as code (`whoosh_fast/crisp`, `riser/tension`, `cut_hit`, `ui_pop`…), with whoosh peak time and pitch knobs; kit presets `calm | crisp | minimal | launch` cut to measurements of professional motion films.
- `build`: makes missing sounds from recorded parts via a JSON recipe, checked by its listening model.
- Listening (`[listen]` extra, CLAP + AudioSet AST, ~1.1 GB, local): `describe`, `match`, `rank`, `realness` (recorded vs synthesized), `timeline FILE --video V` (events, sections, loudness, beat grid, **sound-to-cut sync**), `critique --video` (scorecard + timestamped fixes), `profile REFS -o p.json` (**a reference profile from films you admire**).
- MCP server with 20 tools (models stay loaded) + Claude Code plugin + skills (`earshot`, `real-sound`).
Install (done on this Mac): `uv tool install "earshot[listen,mcp] @ git+https://github.com/Leonxlnx/earshot"`, then `earshot doctor --fetch`.
Skills: `npx skills add Leonxlnx/earshot` gives two agent skills, `earshot` (when and how to make a sound, which tool for which job) and `real-sound` (a process for realistic soundtracks from real licensed recordings). Import both into the studio skill set (`core/skills.mjs`, as added skills) and route them to the Sound Pass agents (sound designer, music agent, Critic), so they follow Earshot's own workflow instead of us restating it in prompts. `real-sound` pairs with Epidemic: Earshot finds and places, Epidemic supplies the licensed recordings.

## 1. Taste Base (the Director's training set)

### 1.1 Ingest

Sources, in priority order:
1. **The user's collection**: Instagram "Download your information" export (saved posts/collections give reel URLs), or a pasted list / text file of URLs. Folder drop of already-downloaded mp4s too.
2. **Discovery**: an `Agent: Curator` that searches the web for reels by niche/technique ("kinetic typography reel", "fitness edit 3d text", creator handles the user names), proposes URLs, the user approves in a batch list, then they go through the same ingest.

Download: `yt-dlp` (already a dependency path for Scout) with the user's browser cookies (`--cookies-from-browser`), rate-limited queue (`core/queue.mjs`), mp4 kept in `~/Storyforge/library/taste/raw/<id>.mp4` only until analysed (keep 1 low-res proxy + keyframes).

### 1.2 Analyse each reel (deterministic first, model second)

New `core/taste/analyze.mjs`, extends `breakdown.mjs`. Per reel, a JSON **recipe card**:

| Signal | Tool | Output |
|---|---|---|
| Shots / cuts | TransNetV2 (better than ffmpeg scene diff) | cut times, avg shot length, pacing curve |
| Beat grid, downbeats, drops | `beat_this` or madmom / Essentia | BPM, cut-on-beat %, drop times |
| Loudness, dynamics | ffmpeg `ebur128` | LUFS, LRA, true peak |
| Soundtrack | **Earshot `timeline --video`** | SFX events with time/level/tag, sections, beat grid, sound-to-cut sync %; feeds the niche **Earshot profile** (`earshot profile <reels> -o niche.json`) |
| Music vs voice vs SFX | Demucs htdemucs stems | SFX density per second, voice share, what SFX sit on cuts |
| Text on screen | PaddleOCR / Apple Vision on keyframes | words/sec, positions, size, font class, animation in/out |
| Colour | k-means on frames + LUT estimate | palette, contrast, saturation, grade family |
| Motion | optical flow magnitude (RAFT-small or ffmpeg mestimate) | camera energy, speed ramps, zoom punches |
| Hook | first 1.5 s analysis | hook type (text, motion, sound, face), time to first cut |
| Script | `transcribe.mjs` words + OCR text, merged in time order | the full spoken + on-screen script with timings |
| **Story** | Claude over script + keyframes + pacing curve (see §1.2a) | story card: archetype, beats, hook, open loops, payoff, emotional curve |
| Structure | VLM (Claude) over keyframes + all of the above | segments: hook / build / payoff / CTA, techniques named from a fixed vocabulary |
| Embeddings | SigLIP-2 (frames), CLAP (audio), text embedding of the card | for similarity search |

Fixed **technique vocabulary** (≈80 tags: `whip-pan`, `speed-ramp`, `3d-extrude-text`, `mask-reveal`, `beat-flash`, `parallax-photo`, `kinetic-word-pop`, `film-burn`, `match-cut`, `riser-into-drop`, …) so cards are comparable and searchable, and each tag maps to a preset/skill we can actually execute (gap list = what to build next).

### 1.2a Story study (part of every card)

Each reel gets a **story card**, with a fixed vocabulary so stories compare across reels like techniques do:

| Field | What is captured |
|---|---|
| Archetype | `before-after`, `problem-agitate-solve`, `myth-bust`, `listicle`, `day-in-life`, `transformation`, `reveal`, `tutorial-in-60s`, `confession/story-time`, `hot-take`, `pov`, `challenge`, `behind-the-scenes`, `comparison` |
| Hook | type (`bold-claim`, `question`, `visual-shock`, `pattern-interrupt`, `result-first`, `relatable-pain`, `curiosity-gap`), the exact hook line, time to hook, whether the hook is said, shown, or both |
| Beats | timed list: hook → setup → tension/escalation → turn → payoff → CTA/loop, with the line and the visual of each beat |
| Open loops | each question the video plants, when it opens, when it closes (retention = loops held open) |
| Payoff | what it is, when it lands, whether picture/music/sound peak with it |
| Emotional curve | per-second valence + intensity (from script tone, music energy, motion) |
| Density | words/sec, new-information beats per 3 s, dead air |
| Ending | hard cut / loop-back to start / CTA / punchline; does the last frame invite a rewatch |
| Story ↔ craft links | which techniques, cuts, text pops and SFX sit on which story beats (e.g. riser over escalation, impact on the turn, 3D text on the payoff line) |
| Why it works | 2-3 sentences: the one idea the reel sells and the device that makes people stay |

Niche aggregates include story numbers too: hook time, beats per 10 s, loops open at the midpoint, payoff position (% of length), archetype share in S-tier reels.
In the graph: `reel → archetype`, `beat → technique`, `beat → sfx family`, `hook type → retention tier`, so the Director can ask "what do S-tier reels in this niche put on the turn beat".

### 1.3 Store and index

- `~/Storyforge/library/taste/cards/<id>.json` (source of truth) + thumbnails.
- **Index**: LanceDB or sqlite-vec (local, file-based, no server) holding the three embeddings + card fields.
- **Graph layer (graphify-style, as discussed)**: nodes = reel, technique, creator, niche, song, font class, grade; edges = uses, similar-to, same-creator, pairs-with (technique ↔ SFX type ↔ music section). Built *from the cards* on demand, never edited by hand, so there is no sync problem. Used for: "which techniques co-occur in top reels of this niche", "what SFX sits under a mask-reveal", and a viewer in the Library panel.
- **Aggregates per niche**: distributions (shot length, words/sec, LUFS, SFX per 10 s, cut-on-beat %). These become the *numbers* the Director and Critic aim for.

### 1.4a Story Architect (new step before the Director)

Every video starts with a **story plan**, built before any scene, font or sound is chosen:
1. Input: the brief, the footage (`inspectMedia` + transcript: what is actually said and shown), the niche.
2. `taste_lookup` with story filters → 3-5 exemplar story cards of the same archetype.
3. Output, a `story.json` saved in the project: one-line premise, archetype, hook (2-3 options ranked), timed beats with the line and intent of each, open loops and where they close, payoff moment, emotional curve, ending type, target length.
4. With footage: it picks and orders the strongest moments of the footage to fit the beats (cuts out what does not serve the story); without footage: it writes the script and shot list.
5. The user sees the story plan as a short card and can pick a hook or change a beat before anything is built (one click to accept).

Everything downstream reads `story.json`:
- **Director**: each scene maps to a beat; visual intensity follows the emotional curve; the payoff gets the strongest technique.
- **Editor**: pacing follows beat density; no cut that breaks a line mid-thought; loop-back endings cut to match the first frame.
- **Typography**: the hook line and payoff line get hero treatment (3D/kinetic); setup lines stay quiet.
- **Sound Pass**: the music drop sits on the payoff, risers on escalation, an impact on the turn, silence or a dip before the reveal; SFX density follows the curve, not the cut count.

### 1.4 How the Director uses it

New tool `taste_lookup({footage_summary | brief, niche, mood, k})`:
1. If footage exists: `inspectMedia` summary → embed → top-k nearest reels (visual + text).
2. If no footage: brief/niche → text + graph query.
3. Returns: 3-5 exemplar cards (with stills), the niche target numbers, and the technique stack that recurs in them.
The Director's plan must cite which exemplar each scene borrows from and which technique tag it uses. That citation is what the Critic checks.

### 1.5 Taste calibration (the part that makes it *the user's* taste)

- Tier labels on ingest: user marks reels S / A / B (quick swipe UI). Weight retrieval by tier.
- After each render, the user rates it 1-5 and optionally "more like this reel". Store as preference pairs; re-rank exemplars by them. Cheap, no fine-tuning needed.

## 2. Sound Pass (runs after the video is compiled)

### 2.1 Pipeline

New `core/soundpass.mjs`, triggered after `render.mjs` produces the picture-locked cut.

1. **Read the picture**: cut list, scene boundaries, on-screen events (text pops, reveals, zooms, flashes) from the timeline + `watchTimeline`, motion energy per frame, the Taste Base target for SFX density.
2. **Earshot read of the picture**: `earshot timeline --video` on the silent render (cut grid, sections) to confirm spots and sync targets.
3. **Spot list**: every event that deserves a sound, with type, exact frame, intensity (0-1), length, and *whether it should get one at all* (density cap from the niche target; no SFX on every cut).
4. **Music**: pick, cut, align (§2.3).
5. **SFX**: Earshot kit for the video (preset chosen from the niche: `launch`/`crisp` for hype, `calm`/`minimal` for soft), one take per spot with whoosh peak placed on the frame; user library / Epidemic / Openverse only where Earshot's take scores lower (§2.4).
6. **Mix**: stems → voice priority sidechain ducking (keep `autoDuck`), SFX bus with short reverb send to glue, music EQ dip 1-4 kHz under voice.
7. **Master**: two-pass `loudnorm` to -14 LUFS integrated, -1 dBTP (Instagram/TikTok target), limiter.
8. **Earshot `critique --video` against our profile** (§3), fix flagged timestamps once, then gate + report (§2.5), then mux onto the video. One undoable edit; all choices visible in the timeline as clips on `music` / `sfx` tracks.

### 2.2 Providers (ranked)

| Provider | Use | Notes |
|---|---|---|
| **Earshot** (MCP server, spawned like `core/epidemic.mjs` connects) | first choice for SFX: `kit_render` with a kit made per video, `sfx_render` per spot with peak time set to the spot frame, `make`/`build` for anything else | every take passes its own check + our gate; `realness` must say "recorded/produced" for hits and foley |
| **Epidemic Sound** (MCP, `core/epidemic.mjs`) | first choice for music, second for SFX | stems + cut-to-length edits = perfect endings on the last frame |
| **User library** `~/Storyforge/library/sound/` | user-dropped files (see §2.6 list) | tagged on import, CLAP-embedded |
| **Openverse** (`core/music.mjs`, `core/sfxlib.mjs`) | CC0 / CC-BY fallback | only through the quality gate; credit file written |
| **Freesound API** direct | better SFX search than via Openverse (tags, ratings, duration, samplerate filters) | free API key |
| **Video-to-audio foley model** (MMAudio / HunyuanVideo-Foley / ThinkSound) | optional: generates foley synced to the actual frames for spots nothing in the library fits | runs locally on GPU or via fal/replicate |
| `core/sound.mjs` synth | **removed from final mixes**; preview placeholder only | |

If nothing passes the gate for a spot or for music, the pass **stops and asks**: "Need: riser 2 s into drop, cinematic, no tonal pitch. Download one and drop it in the Sound folder", with search links (Epidemic, Freesound, Pixabay). No silent fallback to synth.

### 2.3 Music selection and fit

- Query from: Taste Base niche music profile (BPM range, genre, energy curve), the video's pacing curve, mood from the brief.
- Score candidates with **CLAP** (text ↔ audio) + BPM match + energy-curve correlation to the cut density curve + license check.
- Shortlist 3 to the user with 15 s previews over the actual cut (one click to choose); auto-pick only if the top score clears a margin.
- **Fit**: align the drop to the payoff moment (beat tracking on the song), cut the song using Epidemic's edit-to-length or beat-aligned crossfade at a bar line, end on a downbeat at the last frame. Optionally re-time the cut by ±2 frames so cuts land on beats (a "snap cuts to beats" toggle).

### 2.4 SFX selection

Each spot type maps to a family, not one file: `whoosh-air`, `whoosh-heavy`, `impact-sub`, `impact-punch`, `riser`, `reverse-cymbal`, `text-pop`, `click-ui`, `glitch`, `shutter`, `swipe-paper`, `sparkle`, `bass-drop`, `tape-stop`, `camera-flash`, `heartbeat-hit`.
Pick by: CLAP match to the spot description, length vs. the on-screen motion length, pitch/key compatibility with the music (avoid tonal clashes), variety (never the same file twice within 10 s), intensity matched to the visual event. Layering: big moments = sub impact + mid punch + air tail, each lower level.

### 2.5 Quality gate (rejects "low quality / miniature" sounds automatically)

A file is rejected if any of:
- sample rate < 44.1 kHz, or lossy source < 192 kbps;
- spectral bandwidth too narrow (energy above 10 kHz ≈ 0 → "phone/miniature" sound), or no sub/low content for impacts;
- noise floor > -60 dBFS in the tail, clipping, DC offset;
- onset not sharp enough for hit-type effects (attack > 15 ms);
- duration wrong for the spot by > 40%;
- Earshot `match` (CLAP) score for its family below threshold, or `realness` says "synthesized" for a spot that needs a real sound (impacts, foley, whooshes in a cinematic edit);
- for music: integrated loudness/dynamics far off the niche profile, or vocals when instrumental is required (Demucs vocal energy).
Gate results are stored per file, so a rejected file is never offered again.

### 2.6 Sound list the user should download (one-time, into `~/Storyforge/library/sound/`)

Aim for 3-5 variations each, 48 kHz WAV, from Epidemic or a paid pack:

- Whooshes: air light, air heavy, cinematic swoosh, fabric/swipe, whip-pan, reverse whoosh
- Impacts: sub boom, punch hit, metallic hit, trailer hit, deep thud for 3D text slam
- Risers: 1 s, 2 s, 4 s (noise and tonal), reverse cymbal
- Transitions: tape stop, glitch stutter, digital zap, film flicker/burn, camera shutter, flash pop
- Text/UI: soft pop, bubble pop, typing tick, click, swipe UI, notification ding, counter tick
- Accents: sparkle/shimmer, magic chime, bass drop, 808 hit, heartbeat, breath-in before drop
- Ambience beds: room tone, city low, wind low (under quiet sections)
- Music: 10-15 tracks per niche the user posts in (high-energy phonk/trap, cinematic build, lo-fi chill, corporate upbeat, emotional piano), with stems if possible

## 3. Critic loop (the multiplier)

After each render:
1. **Measure** the render with the same analyser as the Taste Base (§1.2): pacing, words/sec, cut-on-beat %, LUFS, SFX density, hook timing, palette.
2. **Compare** with the niche target distribution and the cited exemplars → numeric gaps ("hook first cut at 2.4 s, top reels 0.8 s").
3. **Story score** (scored first; a weak story fails the render whatever the polish): re-run the story study on the render and compare with `story.json` and the exemplars: hook lands in < 1.5 s, every beat present and in order, loops close, payoff lands where planned and the picture/sound peak with it, no dead air, ending invites a rewatch, "one idea" stated clearly. Fixes go to the Story Architect first, then down the chain.
3b. **Sound score**: Earshot `critique --video` with the niche profile built from the user's S-tier reels (not its default 7 launch films).
4. **VLM judge** (Claude with stills + contact sheet, side by side with exemplar stills) against a fixed **SSS+ rubric**: story clarity and pull (does it make you watch to the end), hook strength, typography quality, motion polish, colour, sound-picture sync, slop (existing `core/slop.mjs` rules), overall "would this be saved". Score 1-10 per item with reasons.
5. If below bar, the Critic writes concrete fix tasks to the Editor/Director (max 2 rounds to cap cost). Logged, so the user sees why each fix happened.
6. Every rated render becomes data for §1.5.

## 4. Build order (each step useful on its own)

1. **Earshot integration** (install, MCP client in `core/earshot.mjs`, `doctor` check in Settings) **+ sound gate + retire synth from finals** (`soundpass.mjs` skeleton, gate, user sound folder, "ask me" flow). Fastest visible win.
2. **Spot list + SFX placement + master** (post-render pass, -14 LUFS).
3. **Music shortlist + drop alignment + end-on-downbeat**.
4. **Taste Base ingest + deterministic analysis + story study** (script + story card for every reel) (URLs list / export → cards). Batch-ingest the existing collection.
5. **Index + `taste_lookup` tool + Story Architect (`story.json`) + Director citations**: the Director, Editor, typography and Sound Pass all read the story plan.
6. **Critic loop** with rubric.
7. **Graph view + co-occurrence queries, Curator discovery agent, taste calibration UI**.
8. **Foley model** for unmatched spots; CLAP everywhere.

## 5. New dependencies (all local unless noted)

Earshot `[listen,mcp]` (brings CLAP + AST, so no separate CLAP install for sound). Python sidecar (same venv, called like `rembg.mjs` / `transcribe.mjs` already do): `transnetv2`, `beat_this` or `madmom`, `essentia`, `demucs`, `open_clip` / SigLIP-2, `paddleocr`, `lancedb`. Node: `yt-dlp` binary (have), ffmpeg (have). Optional: MMAudio weights (GPU) or a hosted endpoint. Freesound API key.

## 6. Done means

- No synth sound in any exported video; every SFX/music file in a render passed the gate.
- Export at -14 LUFS ±1, -1 dBTP; music ends on a downbeat at the last frame; drop lands on the payoff.
- Every project has a `story.json`; every scene maps to a beat; renders pass the story score before polish is judged.
- Director plans cite exemplar reels and technique tags; Critic report attached to every render.
- 300+ reels ingested as cards; `taste_lookup` returns relevant exemplars in < 1 s.
- User rating of renders trends up over the first 20 renders (tracked in the activity log).
