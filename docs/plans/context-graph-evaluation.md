# Node-based context graph: evaluation and plan

Question: should Storyforge add an Obsidian/graphify-style node graph that gives agents tree-shaped context
(per project, for context gathering, tools and agent-to-agent communication), so they search less linearly and
carry less context?

Short answer: **a full graph is over-engineering today. A thin "graph-lite" context layer is worth it**, because
the measured waste is real but comes from three narrow causes that a graph database is not needed to fix.

All numbers are from this machine: 6 projects under ~/Storyforge and the activity log
(~/Storyforge/library/activity, 7,900+ entries, 301 work sessions, 524 agent runs with tool calls).
Runs before the usage telemetry was added have no token counts, so token figures below are estimates from
character counts (chars / 4).

## 1. What agents carry and search today

| Measure | Finding |
|---|---|
| System prompts | 2.4k-11k chars per role (Editor 11k, Builder 10k); fixed, cached, not the problem |
| Timeline description in every Editor / Director / Orchestrator / specialist / music prompt | up to 49k chars (untitled-3: 124 clips, 104 media); 31k chars for footage-edit with only 19 clips |
| What fills it | the scene briefs: 39% of untitled-3's description, 88% of footage-edit's |
| Runs that carried the timeline | 146; ~4.9M chars of timeline in total, **~600k tokens (49%) of it briefs** the job did not need |
| Context-length failures | **0** in 301 sessions |
| "Could not find / lost" moments | **0** real ones (the 8 regex hits were unrelated notes) |
| Re-fetching inside one run | rare: get_timeline repeated 12 times in 524 runs; builders re-read a file 16 times in 383 runs |
| Builders searching code (Glob/Grep) | 254 calls in 383 runs: mostly finding their own scene file; cheap |
| Same media inspected again by another agent in the same session | 18 files, **21 extra inspections** (each returns 8-16 frames, roughly 3-5k tokens) |
| Same media transcribed again by another agent | 9 files, **26 extra transcriptions** (each returns every word with timings, 1-5k tokens) |
| Agent-to-agent handoffs | 95 runs started by a parent; the brief averages 328 chars, plus the full timeline again |
| Library | 255 presets and 60 skills: already solved by ranked search (find_presets) and skill routing |

## 2. Where the waste actually is

1. **Dumping, not searching.** Agents get the whole timeline, including every builder brief, whether or not the job
   touches those scenes. This is the largest single cost (~600k tokens in a month of use), and it is a
   formatting problem.
2. **Agents don't share what they learned.** The Orchestrator inspects and transcribes the footage, then the
   Director and the Editor do it again, because findings live only in the first agent's conversation. Tool
   caches avoid recomputing, but every agent still pays the full tool output in tokens.
3. **Tool outputs are all-or-nothing.** transcribe_media always returns every word with timings, and
   inspect_media always returns all the frames, even when an agent only needs the text or a summary.

What is **not** happening: agents getting lost, overflowing context, or failing to find a clip, scene or preset.
Linear search is not the bottleneck: searches are few and cheap, and the 255-preset and 60-skill catalogues
are already ranked.

## 3. Would a full node graph help?

A graph (nodes: project, track, clip, scene, media, transcript, preset, skill, agent run, decision; edges: uses,
derived-from, made-by, similar-to; graph queries and a viewer) would address all three causes, but:

- Causes 1 and 3 need no graph: they are fixed by what goes into the prompt and how tools page their output.
- Cause 2 needs a shared store keyed by media and scene, which is one level of nodes and no edge queries.
- The graph's real strengths (multi-hop relations, similarity across projects, a visual map) answer problems
  the data does not show yet: projects here have at most 124 clips and 104 media files, and nothing gets lost.
- Costs: a second source of truth to keep in step with project.json on every edit, undo and agent change;
  sync bugs that turn into wrong context, which is worse than no context; new tools that every agent must learn
  (more prompt and more tool calls); and a viewer UI.

**Verdict: over-engineering at today's scale.** Build the graph-lite layer below. It captures most of the
measurable win, reuses data that already exists, and leaves a clean path to a real graph if the triggers in
section 6 ever show up.

## 4. The plan: graph-lite context layer

All of it is derived from what is already stored (project.json, the .cache folders, the activity log), so
there is nothing new to keep in sync.

**A. Slim timeline in prompts (largest win, smallest change)**
- `T.describe()` drops scene `brief` and long `words` arrays and shortens names. Each clip becomes one compact
  line. Expected: footage-edit 31.7k → ~3.6k chars, untitled-3 49k → ~30k (less with compact lines).
- New tool `get_clip(id)` returns one clip in full (brief, fx, words count, scene text fields) when an agent
  actually needs it.

**B. Project map: the tree view agents navigate instead of a dump**
- `project_map()` returns an outline: tracks → clips (id, type, time span, name) with one-line summaries,
  scenes with their text fields, media with one-line facts (duration, has speech, summary if known), locked
  characters, theme and look. It is a few hundred tokens instead of tens of thousands.
- `expand(id)` opens one node: a clip, a scene (brief, text, last builder note), or a media file (facts,
  transcript summary, best moments).
- This is the "tree-based context" from the request. It is generated on demand, not stored.

**C. Shared findings per media file (the agent-communication part)**
- On the first inspect_media / transcribe_media of a file, store a compact fact card in
  `.cache/facts/<src>.json`: duration, shots, motion peaks, transcript text (no per-word timings), 5-10 key
  quotes with times, who looked at it and when.
- Later calls by any agent return the fact card first, saying who already looked at it, with
  `detail: "frames" | "words"` to fetch the heavy part only when needed.
- Handoffs (hand_to_director, edit_timeline, specialists) attach the fact cards' one-line summaries instead of
  re-describing the footage.

**D. Paged tool outputs**
- transcribe_media returns text and phrases by default; per-word timings only with `words: true` or a time range.
- inspect_media takes `frames: 0-16`, so an agent that has the fact card can ask for 0-4 frames.

**E. Prompt rules (a few lines)**
- Orchestrator, Director, Editor and specialists: start from project_map; expand only what the job touches;
  never re-inspect media that has a fact card unless frames are needed.

Not in scope now: a graph database, cross-project memory, a graph viewer UI, and embeddings or semantic search.

## 5. Verification (before and after, same tasks)

The telemetry added earlier (model, tokens per run, skill loads, tool calls in Settings → Usage) makes this
measurable.

1. **Benchmark set.** Copy untitled-3 and footage-edit to benchmark projects. Fixed prompts:
   (a) Editor: a small wording and timing change on one scene;
   (b) Director: re-cut the hook with music;
   (c) Orchestrator: a full 30s reel from the footage.
   Run each twice on the current build and twice with graph-lite.
2. **Measure per run:** input + cache-write tokens, output tokens, tool calls, duplicate inspect / transcribe
   across agents, wall time, plan-limit hits.
3. **Quality guard:** watch_timeline frames of each result reviewed side by side, plus the free slop lint.
   No new not-found notes or wrong-clip edits.
4. **Pass bar:** ≥30% fewer input tokens on Editor and Director runs; ≥50% fewer duplicate inspect /
   transcribe across agents; same or better results on the quality guard. If (a) alone does not reach the bar,
   only A ships.

## 6. When to revisit a real graph

Build the full graph when the activity log shows one of these:
- projects regularly over ~300 clips, or over ~1 hour of footage per project;
- "not found / wrong clip" moments becoming common (track them with the existing notes);
- you want memory across projects ("what worked in the last reels for this brand");
- the slim map itself grows past ~5k tokens.

At that point, the fact cards (C) and the project map (B) become the graph's first node types, so none of
this work is thrown away.

## 7. Size of the work

| Part | Effort | Expected win |
|---|---|---|
| A. Slim timeline + get_clip | small (hours) | ~50% of timeline tokens on all big agents |
| B. project_map / expand | small-medium | tree context; most runs stop needing the full timeline |
| C. Fact cards | medium | removes most cross-agent re-inspection and re-transcription |
| D. Paged outputs | small | cheaper repeat looks |
| E. Prompt rules | small | makes the above actually used |

Order: A → D → C → B → E, measuring after A and after C.
