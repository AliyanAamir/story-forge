# Higgsfield plan (for later)

Status: planned, not built. Prices and models below come from Higgsfield's API blog and third-party listings (November 2026). Check them against docs.higgsfield.ai before building.

## What Higgsfield gives us

- **One API key for 50+ models.** Video: Kling, Seedance, Wan, MiniMax, LTX, PixVerse, Grok and Higgsfield's DoP (camera-move shots). Image: Soul 2 / Soul Cinema, Recraft, Ideogram, Qwen, Marketing Studio Image.
- **Billing:** prepaid US dollar balance from console.higgsfield.ai ($5 minimum top-up). This is separate from the website plans: a higgsfield.ai subscription does not cover the API.
- **Prices:** video per second, images per image. Examples: Kling 3.0 $0.112/s (a 5s shot is about $0.56), Kling 2.6 $0.07/s, DoP $0.125 per shot, Soul 2 $0.0032 per image. Failed requests are free.
- **How requests work:** asynchronous. You submit a job, get an id back, then poll or take a webhook. Results are downloadable for at least 7 days, so we copy them into the project right away. 20 requests can run at once.

## Where it fits in Storyforge

Today every shot is either the user's footage or a coded motion graphic (Remotion scenes). Higgsfield adds the shots that are missing: **generated live-action or cinematic footage.**

| Need | Today | With Higgsfield |
|---|---|---|
| B-roll the user does not have | Stock-looking motion graphics, or nothing | Text-to-video or image-to-video shots (Kling / Seedance) |
| Hero product shot | Cutout plus a coded scene | Product photo to cinematic orbit or push-in (DoP) |
| Storyboard frames, keyframes | None | Soul 2 images at about $0.003 each, then animate the best ones |
| Thumbnail or cover art | `export_still` of the timeline | A generated image with the title added on the timeline |
| Talking avatar or lip-sync | None | Check docs.higgsfield.ai for which models do this; the blog does not confirm it |

## How agents use it (the design)

New module `core/higgsfield.mjs`: submit, poll and download, with a cost estimate made before every call. On top of it, three agent tools in a new `generate` capability:

1. **`generate_image`** `{prompt, aspect, count, model?, reference_srcs?}`. Cheap. Images go into the media bin. Use it for storyboards, keyframes and covers.
2. **`generate_shot`** `{prompt, seconds, aspect, from_image_src?, camera?, model?}`. Image-to-video when `from_image_src` is given (much more controllable than text-only). Returns a media src to place with `add_clip`.
3. **`estimate_generation`** `{kind, seconds, model}`. Returns the dollar cost so an agent can check the budget before spending.

Then wire it into the parts of the app that already exist:

- **Capability:** add `generate` to `CAPABILITIES` (specialists) and `AGENT_CAPS` (saved @agents), so the user decides which agents can spend money. It is off by default for saved agents.
- **Canvas:** a "Generate shot" tool step and a "Storyboard" step (brief → N frames → Ask me → animate the approved frames).
- **Orchestrator prompt:** generate only what the footage and coded graphics cannot do. Storyboard as images first, get approval, then animate.

## Using it well (and cheaply)

1. **Image first, video second.** Make 4–8 keyframes at about $0.003 each, pick with an "Ask me" step, then animate only the winners. Text-to-video gambling is what burns money.
2. **Short shots.** Reels cut every 1–3s, so generate 3–5s shots and trim. Never generate 10s when 4s will be used.
3. **Consistency.** Reuse the same reference image (character or product) for every shot, and keep the style direction from the Library in every prompt.
4. **A budget per run.** Settings gets a per-run cap ("max $3 per pipeline"). Every tool checks spend so far against the cap and asks the user (`ask_user`) before going over. Spend is shown on the agent card and in History.
5. **Cache by prompt.** Hash prompt + model + settings, and reuse a result instead of paying twice when a run is retried.
6. **Cheap preview, expensive final.** Use a cheaper model (Kling 2.6, LTX) while iterating and a better one (Kling 3.0, Seedance) for the final shots. This is a model field the Canvas step can set.

## Build order (when we start)

1. API key in Settings (stored with `safeStorage`, like the Claude token), plus a balance check.
2. `core/higgsfield.mjs`, with tests against recorded responses.
3. `generate_image` and `estimate_generation`, plus the budget cap.
4. `generate_shot` (image-to-video), then text-to-video.
5. The `generate` capability, Canvas steps and Orchestrator prompt rules.

## Open questions to check in the docs

- The exact auth header, endpoints and webhook format.
- Which models do lip-sync / avatars and camera-motion presets, and their per-second rates.
- Whether there is an official MCP server for API keys. The blog's "Higgsfield MCP" uses plan credits, not the API balance.
