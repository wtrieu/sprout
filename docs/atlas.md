# Atlas — design notes

Atlas is the module for the parent's own curiosity: a persistent, personal
atlas of the fields they want to understand, with a bridge for passing
learnings to the child. It exists because the owner stopped opening Sprout —
the pediatric corpus is a trickle by design and everything in the app was
child-facing — and because a bookstore "history of philosophy with one spread
per school" showed what the app could do better.

## Direction: the five pillars (owner, 2026-12-12)

Atlas is a **world, not a vending machine**: search answers a question and
leaves nothing behind; Atlas grows where you wander, has things happening in
it, gives you a companion and play instead of homework, and leaves something
on your shelf. Every new Atlas feature should serve at least one pillar
(full write-up, roadmap and guardrails: `docs/atlas-agents.md`):

1. **Detours make territory** — off-map curiosity becomes land on *your*
   map (discoveries named for the discoverer), wormholes open between
   fields you've both touched, lenses give alternative paths through the
   same territory.
2. **Play instead of study** — the lesson is the reveal: cases built on
   real, verified artifacts; inhabitants you can talk to and debate;
   fogged nodes as rumors. The quiz stays the one route to mastery.
3. **It leaves something behind** — a cabinet of real artifacts, and a
   field journal that prints as an Atlas Annual.
4. **A family's curiosity** — the kid's questions steer the parent's map,
   co-explorer maps, bedtime stories from today's node, jigsaw dinners.
5. **The world has weather** — seasons and episodes, timed events,
   a found object of the day, eurekas from life, on-this-day hooks.

Agents (claude.ai, the phone) are the game master and Atlas is the world
state and rulebook: the MCP connector at `/api/mcp` (PR-M1, read-only) is
the first surface built for this. The 2026-10-19 decisions below still
hold — no hard locks, levels never drop, no flashcards, family-friendly,
real images only, no reveals mid-lesson.

## Product decisions (owner, 2026-10-19)

| Axis | Decision |
|---|---|
| Why open this instead of a chat or a book | A **persistent personal atlas**: it remembers what was read, shows what's adjacent, grows over months. |
| Unit | A **field map**: a two-level tree (branches → schools / thinkers / concepts / texts), ~30–50 nodes, each with a one-line blurb that states the live question it answers. |
| Depth | A **ladder per node**: `eli10` (120–220 words), `onepager` (300–450, the default), `deepdive` (900–1200 + Further reading). Generated on demand, cached forever. |
| Sourcing | **Model-drafted prose + verified links.** Links are never written in prose; every reading is machine-verified (Wikipedia REST summary, Open Library search, GET + title check) before display. Rejects are stored with a reason, never shown. |
| Trigger (PR2) | A **weekly frontier note**: one unvisited node next to where you left off, pre-drafted, delivered as its own midweek email with the full one-pager inline and four links (open · go deeper · save for the child · skip this branch). |
| Child bridge (PR3) | **Bookmark = node + note + optional target age** (time capsule). Saving generates a **kid version** at the child's current age band plus one question or activity for today. "Make it a story" is a later button onto `POST /api/stories/express`. |
| Capture (PR3) | One "Add to Atlas" box: a title, URL, or idea becomes a seed the next draft places. |
| Model path | Headless `claude -p` on the Max subscription, exactly as stories (`lib/stories/claudeCli.ts`): no API billing, no local-LLM memory lock. Never qwen3 for Atlas prose. |
| First map | Philosophy (`lib/atlas/presets.ts`); the bar is the bookstore book. |

Success for the two-week solo test: opened unprompted 3+ times a week; both
weekly notes read with at least one rung climbed; 5+ saves for the child with
one used in person; a request for a second map.

## Architecture

```
apps/web/src/lib/atlas/
  llm.ts        atlasModels() + cliLlm: claudeCli + zod validation + one repair pass
                (shared by malformed-JSON and zod failures; control-char sanitize first)
  presets.ts    PHILOSOPHY_BRIEF (anchors + the bar; not an outline)
  draftMap.ts   M1 outline call → M2 one call per branch → normalize (dedupe, trim ≤50) → store
  rungs.ts      ensureRung(): draft → validate (+1 repair) → judge (+1 revision) → verify readings + images → store
  verify.ts     deterministic, keyless reading verification (injectable fetch)
  visuals.ts    model-drawn visual specs (sidebyside/diagram/geomap), [[visual:slug]] markers, validateVisuals
  verifyImages.ts  deterministic, keyless Wikimedia Commons image verification
  worldOutline.ts  generated Natural Earth 110m land outline for the geomap renderer
  picker.ts     frontier ordering: seed → child → sibling → next-branch → fallback (pure)
  frontier.ts   the weekly note: weekStartOf, activeMapId, currentPick,
                household memory from the event log, runWeeklyFrontier
  runner.ts     detached spawn of scripts/atlas.ts (+ preload shards) + stale-drafting reaper
  preload.ts    preloadMap(): one shard's one-pagers, then eli10s (also the eli10 backfill)
                + quiz/visuals backfill + the atomic "ready" email claim (waits for both levels)
  prefetch.ts   prefetchTargets + prefetchFromNode (PR-E): on a visit, the next 3 unvisited
                nodes' missing one-pager + eli10; never deep dives
  email.ts      renderMapReadyEmail() + renderFrontierEmail() (PR2)
  events.ts     the append-only event log: logEvent(), KNOWN_VERBS, legacy import
  players.ts    one character per Access email: create (first imports legacy), update
  game.ts       pure math: tiers from events, branch/field/discipline levels, fog
  progress.ts   composition: map/node progress payloads, household summaries
  quiz.ts       parse/strip/grade the stored quiz; answers never leave the server
  persona.ts    hand-written voice lines per persona per moment (seeded pick)
  disciplines.ts  the five definitions + the per-branch backfill classifier
  kid.ts        generateKidVersion (age-band budgets, Latin-script check) +
                storyTopicForBookmark (HOOK(atlas-story), button stays disabled)
  seeds.ts      detectSeedKind + placePendingSeeds (attach / new_map / dismiss;
                URL seeds get a verified web reading)
  game/         the PR-D engine: achievements (base rules), loot, classes,
                engine (nightly model pass + rare backfill), items, hooks
  agent/        Atlas for agents (PR-M1): read-only MCP tools (briefing, map,
                read, find, journal, kid corner), agent markdown rendering,
                title resolution, the persona voice sheet, the MCP server
                (docs/atlas-agents.md)
scripts/atlas.ts            draft-map | rung | preload | prefetch | disciplines | engine | note | kid
apps/web/src/app/api/atlas  maps, maps/[id], maps/[id]/preload, nodes/[id], nodes/[id]/rungs/[level],
                            /visit, /skip, nodes/[id]/quiz, me, players, players/me,
                            frontier, frontier/run, bookmarks, bookmarks/[id],
                            seeds, seeds/[id]
apps/web/src/app/(app)/atlas  /atlas, /atlas/bookmarks, /atlas/[mapId], /atlas/[mapId]/[nodeId]
```

Rules the code enforces:

- **Decompose; select, don't generate; assemble in code** (see
  `docs/local-llm-orchestration.md`). The map structure is two small calls per
  branch, not one big one. The deep dive's Further reading is assembled from
  verified rows, never written by the model.
- **Body markdown is the `lib/markdown.ts` subset** (`###`, `**bold**`,
  `- bullets`) and may not contain a link; `validateRungBody` lints it and the
  draft gets one repair pass, then fails loudly. The one exception is a
  visual marker alone on its own line (`[[visual:slug]]` / `[[image:slug]]`,
  PR-B): the UI splits on markers (`components/atlas/RungBody`), a marker
  with no matching stored row renders nothing, and `stripVisualMarkers` is
  for anything that feeds `mdToHtml` directly (emails).
- **The model never draws.** A "model-drawn" visual is a typed JSON spec
  (zod) that code renders to SVG; model-emitted SVG/HTML would go through
  `dangerouslySetInnerHTML` and is an XSS hole. Visuals never fail a rung:
  still broken after the repair pass they are dropped, unlike the quiz.
- **The row is the job status.** Maps, rungs and kid versions are inserted/
  flipped to `drafting` before the detached run starts and flipped to
  `ready`/`failed` when it lands; the UI only polls those rows. A run that
  dies silently is reaped as `failed` after a staleness window (maps, rungs,
  and kid drafts via `kid_started_at` + `reapStaleKids` — see the constants
  in `runner.ts`; the kid window must stay ≥ 2× `CLAUDE_TIMEOUT_MS` or a
  live job can be reaped and clobber its successor).
- **The child's name is never hardcoded.** Read `children.name` / `dob`.

## Data model (migrations 0013–0018)

`atlas_maps`, `atlas_nodes` (self-referencing `parent_id`, two levels),
`atlas_rungs` (unique per node+level), `atlas_readings` (verified + rejected),
`atlas_frontier_picks` (PR2), `atlas_bookmarks` (PR3), `atlas_seeds` (PR3).
0014 added `atlas_rungs.quiz_json` and `atlas_maps.notified_at`. 0015 (PR-C)
added `atlas_players`, `atlas_events` (append-only; `verb` is TEXT on
purpose — new verbs are data, not code) and `atlas_nodes.discipline`.
0016 (PR-B, renumbered past PR-C's 0015 when main moved first) added
`atlas_rungs.visuals_json` and `atlas_images` (verified + rejected, the
readings rule for pictures).

## Operations

- Env: `ATLAS_MODEL_WRITER` (default `claude-fable-5`), `ATLAS_MODEL_JUDGE`
  (default `claude-sonnet-5`), `ATLAS_JUDGE=false` to skip the editor-judge
  on deep dives (faster, less checked), `ATLAS_MODEL_ONEPAGER` (default
  `claude-sonnet-5`; one-pagers are never judged), `ATLAS_MODEL_ELI10`
  (default `claude-sonnet-5`; eli10s are never judged), `ATLAS_MODEL_GREETINGS`
  (default `claude-fable-5`; one call per map for persona greetings), `ATLAS_PRELOAD_WORKERS`
  (default 3). The web plist must carry `RESEND_API_KEY`, `DIGEST_FROM`,
  `DIGEST_TO` and `SPROUT_BASE_URL` for the "map is ready" email.
- By hand: `pnpm --filter web run job:atlas draft-map --map <id>`,
  `pnpm --filter web run job:atlas rung --node <id> --level <eli10|onepager|deepdive> [--force]`,
  `pnpm --filter web run job:atlas preload --map <id> [--shard k --shards n]`
  (also the eli10 backfill for maps preloaded before PR-E),
  `pnpm --filter web run job:atlas prefetch --node <id>` (PR-E; normally
  spawned by the visit route) and `pnpm --filter web run job:atlas disciplines --map <id> [--force]` (the
  PR-C backfill for maps drafted before discipline tags), and
  `pnpm --filter web run job:atlas greetings (--map <id> [--force] | --missing)`
  (persona greetings about the map's field; new maps get them right after
  drafting, `--missing` backfills every ready map without them).
  Detached runs started from the web process log nothing; run by hand to watch.
  The nightly achievement pass is
  `pnpm --filter web run job:atlas engine [--player <id>] [--window-days <n>]`
  (launchd runs it daily at 04:30, `com.sprout.atlas-engine.plist`); inspect
  grants with `select slug,source,hidden,title from atlas_achievements order
  by granted_at desc` and loot with
  `select kind,ref,status from atlas_items`.
- The weekly frontier note is `pnpm --filter web run job:atlas note [--force]`
  (launchd runs it Wednesdays at 06:30, `com.sprout.atlas.plist`, installed
  by hand after merge; logs to `/tmp/sprout-atlas.log`). `EMAIL_DRY_RUN=true`
  logs instead of sending. Settings `atlasActiveMapId` (null = oldest ready
  map) and `atlasDelivery` (`email` default · `digest` folds a section into
  the weekly digest · `app` = cards only) steer it; inspect picks with
  `select week_start,node_id,reason,delivered_via,email_sent_at from
  atlas_frontier_picks order by id desc`.
- The quiz UI is on the node page's one-pager tab (PR-C). Inspect stored
  quizzes with
  `select n.title, json_extract(q.value,'$.question') from atlas_rungs r join atlas_nodes n on n.id = r.node_id, json_each(r.quiz_json) q where r.level='onepager'`.
- Rejected readings are the tuning data for the verifier thresholds
  (`THRESHOLDS` in `verify.ts`): `select kind,title,reject_reason from atlas_readings where status='rejected'`.
- Rejected images tune `IMAGE_THRESHOLD` in `verifyImages.ts` the same way:
  `select slug,query,reject_reason from atlas_images where status='rejected'`.


## Status and how to resume

**Shipped:**

- PR1 (#96, merged 2026-10-19) — maps, node ladders, verified readings,
  visited state, skip.
- PR-A (#99, merged 2026-10-27) — one-pagers (with quizzes) preloaded on
  map creation by sharded workers, one "map is ready" email, Sonnet without
  the judge for one-pagers. Built as specified below except: the shard spawn
  lives in `scripts/atlas.ts` after `draftMap` returns (lib stays free of
  `child_process`). The owner merged it on a light review and will review
  it properly alongside PR-C; the live pass rate of Sonnet quizzes against
  `validateQuiz` was not measured before merge.
- PR-C (#103, merged 2026-10-31) — game foundation: players, the
  append-only event log, quiz grading + stamps, branch/field/discipline
  levels, fog + collection grid, personas. Spec below. It reached `main`
  while PR-B was still in review, so PR-B's migration was renumbered 0016.

- PR-D (#105, merged 2026-11-01) — the engine: nightly achievement pass,
  class offers, loot, the layered sprite against placeholder parts. The
  engine's first run backfilled rare nodes; launchd runs it daily at 04:30.
- PR-E (#109, merged 2026-11-06) — eli10 drafted at map creation (with a
  backfill pass), likely-next prefetch on node visit, and the JSON repair
  path in `llm.ts` (parse failures now get a deterministic control-char
  sanitize plus the one model repair instead of failing outright). After
  deploy + re-preload, both live maps reached 120/120 ready one-pagers and
  eli10s.
- PR-F (in review) — game activation: the Scholar / Skeptic / Synthesist
  perks are wired as derived hint marks in the map payload (`perkMarks`:
  bookmark / reminder / bridge — read-time, additive, never gating), the
  skill tree renders them, and the reward reveal modal got its loot-drop
  sequencing with a reduced-motion fallback. (The hardening PR closed the
  old gap here: level-ups now queue in `lib/atlas/game/pending.ts` via a
  `reveal_level` event watermark and get the first step in the reveal
  modal, acknowledged by POST `/api/atlas/reveals/level-up` only once the
  step has actually been shown.) Also in
  PR-F: map drafting queues — `POST /api/atlas/maps` inserts `queued`
  (202, never 409) while another map drafts; promotion to drafting is an
  atomic claim in `runner.ts` (`promoteNextQueuedMap`), fired when a draft
  finishes, fails, or is reaped, so drafts stay strictly sequential.
  Promotion resets `createdAt` (the reaper's "drafting since" clock).
  Known gap: a hand-run `job:atlas draft-map` bypasses the queue and can
  make a second drafting map. And: the sprite contract moved to a 64×64
  canvas with authoritative anchors from atlas-sprites `base_body_v1.png`
  (headTopRow 4, shoulderRow 29, leftHand 23,34, grip 17,34,
  rightHand 37,42, footRow 58), a separate held-item grip anchor, and
  hair allowed one row above the head. Anchors and slot regions describe
  the frame-0 pose of each animation: **all geometry checks — mustCover,
  keepClear, slot-region bounds and the bare-body grip pixel — run on
  frame 0 of each animation only**, since moving frames travel past fixed
  coordinates (e.g. atlas-style hair reaches row 1 at the celebrate peak
  while the hair region's y0 stays clamped at headTopRow−1 = 3).
  Non-geometry checks (64×64 canvas, full alpha, palette membership,
  valid swap groups) still run on every frame. The atlas style v2 port
  (2026-11-09: body-girl, four new hair styles, celebrate frames for every
  part) landed as data, and the creator PR then flipped the rendered style
  to `atlas` (`RENDERED_SPRITE_STYLE` in `lib/atlas/spriteStyle.ts` — the
  one constant both server and client import). The flip needed no player
  migration (prod had no players); the loot table's four sprite parts were
  remapped in place to the atlas loot parts (hood, staff, two vests), and
  classic ids in an old loadout degrade silently via `selectionFromLoadout`.
  Cape and aura slots stay empty until atlas art exists for them. Character
  creation now takes a `look` (body, hair, skin tone, hair color — all
  manifest-driven; swap `tones` live in the loadout JSON and are applied at
  compose time).
  **Pending owner calls from the art side** (atlas style):
  (a) the `skin` swap ramp also tints the baked-in underclothes on both
  bodies — needs either region-scoped swaps or a reserved underclothes
  ramp; (b) eye colors are positional pixel swaps (pupils share the
  outline color) and freckles are a bake-on patch — neither is expressible
  as a swapGroup, so they need contract support or baked part variants.

**Order of what's left:** PR2 (built with the spec below, re-based on the
event log; merged as #106) and PR3 (built with the spec below, re-based on
the event log; merged as #107) were the last scheduled Atlas PRs — the
roadmap is complete; open follow-ups live in `docs/atlas-backlog.md`.
PR-B merged as #102 on 2026-10-31.

Follow-ups from PR-A — both closed:

- The dry-run `notified_at` leak is fixed (hardening PR): the claim is
  still taken before the send, but a thrown or `sent: false` send releases
  it (only if it still holds this run's stamp), so the next completed pass
  retries the email.
- "Prepare the rest" covers quiz-less maps since PR-E ("Prepare quizzes
  (N missing)"); the predicate lives tested in `components/atlas/preload.ts`.

To pick this up in a fresh session, paste this prompt:

> Read `docs/atlas.md` top to bottom, then skim `apps/web/src/lib/atlas/`
> and `apps/web/src/db/schema.ts` (Module C). Next up is PR-D (engine):
> the nightly achievement pass over the event log, class offers at
> total-level gates, loot on achievements, and the layered sprite — the
> decisions are all in this file under "Owner feedback on PR1" (engine,
> classes, loot, sprite workflow). It has no build spec yet. First, write
> one in the shape of the PR-A/PR-B/PR-C specs under "Remaining work",
> put it to me, and wait for my agreement before building. Then build it,
> tests first. Run `pnpm typecheck`, `pnpm lint` and `pnpm --filter web
> exec vitest run --passWithNoTests` before every push. Branch
> `claude/atlas-engine` from `main`; never push to `main`; open a PR when
> green, with the agreed spec committed to `docs/atlas.md` in the same PR.
> Do not start PR2. If the spec and the code disagree, follow the code and
> note the deviation in the PR description.

Then:

1. Read this file top to bottom, then skim `apps/web/src/lib/atlas/` (start
   with `rungs.ts` and `picker.ts`) and `scripts/atlas.ts`.
2. Check the live data on the Mac mini before designing anything:
   `select kind,title,reject_reason from atlas_readings where status='rejected'`
   tells you whether the verifier thresholds need tuning. PR1 could not test
   live verification — the cloud session's egress blocked Wikipedia, Open
   Library and SEP, so every live proposal there was rejected with
   `fetch failed`.
3. Branch from `main` as `claude/atlas-<slug>`, run the three quality gates
   before every push, never push to `main` (`.claude/loops/OPERATIONS.md`).
4. Deploying a merge on the mini: `git pull && pnpm install &&
   pnpm --filter web db:migrate && pnpm --filter web build &&
   launchctl kickstart -k gui/$(id -u)/com.sprout.web`. The `build` step is
   mandatory — launchd runs `next start`, so without it the restart serves
   the previous `.next` bundle (the scripts under `scripts/` run from
   source via tsx and mask the staleness).

## Owner feedback on PR1 and the v2 direction (2026-10-19)

Three problems with PR1, in the owner's words: (1) click-and-wait — the
field submission and every page are generated on demand, and a one-line
blurb does not hold attention for 60–90 s; (2) text is not always the best
way to learn — diagrams, side-by-sides and maps belong in the page; (3)
nothing tracks what has been learned, and there is no reason to come back.
The fix for (3) is a game layer, and it is the owner's priority: the feel
is Khan Academy mastery levels + Brilliant's skill tree + Dungeon Crawler
Carl's system-that-notices-you + Balatro's collection grid with mastery
stickers + RuneScape's levels and capes — a character that ends up unique
to the learner because combinations of what they've learned produce things.

### Decisions

| Axis | Decision |
|---|---|
| Order | PR-A (speed) → PR-B (visuals) → PR-C (game foundation) → PR-D (engine), then PR2, PR3. |
| Preload | Every one-pager (with its quiz) is drafted as soon as a map is created, on Sonnet and **without** the editor-judge. A map may take some minutes; the owner gets one email when it is ready (push notifications deferred). Eli10 and deep dive stay on demand (superseded 2026-11-06: eli10 preloads + prefetch, deep dive stays on demand). |
| Visuals | Model-drawn diagrams, side-by-sides and maps (geographic or concept, by context), labeled as model-drawn; real images only (e.g. Wikimedia), never generated art. Atlas may be less strict than the medical half of the app. |
| Players | Per-person progress from the start: shared maps, separate progress, separate characters. Built for the owner and their wife first; extended family / other users later. Sharing map, character and achievements between players is an option, never forced. |
| "Learned" | Quizzes are **in** (reversed from the first pass): a node is mastered by reading + a quiz, not by a trust-based "mark complete". No flashcards or spaced-recall prompts. |
| Mastery | Three layers, levels never drop (below). No hard locks anywhere: unexplored nodes are fog, always clickable. |
| Achievements | A small hand-written base plus a nightly model pass over the activity log that grants one-off hidden achievements, titles and class offers. The action vocabulary must be extensible (new verbs = data, not code). |
| Persona | The learner picks one of two system voices (below). Family-friendly: the child may see the screen. |
| Classes | Offered at total-level gates (below). Change title, look, persona treatment, suggestion tilt and one habit perk; never lock content. |
| Sprite | Open — see "Open questions". Lean on Claude / Midjourney-class tools; the storybook image worker stays tabled. Still sprite with gear/effects is the v1 floor; animations follow. |
| Tabled | Eurekas (real-world actions that accelerate a branch), audio narration (own branch, next phase), the local image generator. |

### Mastery: three layers

1. **Branches are the skills.** Each branch (Ethics, Metaphysics, …) levels
   1–99; XP is scaled to the branch's node count so a small branch and a
   large one both mean "fully mastered" at 99. 99 earns the branch's skill
   cape.
2. **Fields are the maps.** A field shows its own total, e.g.
   `Philosophy 412 / 594`. Maxing every branch earns the field cape; several
   field capes earn a trimmed / polymath cape.
3. **Disciplines are the account-wide spine.** A small fixed set of
   cross-field skills — Reasoning, Evidence, Language, Systems, Creativity —
   that every node is tagged to at draft time, so they level as a byproduct.
   The account-wide total level is the sum of disciplines, which stays
   stable and comparable as fields are added, and rewards transfer (logic in
   Philosophy and in Math both feed Reasoning).

Per node, the ladder is the mastery tier (Balatro stickers): eli10 →
one-pager → deep dive, each stamped on the collection grid, with the quiz as
the gate to "mastered". Unseen nodes are `?` slots.

### The engine (Dungeon Crawler Carl)

- **Actions are the raw material.** PR1 has four (open, read a rung, skip,
  complete). Planned additions, all logged as typed events: pass a quiz,
  write a one-line takeaway, add a seed (PR3 capture), save for the child
  (PR3), discuss with the other player, read a suggested book, start a
  second field. The event log is the single input to every reward.
- **Hidden achievements** fire on specific, sometimes absurd behavior
  ("three Stoics before 6 am → *Dawn Ascetic*"). The nightly pass reads the
  week's events + the learner's history and grants at most a few; a base
  rule set covers the obvious milestones deterministically.
- **Combination beats raw power.** Cross-field discipline mixes are the
  source of rare wildcard classes.

### Persona (pick one at character creation)

1. **The obsessive cartographer** — a fussy archivist who has spent forever
   charting the field and cannot finish alone; your finds fill its map. It
   is thrilled by rare finds, complains about half-documented entries,
   grumbles at unexplored regions. Humor points at its obsessions and at the
   material, never at you. Loot = *expedition supplies* it sends for good
   finds. (Blathers in Animal Crossing.)
2. **The protégé** — a naive entity (young AI, apprentice creature) you are
   teaching; its skill tree is what you've taught it. It misapplies concepts
   in funny ways and gets things right only when you did. Flips the
   positioning (you are the expert being watched) and uses the protégé
   effect (Betty's Brain). Loot = *gifts* it brings back from adventures
   using what you taught it.

### Classes

- Offers arrive at total-level gates the learner can see coming; contents
  are built from what they actually did, and an offer waits if there is not
  enough signal yet.
- Three options: two reflecting the learner's pattern, one rare wildcard
  unlocked by a hidden achievement. Never mid-lesson: an offer queues and is
  revealed on the next map screen, like loot; soft deadline with a default.
- A class = **domain affinity** (quantitative / historical / creative …) ×
  **engagement style** (scouts widely / goes deep / connects / questions),
  e.g. "Quantitative Tinkerer", "Historical Skeptic". Later gates offer
  specializations.
- Changes: title and look (avatar, map styling, frames); persona treatment
  (nicknames, which expeditions/quests it sends); a suggestion tilt plus
  class-only side quests; one perk that nudges a good habit (Scout sees
  further past the fog, Scholar earns bonus mastery from reviews). No
  learning-style matching — vary emphasis and context, not format.
- Titles and class history are permanent on the profile; effects respec at
  the next tier, or early with a rare item.

### Delivery order

- **PR-A — speed.** Preload all one-pagers and their quizzes on map
  creation (Sonnet, no judge), one "map is ready" email (push
  notifications deferred: they need a service worker, VAPID keys and an
  installed app on iOS), node page shows the one-pager instantly.
- **PR-B — visuals.** Diagram / side-by-side / map blocks in rungs
  (model-drawn, labeled) and verified real images.
- **PR-C — game foundation.** Players and per-player progress, the event
  log, quizzes, node tiers, branch/field/discipline levels, the map as a
  skill tree with fog, the collection grid. Persona choice and voice.
- **PR-D — engine.** Nightly achievement pass, class offers, loot, the
  sprite.
- Then PR2 (weekly frontier note) and PR3 (save for the child, capture),
  both re-based on the event log.

### Quizzes, loot, sharing (settled 2026-10-19)

- **Quiz:** drafted with the one-pager during preload (one extra call per
  node), three questions, all correct for the stamp, retry freely, no cost
  on failure. Levels never drop.
- **Loot lands on achievements, not sessions.** There is no "session";
  every achievement carries a loot box, queued and revealed on the next map
  screen (never mid-lesson). Contents: cosmetics (frames, map styles, sprite
  gear) plus a few functional items — respec tokens, fog-reveals, and
  early access to a **rare node** (a node the draft marks rare; its blurb
  and one-pager open before its neighbors do).
- **Sharing:** between the household's players only (each sees the other's
  character and achievements). No public profile; everything stays behind
  Cloudflare Access.

### Sprite: decision and workflow

**Decided (owner, 2026-10-19):** layered parts composed in code. The
proof is `docs/atlas-sprite-lab.html` (also published as a private
artifact): 12 hand-placed 16×20 grids in six slots compose into 1,728
characters with a two-frame idle. The owner's verdict: a good start,
light on detail. Style still open between 16-bit RPG and chunkier; the
sprite itself is PR-D work, but the spec below lets art start any time.

Workflow for producing and refining the parts:

1. **Fix the spec before any art.** Canvas `64×64` (updated 2026-11-07 to
   match the sprites session's approved base; was 32×40 — and 16×20 is too
   light for a readable face and hands), one indexed palette of ≤32 colors, one
   front-facing anchor pose with the arms slightly off the body so held
   items never overlap the torso. Write down the layer order (aura-back,
   cape, body, outfit, hair, item, aura-front) and the **anchor pixels**
   every part must respect: head-top row, shoulder row, left and right
   hand pixel, foot row, and a separate **held-item grip point** 6px
   screen-left of the left hand on the same row — item layers paint the
   hand-to-grip extension themselves, so the bare body never covers the
   grip pixel. Hair may paint one row above the head-top row. The base is
   a 3/4 front view facing viewer-left, left arm forward at waist height.
   Authoritative 64×64 values (from atlas-sprites `base_body_v1.png`,
   2026-11-07): headTopRow 4, shoulderRow 29, leftHand (23,34),
   grip (17,34), rightHand (37,42), footRow 58.
   Animations: idle 2 frames, celebrate 4, per layer.
2. **Draw the base body first.** It defines the silhouette and the
   anchors; export it as a template PNG with the anchor pixels marked in a
   reserved color. Every other part is drawn on a copy of that template.
3. **Produce parts.** Three sources, all ending in the same format:
   Aseprite by hand (the standard pixel tool; fastest for fixes);
   Midjourney for candidates from the parts-sheet prompt, then cleaned up
   in Aseprite — snap to the grid, re-index to the palette, align to the
   anchors (Midjourney never holds a grid, so the cleanup is the real
   work); Claude for grid-as-code parts like the lab, which is good for
   quick variants and bad for faces.
4. **Store parts as data, not code.** `apps/web/public/sprite/<style>/
   <slot>/<id>-<anim>-<frame>.png` with transparent background plus a
   `manifest.json` (slot, z-order, anchor offsets, palette-swap groups for
   skin and hair, which achievement or class grants it). The runtime
   composes on a canvas exactly as the lab does, with palette swaps via
   indexed colors.
5. **Validate every part mechanically.** A script checks size, that every
   color is in the palette, that the anchor pixels are untouched, and
   that no part paints outside its slot's allowed region. Size and palette
   hold on every frame; the geometry checks (anchors, regions, grip) hold
   on frame 0 of each animation, the anchor pose. This is what
   lets a Midjourney-derived part and a hand-drawn part coexist.
6. **Refine on contact sheets.** Render 50 random combinations plus a
   fixed "golden" set, check for clipping between layers, color clashes
   and readability at 1× and 3×, fix per part, re-render. The golden set
   becomes a regression snapshot.
7. **Animate last.** Same frame count per slot per animation; a part that
   lacks an animation falls back to its idle frame, so animations can land
   one slot at a time.

### Open questions

- **Sprite style** (16-bit RPG vs. chunky) and which parts sheet to
  commission first. Everything else is decided.

## Remaining work

### PR-A — preloaded one-pagers and quizzes (shipped, #99)

Goal: after "Start a map", the owner gets one email when every one-pager
(and its quiz) is ready, and from then on every node opens instantly.
Eli10 and deep dive stay on demand.

- **Models.** `atlasModels()` gains `onepager: ATLAS_MODEL_ONEPAGER ??
  "claude-sonnet-5"`. A one-pager is always written on that model and is
  never judged, whatever triggered it (preload or the node page); deep
  dives keep `writer` + judge, eli10 keeps `writer`, no judge. `ensureRung`
  picks the model and the judge flag from `level`, so the route and the
  preload share one path.
- **Quiz in the same call.** For `onepager`, `RungDraftSchema` adds
  `quiz: 3 × { question, choices[4], answer: 0–3, why }` (choices
  distinct, `why` ≤ 240 chars, one sentence). `validateQuiz` lints it and
  rides the existing one-repair-pass; a broken quiz after repair fails the
  rung like a broken body does. Stored as `atlas_rungs.quiz_json`
  (nullable text, **migration 0014**). PR-C builds the answering UI and
  the mastery stamp; PR-A only drafts and stores.
- **`lib/atlas/preload.ts`** — `preloadMap(db, mapId, { shard, shards,
  llm, fetchImpl, send, log })`:
  1. nodes of the map ordered by id, keep those with `id % shards ===
     shard`, skipping branch nodes if branches have no rungs (they do: a
     branch is a node like any other — keep them in);
  2. for each: if the one-pager is `drafting` and not stale, skip; else
     `ensureRung(onepager)` (ready rows are a no-op);
  3. for each ready one-pager with `quiz_json` null (the live Philosophy
     map): one quiz-only call, `buildQuizPrompt(context, onepagerMd)` →
     `QuizSchema`, store. This is the backfill for maps drafted before
     PR-A;
  4. when this shard is done: if no rung of the map is still `drafting`
     and every node has a ready-or-failed one-pager, atomically claim the
     notification: `update atlas_maps set notified_at = now where id = ?
     and notified_at is null` — the shard whose update returns a row sends
     the email, so two shards finishing together cannot send twice.
  `callClaude` is `spawnSync`, so one process is serial; the web process
  spawns `ATLAS_PRELOAD_WORKERS` (default 3) detached shards. At ~30–45 s
  per one-pager on Sonnet without the judge, a 45-node map lands in
  roughly 10–15 min with three workers, 30–45 min with one.
- **Map status.** The map flips to `ready` after the outline exactly as
  today (browsable fog within ~2 min); preload progress is derived from
  rung rows, no new status enum. New column `atlas_maps.notified_at`
  (migration 0014). `draftMap` spawns the shards as its last step; the
  `POST /api/atlas/maps/[id]/preload` route re-spawns them by hand (the
  "Prepare the rest" button, and the backfill for existing maps). Rung
  reaping is unchanged: each rung row is marked `drafting` only when its
  turn comes, so `RUNG_STALE_MS` still describes one rung.
- **`lib/atlas/email.ts`** — `renderMapReadyEmail({ map, branchCount,
  nodeCount, readyCount, failedCount, starts, baseUrl })` → `{ subject:
  "Atlas · <map> is ready", html }`: blurb, counts, three suggested first
  nodes (first unvisited child of the first three branches, each with
  its hook) linking to `/atlas/<map>/<node>`, and one link to the map.
  Minimal inline styles, max-width 640px, `mdToHtml` for the blurb.
  `sendEmail` from `lib/email.ts`; `EMAIL_DRY_RUN=true` logs instead.
  The web process spawns the shards with its own env, so
  `com.sprout.web.plist` must carry `RESEND_API_KEY`, `DIGEST_FROM`,
  `DIGEST_TO` and `SPROUT_BASE_URL` (copy from the digest plist) or the
  ready mail is a dry-run line in `/tmp/sprout-web.log`.
- **`scripts/atlas.ts preload --map <id> [--shard k --shards n]`**;
  README jobs-table row. `rung` is unchanged.
- **UI.** `/atlas/[mapId]`: a "Preparing · 12 / 43 one-pagers" line under
  the title while any one-pager is missing or drafting, polling every 5 s
  as it does for a drafting map; a "Prepare the rest" button when some
  are failed or missing and nothing is drafting. `/atlas/[mapId]/[nodeId]`:
  when the one-pager is neither ready nor drafting, POST it automatically
  on mount (today it waits for a click); the status line reads "Writing
  this page… (about a minute)" instead of the generic drafting text.
  `/atlas` cards show "ready · 43 pages" vs "preparing · 12 / 43".
- **Tests.** `rungs.test.ts`: a one-pager uses the onepager model and
  makes no judge call; the quiz is validated and stored; a bad quiz
  triggers the repair pass. `preload.test.ts` over the in-memory DB with a
  canned llm and a capturing `send`: shards partition the nodes exactly
  once; a second run drafts nothing; quiz backfill fills only null rows;
  two shards finishing "together" produce one email; a map with a failed
  one-pager still notifies and the email says so. `email.test.ts`: subject,
  three start links, map link.
- **Verify.** Locally: `EMAIL_DRY_RUN=true pnpm --filter web run job:atlas
  preload --map 1` logs each rung and ends with `[email dry-run] subject:
  Atlas · Philosophy is ready`; a second run logs only skips. On the mini:
  fill the web plist env, `launchctl kickstart -k`, press "Prepare the
  rest" on the Philosophy map, watch `select level,status,count(*) from
  atlas_rungs group by 1,2`, check the inbox.

### PR-B — visuals in rungs (built with this spec, ~1,200 LOC; migration 0016)

Goal: one-pagers and deep dives can carry model-drawn diagrams,
side-by-sides and maps (labeled as model-drawn) and verified real images
from Wikimedia Commons — never generated art, nothing shown unverified,
rejects stored with a reason. Three design calls shape everything else:
(1) the model never draws pixels or markup — a "model-drawn" visual is a
small typed JSON spec code renders to SVG (model markup through
`dangerouslySetInnerHTML` is an XSS hole); (2) visuals never fail a rung —
a quiz broken after repair fails the rung (it is PR-C's mastery gate), a
visual broken after repair is dropped and the page ships bare; (3) image
relevance is grounded in the node's verified Wikipedia reading when one
exists — the model proposes a *query*, never an exact Commons file title
(it would hallucinate them).

- **Visual kinds** (`lib/atlas/visuals.ts`, zod `VisualSchema`
  discriminated on `kind`; every visual has `slug` (`[a-z0-9-]{1,40}`),
  `title` ≤ 80, `caption` ≤ 200, and a backfill-only `after_heading`):
  `sidebyside` (2–3 columns × 2–6 rows, headers, optional `row_labels`,
  cells ≤ 120 chars — rival positions); `diagram` (≤ 9 nodes, ≤ 12
  directed edges with optional labels; code lays out layered left→right by
  longest path, a cycle degrades to insertion order — structure, who
  taught whom); `geomap` (≤ 8 places `{label, lat, lon}` plotted on the
  committed public-domain Natural Earth 110m land outline,
  `worldOutline.ts`, equirectangular `x = lon + 180, y = 90 − lat`; the
  viewBox is the places' bounding box plus padding at a held aspect).
- **Block format.** A visual or image is placed by a marker alone on its
  own line — `[[visual:slug]]` / `[[image:slug]]` — the one exception to
  the markdown subset. The stored body is never rewritten at render time:
  a marker with no matching stored visual / verified image renders
  nothing, which is how a rejected image degrades. `mdToHtml` is untouched;
  `stripVisualMarkers` serves anything that feeds it directly (emails).
  `wordCount` ignores marker lines.
- **Validation.** `validateVisuals(level, body, visuals, images)` rides the
  existing one-repair-pass: markers well-formed and alone on their line,
  per-level caps (onepager ≤ 1 visual + ≤ 1 image, deepdive ≤ 3 + ≤ 2,
  eli10 none), slugs distinct, marker ↔ spec agreement exactly once each
  way, sidebyside row agreement, diagram edge references, geomap
  coordinate ranges (zod). Fatal problems (body, quiz) still fail the rung
  after repair; visual problems surviving repair drop the visuals
  (markers stripped, `visuals_json` `"[]"`) and the rung lands `ready`.
- **Prompts.** `buildRungPrompt` gains `VISUAL_RULES` and `IMAGE_RULES`
  blocks for onepager and deepdive (the three shapes, the markers, and the
  brake: *an empty list is a fine answer and usually the right one*);
  eli10 is unchanged. `RungDraftSchema` adds `visuals` and `images` — the
  same single call, no extra latency in preload.
- **Image verification** (`lib/atlas/verifyImages.ts` — deterministic,
  keyless, injectable fetch, mirroring `verify.ts`). Proposal
  `{slug, query, caption, why}`. Per proposal: (1) the verified `wikipedia`
  reading's media list (`/api/rest_v1/page/media-list/`), bitmaps only,
  interface junk filtered, ranked by `titleSimilarity(query, filename)`
  (and caption when present); (2) else Commons full-text search
  (`list=search`, ns 6), filename-only ranking (the snippet echoes the
  query by construction); (3) `imageinfo` for the winner: original URL,
  640px thumb, dimensions, Artist + LicenseShortName (HTML-stripped).
  Reject reasons stored: no candidates, best match below threshold (named,
  with score), not found, too small (< 400px a side), fetch failed,
  duplicate. `IMAGE_THRESHOLD = 0.3` — lower than the readings' 0.5–0.6
  because Commons filenames carry museum/collection noise tokens; tune
  from the rejected rows.
- **Migration 0016** (renumbered from 0015 when PR-C reached `main`
  first). `atlas_rungs.visuals_json` (nullable text; `"[]"` means "asked,
  none wanted" — the backfill only re-asks while null, eli10 stays null).
  New table `atlas_images`: slug, query, caption, why,
  status verified/rejected, file_title, verified_via
  (article_media/commons_search), url, thumb_url, desc_url, author,
  license, width, height, reject_reason, proposed_by
  (onepager/deepdive/backfill), position. Dedupe in code (by slug per
  node, by file title per node), no unique index — rejects reuse slugs.
- **Backfill** for the live Philosophy map, inside `preloadMap` exactly
  like the quiz backfill: one visuals-only call per ready one-pager with
  `visuals_json` null (`buildVisualsPrompt`), each proposal anchored by
  `after_heading` (the exact `###` text); code inserts the marker after
  the matched heading (unmatched → end of body) — the prose is never
  rewritten. Failure leaves null for the next run. Runs under `preload`
  and the "Prepare the rest" button; no new subcommand.
- **UI.** `GET /api/atlas/nodes/[id]` adds verified `images`; rung rows
  carry `visualsJson`. `components/atlas/RungBody` splits the body on
  markers and interleaves `Markdown` with `AtlasVisual` (SVG renderers per
  kind in a figure with title, caption and a **model-drawn** chip) and
  `AtlasImage` (hotlinked Commons thumb, caption, "Artist · License ·
  Wikimedia Commons" linking the description page). "Regenerate" already
  refreshes visuals via `force`. A `vitest.config.mts` (alias + JSX) lets
  the components be tested with `renderToStaticMarkup`.
- **Tests.** `visuals.test.ts` (schemas, validateVisuals, segmentBody,
  stripVisualMarkers, insertMarkers); `verifyImages.test.ts` (canned
  fetch: media-list first, search fallback, threshold/size/missing/dupe/
  network rejects); `rungs.test.ts` (visuals stored with markers, image
  verified via article media, rejected image stored and never shown,
  repair pass, drop-not-fail, eli10 marker-free, prompt coverage);
  `preload.test.ts` (backfill fills only null rows, anchors markers,
  stores `"[]"`, idempotent second run); `RungBody.test.tsx` (render,
  dangling markers dropped, malformed JSON survived).
- **Verify.** Locally: `pnpm --filter web run job:atlas rung --node <id>
  --level onepager --force` on a geography-anchored node, open the node,
  see the visual with its chip and the image with attribution. On the
  mini after merge: deploy as usual, "Prepare the rest" on Philosophy,
  watch `select count(*) from atlas_rungs where visuals_json is not null`
  grow, and read the rejected-images query under Operations.

### PR-C — game foundation (built on `claude/atlas-game`; migration 0015)

Goal: shared maps, separate characters. Every action lands in a typed,
append-only event log that every reward derives from; a node is mastered by
reading plus its quiz; branches/fields/disciplines level and never drop; the
map renders as a skill tree with fog (no hard locks) and a collection grid;
a persona chosen at character creation speaks in hand-written lines.

- **Players (migration 0015).** `atlas_players`: `email` (unique), `name`,
  `persona` (`"cartographer" | "protege"`). Resolved per request from
  `getAuthenticatedEmail` (`lib/auth.ts`) — Access already names the person,
  so there is no login UI and no switcher; `service-token` / null get a
  read-only view (no events, no progress). `/atlas` without a character
  shows the creator (name, the two personas as cards, and a look: body,
  hair, skin tone, hair color from the rendered manifest's base parts and
  swapGroups, with a live preview); `POST /api/atlas/players` takes the
  optional `look {sprite, tones}` — base parts only, validated before the
  insert. The **first** character created inherits pre-player
  progress as events in the same transaction (`visitedAt` → `open_node`,
  `readAt` → `read_rung`, backdated, `data: {imported: true}`); the second
  starts fresh. Import runs only when the table was empty — idempotent.
- **Events (migration 0015).** `atlas_events`: `playerId`, `verb` **TEXT,
  no enum** — new verbs are data, not code — nullable `mapId`/`nodeId` (set
  null on delete), `data` JSON, `createdAt`; indexes `(playerId, createdAt)`
  and `(verb)`. `lib/atlas/events.ts`: `logEvent()` + a `KNOWN_VERBS`
  reference const. PR-C verbs: `create_character`, `choose_persona`,
  `open_node`, `read_rung` (`data.level`), `pass_quiz`, `fail_quiz`
  (`data.score`, `data.answers` — raw material for PR-D), `skip_branch`,
  `unskip_branch`. Append-only; no reader switches exhaustively on a verb.
  The legacy node/rung columns keep being written — the picker and PR2 read
  them as the shared "atlas memory" — but per-player UI derives from events
  only. Skips stay **shared** (they prune the map, they are not progress);
  who skipped is logged.
- **Disciplines (migration 0015).** `atlas_nodes.discipline` (reasoning,
  evidence, language, systems, creativity; nullable). Draft-time: the
  outline and children calls each tag their nodes (`disciplineRules()` in
  the prompts). Backfill: `scripts/atlas.ts disciplines --map <id>` — one
  classification call per branch, select-don't-generate; an assignment whose
  title matches no node is reported, never applied. Untagged nodes count
  toward branch/field levels but no discipline.
- **Game math — `lib/atlas/game.ts`, pure.** Tier per node per player:
  unseen → seen (`open_node`) → stamps per `read_rung` level → mastered
  (`pass_quiz`). Stamp XP, once per node: eli10 10, onepager 20, deepdive
  30, quiz 40 (100/node). Branch level 1–99: `1 + floor(98·sqrt(xp/maxXp))`
  over the branch node + children — fast early, 99 only at full mastery;
  monotone over an append-only log, so levels never drop. Field: sum of
  branch levels / 99×branches (+ `capeEarned`; rendering is PR-D).
  Disciplines (account-wide, across maps): same stamp XP per node's tag on
  an absolute curve, `xpForLevel(n) = 50·n·(n−1)`, capped 99; total level =
  sum of the five. All constants in one block in game.ts.
- **Quiz.** The node GET strips `quiz_json` (it carries the answers) and
  ships `{questions, choices}` only; `POST /api/atlas/nodes/[id]/quiz`
  grades server-side, logs pass/fail, returns per-question correctness and
  the `why` explanations **only on a pass**. Retry freely, no cost; a pass
  is permanent. UI under the one-pager body: three questions, Check button,
  stamp + persona line on pass. Folds in the PR-A gap: the map page's
  preload button also appears as "Prepare quizzes (n missing)" when every
  one-pager is ready but some `quiz_json` is null.
- **Map page = skill tree with fog + collection grid.** Map GET gains
  `player`, `progress` (tiers, revealed set, branch levels, field,
  disciplines, total level), `greeting` (persona line, stable per day) and
  `quizlessCount`. Fog is a render rule derived from events, never stored:
  branch titles always visible; a child is revealed once the player opened
  it, its branch, or any sibling; the rest are `?` entries, still clickable
  (opening reveals). Outline / Collection toggle; tier stamps (three dots +
  ★ ring when mastered); branch level chips; field total in the header.
  No character → today's shared view, no fog. DOM + Tailwind only; rung
  bodies and their renderer untouched (PR-B's surface).
- **Node page.** ★ on the one-pager tab when mastered; the quiz block;
  visit/read beacons and the skip route also log events when the request
  belongs to a character.
- **Persona — `lib/atlas/persona.ts`.** No model calls in PR-C: hand-written
  template lines per persona per moment (creation, map greeting with live
  counts, quiz pass, quiz fail), seeded pick so renders are stable and tests
  deterministic. Map greetings also name the map's own nodes — last touched,
  last mastered, and an unopened frontier node (`mapGreetingContext`) — so
  each topic gets its own line; a line whose context is missing drops out of
  the pick. On top of the templates, one model call per map
  (`lib/atlas/greetings.ts`, after the draft) writes ~6 lines per persona
  about the field itself, stored as `atlas_maps.greetings`; when present they
  take half the days and the progress-aware templates the rest. Family-friendly; humor at the material, never the learner.
  Switchable from `/atlas` (logged as `choose_persona`).
- **Routes.** `GET /api/atlas/me` (player + household summaries), `POST
  /api/atlas/players` (409 when the email has one), `PATCH
  /api/atlas/players/me`, `POST /api/atlas/nodes/[id]/quiz`; map and node
  GETs extended as above. Event-writing endpoints 401 without a character.
- **Tests.** Route logic lives in lib and is tested there: `game.test.ts`
  (tier folding, XP once per stamp, both curves monotone with exact
  endpoints, field totals, cross-map discipline pools, fog rules),
  `events.test.ts` (append + JSON payloads, unknown verbs, legacy import
  exact/backdated/once, one character per email, per-player separation,
  progress payloads), `quiz.test.ts` (parse/strip/grade, explanations only
  on pass, first-pass-wins state), `persona.test.ts` (every voice at every
  moment, deterministic), `disciplines.test.ts` (tagging by exact title,
  unknown titles ignored, second run makes no calls).
- **Verify.** Locally (`DEV_BYPASS_AUTH=true`): create a character on
  `/atlas`, open a fog `?` entry, read its one-pager, pass the quiz →
  stamps + branch chip move; for a second player set `DEV_BYPASS_AUTH=false`
  and curl with a `cf-access-authenticated-user-email` header. Run
  `disciplines --map 1` and spot-check tags. On the mini after merge:
  migrate, kickstart, first visit creates the owner's character and imports
  their progress; the second household email creates its own, fresh.

### PR-D — engine (spec agreed 2026-11-01)

Goal: the system starts noticing. Achievements are granted two ways — a small
deterministic base rule set that fires the moment an event earns it, and a
nightly model pass over the event log (headless `claude -p` via
`lib/stories/claudeCli.ts`, never qwen3) that grants at most two one-off
hidden achievements per player per run. Every achievement carries a loot box.
Boxes and class offers **queue** and are revealed on the next map screen,
never mid-lesson. Classes arrive at visible total-level gates and change
title, look, persona treatment and one habit perk — never a lock. The
character gets a face: layered sprite parts composed in code from
`apps/web/public/sprite/<style>/<slot>/` plus a `manifest.json`; real parts
are produced in the separate `atlas-sprites` repo, so PR-D builds against the
manifest format with committed placeholder parts and a golden-set
contact-sheet test.

- **Migration 0017** (atlas-core; nothing existing changes shape).
  `atlas_achievements`: `playerId`, `slug`, `title`, `flavor` (the persona-
  voiced line), `source` (`base`/`model`), `hidden` (0/1), `data` JSON
  (basis event ids; optional `wildcard` class id), `grantedAt`, `revealedAt`
  (null = queued for the next map screen); **unique (playerId, slug)** so
  grants are idempotent by construction. `atlas_items` (the loot, and the
  inventory): `playerId`, `achievementId` (set null on delete), `kind`
  **TEXT, no enum** — item kinds are data like verbs (`frame`, `map_style`,
  `sprite_part`, `respec_token`, `fog_reveal`, `rare_node_key`), `ref` (the
  frame/style/part id), `status` (`owned`/`consumed`), `consumedAt`.
  `atlas_class_offers`: `playerId`, `gateLevel`, `options` JSON (three:
  two pattern-derived, one wildcard or null), `status`
  (`queued`/`revealed`/`accepted`/`expired`), `choice`, `deadline`,
  `createdAt`, `decidedAt`; **unique (playerId, gateLevel)** — one offer
  per gate. A respec expires the accepted row and inserts a fresh `queued`
  row at the **current** total level (≥ the old gate, and gates only cross
  once, so the unique index holds; a second respec at the same level is
  refused until the level moves).
  `atlas_engine_runs` (the row is the job status): `kind` (`nightly`),
  `status` drafting/ready/failed, `error`, `windowStart`, `windowEnd`,
  `grantsCount`, `createdAt`. `atlas_players.loadout` (nullable JSON text:
  `{frame?, mapStyle?, sprite: {slot → partId}, tones?: {swapGroup →
  toneId}}` — tones since the creator PR; applied at compose time). `atlas_nodes.rare`
  (0/1 default 0; drafted maps mark rares later — a learning-engine
  follow-up — so the engine's first run backfills one seeded child per
  branch on maps that have none).
- **`lib/atlas/game/` (progression-engine)** — a new directory; PR-C's flat
  files stay put and keep their owners. New verbs appended to `KNOWN_VERBS`
  (reference only, verbs stay data): `grant_achievement`, `reveal_loot`,
  `offer_class`, `accept_class`, `use_item`, `reveal_node`, `equip`.
  - `achievements.ts` — `BASE_RULES`: ~12 hand-written deterministic rules
    over `(events, nodes)`: first open / first stamp / first mastery /
    5 and 15 masteries / first deep dive / a branch ≥ 50 / first cape (99) /
    a mastered node in all five disciplines / dawn reader (3 reads before
    06:00 local, hidden) / night owl (3 reads after 23:00, hidden) /
    comeback (pass a quiz after ≥ 3 fails on that node, hidden). A few
    hidden ones carry `wildcard` class ids. `checkBaseAchievements(db,
    playerId)` grants idempotently (insert-or-ignore on the unique index),
    rolls loot, logs `grant_achievement`; called after every event write and
    swept by the nightly run.
  - `loot.ts` — pools in one constants block: cosmetics (4 frames, 3 map
    styles, the manifest's grantable sprite parts) and functional items.
    `rollLoot(seed, owned)` is a pure seeded roll (hash of
    `playerId:slug`): one cosmetic the player does not own (pool exhausted →
    respec token) plus a 25% functional item (respec / fog-reveal /
    rare-node key, weighted 2/2/1); hidden achievements always add a
    functional item. Deterministic: same grant, same loot, testable.
    Loot from an unopened chest stays invisible and unusable — the
    inventory payload, `useItem` and the loadout count only items whose
    achievement has been revealed.
  - `classes.ts` — `CLASS_GATES = [10, 20, 35, 55, 80, 120, 160, 200]`
    (total level = sum of the five discipline levels, so 5 is the floor).
    A class = **affinity × style**: affinity from the top discipline by XP
    (reasoning → Analytic, evidence → Empirical, language → Lyrical,
    systems → Systemic, creativity → Inventive), style from behavior ratios
    over the whole log (Scout = breadth of branches opened, Scholar = deep-
    dive share of reads, Skeptic = quiz attempts per node read, Synthesist =
    share of active days touching ≥ 2 branches). Two options from the top
    two affinity/style pairings, the third from an unconsumed `wildcard`
    achievement or null. **Signal floor**: fewer than 25 events or fewer
    than 2 branches touched → no offer yet, re-checked on later events
    ("an offer waits"). Soft deadline 14 days after reveal; past it, the
    next map load accepts the first option, logged `{defaulted: true}`.
    Perk is data on the class def; PR-D wires **Scout's fog bonus only**
    (fog reveals one extra unrevealed child per touched branch); the other
    perks ship as inert data with their copy.
  - `engine.ts` — the nightly pass. Window = since the last `ready`
    nightly run (default 7 days); a by-hand `--player` / `--window-days`
    run is recorded as kind `adhoc` and never moves that watermark. A run
    `drafting` past 15 min is reaped `failed`; the retry guard is
    data-driven (a player with a model grant inside the window is skipped,
    the last ready nightly's own grants exempted by run id). Base-rule
    slugs are reserved — a model grant naming one is dropped. Per player: render compact event lines (id, verb,
    node title, branch, local time) + existing achievement slugs into one
    prompt → one `claudeCli` call on `atlasModels().writer`, zod
    `{grants: ≤2 × {slug, title, flavor, why, basisEventIds}}` with the
    one-repair pass; code verifies every basis id is a real event of that
    player inside the window and the slug is free — a grant failing either
    check is dropped, never repaired into. Prompt carries the persona rules
    (family-friendly, humor at the material never the learner). Grants
    store + roll loot exactly as base ones. The run row flips
    drafting → ready/failed.
  - `items.ts` — `useItem(db, playerId, itemId)`: respec token → the
    accepted offer expires and a fresh `queued` offer is built at the
    current total level; fog-reveal → `reveal_node` events on up to 3
    fogged nodes adjacent to recent activity; rare-node key →
    `reveal_node` on the nearest unrevealed `rare` node. Reveals are
    events, so fog stays a render rule derived from the log.
  - `hooks.ts` — `onEventsLogged(db, playerId)` = checkBaseAchievements +
    maybeCreateOffer; called from the visit, skip and quiz routes after
    they log.
  - `game.ts` (flat) gains two things only: `reveal_node` counts toward
    fog reveal, and `revealedNodeIds` takes an options arg for the Scout
    perk. `progress.ts` composes the new payloads.
- **Routes** (progression-engine). Map GET adds `pending` —
  `{achievements: [{id, slug, title, flavor, hidden, items: [{id, kind,
  ref}]}], offer: {id, gateLevel, options: [{classId, title, affinity,
  style, blurb, perk}], deadline, status} | null}` — plus `nextGate`
  `{level, at} | null` and the player's `class` + `loadout`. `POST
  /api/atlas/reveals` marks queued achievements + offer revealed (logs
  `reveal_loot` / `offer_class`). `POST /api/atlas/offers/[id]` `{choice}`
  accepts (logs `accept_class`; title history is permanent via events).
  `POST /api/atlas/items/[id]/use`. `PATCH /api/atlas/players/me` gains
  `loadout` (sprite parts and `tones`), validated against the RENDERED
  style's manifest (`spriteRules` in `lib/atlas/game/loadout.ts` — fs read
  of the manifest, cached per style) and owned items; per-group tone nulls
  clear. `GET /api/atlas/me` adds achievements, items, class and class
  history. Event-writing endpoints still 401 without a character.
- **Sprite** (skill-tree-ui). `public/sprite/<style>/<slot>/
  <id>-<anim>-<frame>.png` + `public/sprite/<style>/manifest.json`
  (styles today: `classic` placeholders, `atlas` real art — the rendered
  one is `RENDERED_SPRITE_STYLE`): canvas
  64×64 (since 2026-11-07; anchors are authoritative, measured from the
  atlas-sprites approved base `base_body_v1.png` — canonical copy at
  atlas-sprites/base/anchors_64.json), one indexed palette ≤ 32 colors, slots in z order aura-back <
  cape < body < outfit < hair < item < aura-front, each with its allowed
  region; anchors (head-top row, shoulder row, left/right hand pixel, foot
  row); per part: slot, animations (`idle` 2 frames, `celebrate` 4),
  palette-swap groups (skin, hair), `grantedBy` (null = always available,
  else an achievement or class id). ~8 committed placeholder parts
  generated by `scripts/sprite-placeholders.ts` (new devDependency
  `pngjs`; runtime never decodes PNGs in Node — the browser composes on a
  canvas). `components/atlas/sprite/`: the zod manifest schema, a pure
  RGBA compositor (z order, palette swaps, a part lacking an animation
  falls back to its idle frame) and a `SpriteCanvas` client component with
  the two-frame idle. Tests are the mechanical validation from the
  workflow: manifest schema; every committed part checked for size,
  palette membership, untouched anchor pixels and painting inside its
  slot's region; and a **golden-set contact sheet** — a fixed set of 6
  combinations composed and hashed against a committed snapshot
  (`UPDATE_SPRITE_GOLDEN=1` regenerates).
- **UI** (skill-tree-ui; the node page is untouched — nothing reveals
  mid-lesson). Map page: a chest banner when `pending` is non-empty →
  reveal modal (achievement title + flavor + loot, then the class offer
  card: three options, perk copy, soft-deadline note, the first option
  marked as the default), POSTing `/api/atlas/reveals` on open; persona
  frames the reveal in-voice (new `loot_reveal` / `class_offer` moments in
  `persona.ts` — granted to skill-tree-ui this run). Header gains the
  sprite (idle), class title, and "Total level N · next offer at G".
  Equipped frame and map style apply as data-driven accent treatments.
  `/atlas`: character card (sprite, class title, total level), the
  achievements gallery (hidden ones invisible until earned, then shown
  with their flavor), the inventory row with Use buttons, and a loadout
  picker over owned cosmetics.
- **`scripts/atlas.ts engine [--player <id>] [--window-days <n>]`** +
  `infra/launchd/com.sprout.atlas-engine.plist` (daily 04:30 — after the
  2:30 nightly pipeline's SQLite bursts, before the 5:00 stories run —
  logs to `/tmp/sprout-atlas-engine.log`, same PATH note as the stories
  plist);
  README jobs-table row. The first run backfills `atlas_nodes.rare` as
  above. No web-spawn route: the test fortnight runs it by hand.
- **Tests.** `achievements.test.ts` (every base rule fires exactly once,
  hidden flags, loot rolled deterministically, dedupe against owned
  cosmetics); `engine.test.ts` (canned llm: grants validated and stored,
  fake basis ids dropped, cap of 2, run row drafting → ready, window
  advances, idempotent re-run); `classes.test.ts` (affinity/style exact on
  fixture logs, one offer per gate, waits below the signal floor, accept /
  respec / deadline default); `items.test.ts` (each kind's semantics, the
  events logged, fog honors `reveal_node`); `game.test.ts` additions
  (reveal verb, Scout bonus); the sprite tests above.
- **Verify.** Locally (`DEV_BYPASS_AUTH=true`): master two nodes → chest
  on the next map screen with loot; `pnpm --filter web run job:atlas
  engine` on a seeded log grants ≤ 2 with persona flavor; seed events to
  cross gate 10 → offer queued, revealed on the map, accept → title, perk
  and sprite frame change. On the mini after merge: migrate, kickstart,
  `launchctl load -w` the engine plist, read
  `select slug,source,title from atlas_achievements` the next morning.

### PR2 — weekly frontier note (built with this spec, re-based on the event log)

One unvisited node a week, next to where the reader left off, pre-drafted
overnight and delivered as its own midweek email with the whole one-pager
inside. The table already exists (`atlas_frontier_picks`).

As built, the spec's direct state reads derive from the typed event log
instead (the spec predates PR-C/PR-D): "visited" and "where we left off"
are the union of every player's `open_node`/`deriveTiers` stamps, the
pick's opened status is an `open_node` event at or after the pick (the
visit route still stamps the legacy columns and `openedAt`, and they are
read only while no character exists), the email footer's visited count
comes from the same event-derived set, and the run logs a `frontier_note`
event per household player (`atlas_events.player_id` is NOT NULL, so none
without a character; `onEventsLogged` is not called — it is not a player
action). Other deviations from the text below: the "Save for the child"
link was omitted until PR3, which added it (the note has its four buttons); a failed deep
dive drops "Go deeper" instead of sinking the note (a failed one-pager
still aborts); a send that throws withdraws the pick row so a retry can
re-deliver the same node (a dry-run keeps it — "already delivered", as
Verify expects); `activeMapId` falls back to the oldest ready map when the
setting points at a missing or unready map; and `draftMap` now marks one
seeded rare child per branch at draft time (the engine backfill's seed, so
the two agree and the backfill skips those maps).

- **`lib/atlas/frontier.ts`** — `weekStartOf(now)` (ISO Monday),
  `activeMapId(db)` (setting `atlasActiveMapId` ?? oldest `ready` map),
  `currentPick(db, weekStart)` (latest row for the week),
  `runWeeklyFrontier(db, { llm, fetchImpl, send, now, force, log })`:
  1. no ready map → log, exit 0;
  2. a pick exists for this week and not `force` → "already delivered"
     (a stale claim — undelivered, one-pager not ready, past the staleness
     window — is withdrawn and reclaimed instead of blocking the week);
  3. `pickFrontierNode(nodes, { pickedIds: all prior pick nodeIds })`
     (`picker.ts` already orders child → sibling → next-branch → fallback);
     null → "map complete";
  4. claim the week: insert the pick row with `attempt: 0`
     (`ON CONFLICT DO NOTHING` against the unique `(week_start, attempt)`
     index — losing the race means another run has the week; `--force`
     claims `max(attempt)+1` atomically, so forced re-sends are numbered).
     Claiming before drafting keeps the race window to a few statements —
     the losing run never drafts. The claim is withdrawn (row deleted) if
     the one-pager fails, drafting throws, or the send throws; a dry-run
     send keeps it. UI surfaces gate on the pick's ready flags while the
     rungs draft;
  5. `ensureRung(onepager)` then `ensureRung(deepdive)` so "Go deeper"
     lands on a ready page (never auto-generate from a GET);
  6. deliver per `atlasDelivery`.
- **`lib/atlas/email.ts`** — `renderFrontierEmail({ childName, map, branch,
  node, rung, readings, links, progress })` → `{ subject: "Atlas · <node>",
  html }`. Eyebrow "This week in Atlas · <map> › <branch>", h1, bold hook,
  `mdToHtml(stripVisualMarkers(bodyMd))` (PR-B markers never reach an
  email; `stripVisualMarkers` from `lib/atlas/visuals`), "Read next" from
  verified readings only, four plain `<a>` buttons, footer
  "<visited>/<total> visited". Minimal inline styles, max-width 640px.
- **Email links** (GET pages behind Cloudflare Access, base `SPROUT_BASE_URL`):
  Open → `/atlas/<map>/<node>?from=note` (the visit beacon already stamps
  `openedAt` on the pick); Go deeper → `?rung=deepdive&from=note`; Save for
  the child → `?action=save&from=note` (PR3 panel; omit the link until then);
  Skip this branch → `?action=skip&from=note` (the confirm bar already
  pre-opens on this param).
- **Settings** (`lib/settings.ts` whitelist): `atlasActiveMapId:
  z.number().int().nullable()` default null; `atlasDelivery:
  z.enum(["email","digest","app"])` default `"email"`. `digest` = prepend a
  "This week in Atlas" section in `lib/digest.ts` `runWeeklyDigest` (~15
  lines, optional); `app` = cards only.
- **`scripts/atlas.ts note [--force]`** subcommand; `infra/launchd/
  com.sprout.atlas.plist` cloned from `com.sprout.stories.plist` (PATH must
  include `~/.local/bin`) plus the digest plist's `RESEND_API_KEY`,
  `DIGEST_FROM`, `DIGEST_TO`, and `SPROUT_BASE_URL`; `StartCalendarInterval`
  Weekday 3, 06:30; logs `/tmp/sprout-atlas.log`. README jobs-table row.
  Also add the one-line `import "./env"` to `scripts/weekly-digest.ts`,
  which the other scripts have and it lacks.
- **Routes:** `GET /api/atlas/frontier` (current pick + node + readiness),
  `POST /api/atlas/frontier/run { force? }` (spawns `note`; the manual "send
  this week's note" button for the test fortnight), `PATCH /api/atlas/maps/[id]
  { active: true }`.
- **UI:** frontier card at the top of `/atlas` and a ~25-line server-side
  card on `(app)/home/page.tsx`.
- **Tests:** `frontier.test.ts` over the in-memory migrated DB with a canned
  llm and a capturing `send`: pick row written, both rungs ready, four links
  in the HTML, idempotent second run, `app` delivery sends nothing,
  `--force` never repeats a node.
- **Verify:** `EMAIL_DRY_RUN=true pnpm --filter web run job:atlas note` logs
  the pick reason and `[email dry-run] subject: Atlas · …`; a second run says
  already delivered; on the mini fill the plist, `launchctl load -w`,
  `launchctl start com.sprout.atlas`, check the inbox.

### PR3 — Save for the child, kid version, capture (built with this spec)

Tables already exist (`atlas_bookmarks`, `atlas_seeds`).

As built (the spec predates PR-C/PR-D): saves and captures are typed events —
the bookmark POST logs `save_for_child` and the seed POST logs `add_seed`
when the request resolves to a character (the routes do not 401 without one:
bookmarks and seeds are household data, not per-player progress). Other
deviations: a link seed's `web` reading takes the seed text minus the URL as
its title (a bare URL would never match the page title), falling back to the
proposed node title; an attach whose title normalizes to an existing node's
is dismissed as already-on-the-map; a placement failure (model error, bad
`parentId`) leaves that seed pending and never sinks `note` or `draft-map`
(placement runs in a try/catch); the frontier's seed preference covers any
unvisited, never-picked seed node, not only one attached that run; and the
rare-at-draft-time follow-up PR3 was to carry had already landed with PR2
(`draftMap` marks one seeded rare child per branch; the engine's
maps-with-none backfill is unchanged). Known gap: a kid draft that dies
silently shows `drafting` until "Try again" — a reaper needs a started-at
column (schema change, not scheduled).

- **`lib/atlas/kid.ts`** — `generateKidVersion(db, bookmarkId, deps)`:
  read `children.name` and `ageInMonths(dob)` (never hardcode a name — code
  elsewhere still says "Jun" in places); `ageBand(months)` from
  `lib/skills/storyText.ts` supplies the `language` guidance; include
  `NONFICTION_FLOOR` from `lib/stories/lanes.ts`. Budgets for `kid_md` by
  band: <18 mo 60 words, <30 90, <48 130, else 180; `today` ≤ 40 words.
  Prompt: re-explain THIS NODE (source of truth: the one-pager) for <name>,
  <formatAge>, as words a parent would say aloud; include the parent's note;
  then ONE question or tiny activity for today using ordinary things at
  home. Validate budgets + Latin script; store `kidMd`, `kidToday`,
  `kidAgeMonths`, flip `kidStatus`. `storyTopicForBookmark(node, bookmark)`
  returns the topic a later "Make it a story" button would POST to
  `/api/stories/express`; mark it `// HOOK(atlas-story)` and render the
  button disabled.
- **`lib/atlas/seeds.ts`** — `detectSeedKind(text)` (url / title / idea),
  `placePendingSeeds(db, mapId, deps)`: one call per pending seed given the
  map's node titles → `{ action: "attach" | "new_map" | "dismiss",
  parentId?, title?, blurb?, kind?, reason }`; attach = insert a child node
  with `seedId`, mark the seed `attached`; a URL seed also proposes a `web`
  reading verified by `verifyReadings`. Hook into `scripts/atlas.ts note`
  (before the pick; a freshly attached seed wins the week with reason
  `seed`) and into `draft-map`.
- **Routes:** `GET/POST /api/atlas/bookmarks` (`{ nodeId, note ≤600?,
  targetAgeYears 1–25? | null }` → 201 + spawn `kid`), `PATCH/DELETE
  /api/atlas/bookmarks/[id]` (`{ note?, targetAgeYears?, regenerateKid? }`),
  `GET/POST /api/atlas/seeds` (`{ text 2–500 }`), `DELETE /api/atlas/seeds/[id]`,
  and `scripts/atlas.ts kid --bookmark <id>`.
- **UI:** Save panel on the node page (pre-opened by `?action=save`),
  `/atlas/bookmarks` (note, target age, kid version with drafting state,
  disabled "Make it a story"), "Add to Atlas" box + pending count on `/atlas`,
  bookmark icon on the map outline. Optional drive-by: replace the hardcoded
  "Jun" copy in `(app)/premises/page.tsx` with `child.name` (leave the
  `why_for_jun` column alone).
- **Tests:** `kid.test.ts` budgets by band + Latin-script check;
  `seeds.test.ts` kind detection, placement validation, URL seed → verified
  reading; `storyTopicForBookmark`.

### PR-E — anticipatory generation (eli10 at creation, likely-next prefetch) (built with this spec)

Owner-approved 2026-11-06. Supersedes the PR-A line "eli10 keeps `writer`, no
judge" and the 2026-10-19 "Eli10 and deep dive stay on demand" decision (both
left above as history).

- **Eli10 at map creation.** `atlasModels()` gains `eli10:
  ATLAS_MODEL_ELI10 ?? claude-sonnet-5`. Deviation from PR-A: the bulk
  preload now pays for the fast model on eli10 too, and it is **never
  judged** (the judge only runs for `deepdive`). `ensureRung` picks the model
  per level: onepager → `models.onepager`, eli10 → `models.eli10`, deepdive →
  `models.writer`.
- **`preloadMap`** drafts, per shard, all one-pagers first (the default rung
  lands fastest), then all eli10s. Same skip rule: a fresh `drafting` row is
  another run's claim. An eli10 is written from its one-pager, so a node whose
  one-pager is not `ready` at that point (just failed, or claimed elsewhere)
  is skipped rather than letting `ensureRung` redraft it. **Backfill:** running
  preload over a map with ready one-pagers drafts only the missing eli10s
  (`ensureRung` no-ops on ready rows). Quiz and visuals backfills stay
  one-pager-only.
- **Ready email waits for both levels.** The map counts as done when no rung
  is drafting and every node has a ready-or-failed one-pager AND a
  ready-or-failed eli10 (a node whose one-pager failed has no eli10 to wait
  for). `readyCount` in the email stays one-pager-based; `email.ts` is
  unchanged. Progress counts both levels.
- **Likely-next prefetch** (`lib/atlas/prefetch.ts`). On a node visit the
  visit route calls `runner.spawnNodePrefetch(nodeId)` → detached
  `job:atlas prefetch --node <id>` → `prefetchFromNode`, which takes
  `prefetchTargets` (the picker's `frontierCandidates` from the visited node:
  child → sibling → next-branch, visited/skipped excluded, first
  `PREFETCH_COUNT = 3`) and drafts each target's missing one-pager then
  eli10. **Deep dives are never prefetched** (owner's call): they stay
  strictly on demand. Generation follows the reader's clicks; there is no
  crawl-everything job.
- **The drafting row is the claim.** Ready and fresh-`drafting` rungs are
  skipped, so rapid clicks and overlapping prefetch/preload runs skip each
  other's work; a stale `drafting` row (10 min) is redrafted, reaping
  unchanged. The check-then-mark is not atomic, so a sub-millisecond photo
  finish between two detached runs can still collide (the unique index makes
  the loser throw); prefetch wraps each target in a try/catch so a collision
  never sinks the rest of the run. An atomic claim
  (`INSERT … ON CONFLICT … WHERE status != 'drafting'`) is a follow-up.
- **The prefetch also fills the visited node's own missing eli10** (a click
  job drafted only the one-pager, or the map predates eli10-at-creation) —
  the reader is on that page. Its one-pager stays the node page's own job.
- **Any run can send the ready email.** The completion check + the atomic
  `notified_at` claim live in `maybeNotifyMapReady` (preload.ts), called at
  the end of every run that can finish the map's last rung: preload shards,
  the prefetch, and the single-rung click job. Stale drafting rows do not
  hold the email back.
- **JSON repair fix.** `makeCliLlm` used to throw on malformed JSON before zod
  ran, so the repair pass never fired (prod map 1: roughly 1 in 6 Sonnet
  one-pagers died on "Bad control character in string literal" or "Expected
  double-quoted property name"). Now the CLI call and extraction are separate:
  a spawn/CLI failure still throws immediately and never spends the repair
  budget; bare control characters inside JSON strings are escaped
  deterministically first (free, not a repair); any remaining parse failure
  feeds the SAME single repair call as a zod failure ("was not valid JSON: …
  return the complete corrected JSON object only"). One repair per request,
  shared across both paths; a malformed repair output throws a clear
  final error naming both reasons.
- **Files:** `lib/atlas/{llm,rungs,preload,runner,prefetch,frontier}.ts`
  (frontier only exports `toFrontierNodes`), `scripts/atlas.ts` (`prefetch`
  subcommand; the `rung` job also runs the ready-email claim), the visit
  route (`nodes/[id]/visit` calls `spawnNodePrefetch` on a node open, not on
  rung-read beacons), `api/atlas/maps/route.ts` (+`eli10ReadyCount`,
  `+pendingPagesCount`), the map page and `/atlas` cards (progress over both
  levels, `X / 2N pages`; a node whose one-pager failed is settled, so a
  failure shows the "Prepare the rest" button, not "Preparing" forever),
  README jobs table. Tests: `llm.test.ts`, `prefetch.test.ts`, extended
  `preload.test.ts`.

### PR-M2 — participation tools for agents (spec 2026-12-12)

Pillars: **A** (discoveries), **C** (takeaways for the Annual), **E**
(eurekas from life). M1 (`docs/atlas-agents.md` §4) made the MCP connector
read-only, so a session in conversation only counted once the player tapped
through to the web. M2 adds five write tools next to the six read tools, so a
page read, a quiz passed or a detour charted in conversation counts the same
as on the web. No schema change and no migration.

- **Shared engine (`lib/atlas/actions.ts`, progression-engine).** The visit
  and quiz routes' write logic moves into `recordVisit(db, input)` and
  `submitQuiz(db, input)`; the routes and the agent both call them, so the
  rules live in one place. Both stamp the shared node/rung columns exactly as
  before, append the events, and call `onEventsLogged`. An optional
  `via: "agent"` lands in each event's `data`; web events stay untagged
  (absent `via` = web). The routes keep their web-only side effects (prefetch
  spawn, weekly-note stamp); the agent path spawns nothing.
- **New verbs (data, not code):** `takeaway` (`{ text, via }`) and `eureka`
  (`{ text, via }`, on a node or a branch node). No XP and no base
  achievement in M2: stamps stay the only XP source, so levels mean the same
  thing they did. The nightly model pass already sees every verb.
- **Tools** (all `readOnlyHint: false`, `destructiveHint: false`; each
  refuses politely and writes nothing without a character):

  | Tool | Writes | Idempotent |
  |---|---|---|
  | `atlas_mark_read(node, level="onepager")` | `open_node` if the player never opened the node, then `read_rung` — via `recordVisit`. Only a `ready` rung counts (same rule as the beacon) | Yes: a second call for the same node and level on the same local day writes nothing |
  | `atlas_quiz(node, answers=[])` | Nothing until `answers` has three entries; then `pass_quiz` / `fail_quiz` via `submitQuiz` | No (each graded attempt is an attempt, as on the web) |
  | `atlas_chart(question, from?)` | A pending `atlas_seeds` row + `add_seed` `{ seedId, kind, via, chartedBy, fromNodeId }`; the seed's `map_id` is the anchor's map | Yes: the same text already pending returns that seed |
  | `atlas_takeaway(node, text)` | `takeaway` | Yes: same node, same text |
  | `atlas_eureka(node, text)` | `eureka` | Yes: same node, same text, same day |

- **Quiz in conversation.** Stateless: the agent holds the player's picks
  and sends them back. `answers` of length k < 3 returns question k+1 (its
  text and four choices, "2 of 3") and writes nothing; length 3 grades on
  the server. The web's rules hold because it is the web's code: all three
  right to pass, retry freely with no cost and no cooldown, a pass is
  permanent. The response never carries the answer index, the `why`
  explanations, the player's own picks or the stored quiz: only `passed`,
  `score`, the missed question numbers on a miss (the web shows which were
  wrong too), the tier and the persona's line.
- **Discoveries (pillar A).** `atlas_chart` stores the question as a seed;
  **no LLM runs in the request**. The anchor is `from` (a node) or the
  player's last place. Placement stays `placePendingSeeds`: a seed whose
  `map_id` is set is placed only into that map, and the placement prompt is
  told where the player was ("prefer that branch when it fits"). The nightly
  `engine` job now also places anchored seeds (one call per seed, as in the
  weekly note), so a detour becomes land overnight instead of next
  Wednesday; web captures (no anchor) still wait for the weekly note. The
  placed node is "charted by" the player: derived from its seed's `add_seed`
  event, shown in `atlas_read`. A question whose title is already a node
  returns that node instead of a seed.
- **Reveals stay on the web.** A write's response carries `waitingOnTheWeb`
  as counts only (chests, a class offer, a level-up), never titles or loot;
  the quiz's question steps carry nothing at all (no reveals mid-lesson).
- **Server instructions** gain: log a read only for a page the player
  actually read in this conversation; ask before charting a discovery, and
  call `atlas_find` first; quiz one question at a time and never say the
  answer; offer a takeaway at a natural pause, in the player's own words.
- **Files:** `lib/atlas/actions.ts` (+test), `events.ts` (verbs), the visit
  and quiz routes (call `actions.ts`), `seeds.ts` (`captureSeed`, anchored
  placement), `scripts/atlas.ts` (engine places anchored seeds),
  `lib/atlas/agent/{tools,server}.ts` (+tests), `docs/atlas-agents.md`.
- **Tests:** one per invariant — quiz secrecy (no answer index, `why` or
  picks in any output), no reveal leaks (counts only, nothing during a
  quiz), idempotency (mark read, chart, takeaway, eureka), no-character
  refusal (zero rows written), `via: "agent"` on every agent event, and
  parity (the same read + quiz through `recordVisit`/`submitQuiz` as the
  web route calls them and through the agent leave identical tiers, branch
  levels and total level). `server.test.ts`: eleven tools, read tools
  `readOnlyHint`, write tools `readOnlyHint: false` / `destructiveHint:
  false`, `idempotentHint` where the table says so.

### M3–M5: what the live data changed (2026-12-14)

`docs/atlas-agents.md` §3 sketched M3–M5 before anyone looked at the live
DB. Three facts reshaped them, and the owner decided each one (2026-12-14):

| Fact (prod, 2026-12-14) | Decision |
|---|---|
| One player (the owner). The child is 19 months old. Zero "save for the child" bookmarks since PR3 shipped. | **M3 is parent → toddler.** Atlas makes things *for* the child: a bedtime book from a node, saves from conversation, and things the child noticed. Jigsaw dinners, co-op achievements and the kid's own sticker map wait until there is a second player and the child is about 4. |
| Only 67 of 300 nodes (22%) have a verified image. 32 one-pagers stored `visuals_json = '[]'`, so the visuals backfill will never re-ask them. | **Image backfill + fallback.** M4 opens with a one-off images-only backfill (same Commons verification). A mastered node that still has no image earns a verified book or reading as its specimen. |
| The Annual's raw material is takeaways, and the web has no way to write one. | **The Annual is a PDF made on demand** (any range; the default is the year so far). M3 adds a takeaway box on the web so the book has something to print. |

Order: M3 → M4 → M5, one PR each. M4 and M5 split into lettered PRs
because each part ships on its own. Every PR runs the three gates and lands
from a `claude/` branch. **atlas-core runs alone**: any part that touches
the schema, `lib/markdown.ts` or the node page waits until no other writing
agent is running.

Not in M3–M5 (still the pillars, still unscheduled): lenses and vibe doors,
seasons and episodes, timed events, on-this-day hooks, gifting between
players.

### PR-M3 — the family loop, parent → toddler (spec 2026-12-14, built)

**As built (branch `claude/atlas-m3`).** Built to the spec below, with
these deviations:

- **Nonfiction flag:** the express job takes `--nonfiction`, not `--lane
  nonfiction`. The stories engine has several nonfiction lanes, so the
  flag adds a pin to the parent's request and keeps only
  nonfiction-lane candidates.
- **Rungs for a child's find:** the engine job writes the one-pager and
  then the eli10, not the eli10 first. An eli10 is written from its
  one-pager (PR-E).
- **"Your notes":** a section under the page card on every tab, not only
  under the quiz.
- **`first-bedtime-book`** is earned at the request (`request_story`),
  because the book itself logs no event.
- **"Noticed by the child" from the web** needs a character, because it
  lives in the `add_seed` event. Without one the seed is a plain capture.
  The agent refuses `forChild` when there is no child profile.
- **The kid corner's `tonight` changed shape.** It is now `{ from, why:
  read_today | this_week, sayAloud, tryToday, url, book? }`, or `{ from,
  suggest: "save_for_child", url }`. The kid corner also gains `finds`.

Checked end to end with `next build` + `next start` in a scratch worktree
against a migrated copy of the prod DB:

- 13 tools are listed;
- a web takeaway, then the same words from the agent, is saved once;
- notes and charted-by show in the node payload;
- both child captures carry `forChildId`;
- `atlas_make_story` answers `not_saved`;
- the pages load.

Save and Make it a story were not called live, because both spawn real
`claude` jobs. Unit tests cover them (`family.test.ts`).

Pillars: **D** (a family's curiosity), with **C** (takeaways feed the
Annual) and **E** (tonight's story). The goal is that something the parent
read today reaches the child tonight, at the child's age, without a second
trip to the web. One migration (0020).

**Part 0 — the M2 follow-up on the node page (atlas-core).** It shares
files with part 1, so it ships here.

- "Charted by <name>, <Mon YYYY>" under the title of a node placed from a
  discovery (`seedOrigins`). A node charted *for the child* (part 4) reads
  "Noticed by <child> · charted by <name>".
- "Your notes" panel: this player's `takeaway` and `eureka` events on the
  node, newest first, in their own words, with the date and a small "from
  a conversation" mark when `via: "agent"`. Other players' notes stay
  private (no sharing switch yet; there is one player).
- A one-line **takeaway box** under the quiz: ≤ 280 characters, writes the
  same `takeaway` event as the agent (no `via`), with the same idempotency
  rule (same node, same text). The route is `POST
  /api/atlas/nodes/[id]/takeaway`, and it 401s without a character (a
  takeaway is per-player, unlike a bookmark).
- The node payload gains `chartedBy` and `notes`, so the agent and the web
  read the same thing.

**Part 1 — "Make it a story" (progression-engine + stories).** The
`HOOK(atlas-story)` button turns on.

- **Migration 0020 (atlas-core):** `atlas_bookmarks.story_requested_at`
  (timestamp, nullable). It is the claim, like `kid_started_at`.
- `POST /api/atlas/bookmarks/[id]/story` → `requestStory(db, bookmarkId,
  player, deps)` in `lib/atlas/actions.ts`:
  - an atomic claim: `UPDATE … SET story_requested_at = now WHERE id = ?
    AND story_id IS NULL AND (story_requested_at IS NULL OR
    story_requested_at < now - 30 min)`. No row changed → 409 with the
    bookmark (a book exists or one is being written);
  - spawns `job:express-story --topic <storyTopicForBookmark> --lane
    nonfiction --bookmark <id>` detached, exactly as the stories route
    does;
  - logs `request_story` `{ bookmarkId, via? }` for the player.
- `scripts/express-story.ts` (stories area, small): `--lane <lane>` pins
  the premise batch to one lane (it is free today); `--bookmark <id>`
  writes `atlas_bookmarks.story_id` once the story row exists. A run that
  fails clears nothing: the 30-minute window re-opens the button.
- **UI:** the button on the node page and `/atlas/bookmarks` is enabled
  while `story_id` is null and no claim is fresh, shows "Writing… (about
  N min)" while the claim is fresh, and becomes "Read the book →" (the
  story page) once `story_id` is set.
- **Age:** the express pipeline already writes for the child's age from
  `children.dob`. Nothing in Atlas restates it.

**Part 2 — save for the child from conversation (agent tools).**

- `saveForChild(db, input)` moves out of the bookmarks POST into
  `actions.ts` (the M2 pattern: one engine, two callers). It inserts the
  bookmark, logs `save_for_child` (+ `via`), and spawns the kid job
  through an injected `spawnKid`.
- New write tool **`atlas_save_for_child(node, note?, targetAgeYears?)`**.
  It is idempotent: the bookmark is unique per node, so a second save
  returns the existing one. **Deliberate exception to M2's "the agent path
  spawns nothing":** the kid version is the save's own product, not a side
  effect, it is bounded to one per node, and without it tonight has
  nothing to read. It is the same job the web save spawns.
- New write tool **`atlas_make_story(node | bookmark)`** calls
  `requestStory` with `via: "agent"`. It returns `writing` / `exists` (with
  the story URL) / `not_saved` (save first). It writes nothing else and
  never waits for the book.

**Part 3 — tonight (read tool).** `atlas_kid_corner` gains a `tonight`
block, chosen without an LLM:

1. A node this player read today that has a ready kid version: its
   `kid_md` (words to say aloud) and `kid_today` (one thing to try).
2. Else, a node read today that isn't saved yet: `{ node, suggest:
   "save_for_child" }`, so the agent offers the save.
3. Else, the newest ready kid version from the last 7 days.

It also adds `book` (title + URL) when that bookmark has a story. The
server instructions gain: at the end of an evening session, offer
tonight's line or the save; never invent a kid version.

**Part 4 — noticed by the child (pillar D for a toddler).** A
19-month-old doesn't ask "why is the sky blue?", but they point at the moon
every night, and that is a question too.

- `atlas_chart(question, from?, forChild?: true)`, and the same checkbox
  on the web "Add to Atlas" box, add `forChildId` to the `add_seed` data.
  It's data, so no schema change.
- The placement prompt treats a `forChild` seed as a question asked at the
  child's age: prefer a node a parent can show (an object, an animal, a
  place) over an abstraction. The placed node gets an eli10 first.
- `/atlas/bookmarks` gains a "<child>'s finds" section: every node placed
  from a `forChild` seed, across maps, oldest first. Over a year it becomes
  the "Questions <child> asked" list the pillar describes, without forcing
  a branch into any one map.

**Events and rewards (progression-engine):**

- New verb: `request_story` `{ bookmarkId, via? }`. `save_for_child` and
  `add_seed` gain `via` / `forChildId`.
- One new base achievement, `first-bedtime-book` ("a node became a book"),
  with the usual loot box. No XP: stamps stay the only XP source.

**Files:** migration 0020 + `schema.ts`, `lib/atlas/actions.ts` (+test),
`kid.ts`, `seeds.ts`, `events.ts`, `game/achievements.ts`, the bookmarks
route + `bookmarks/[id]/story` route + `nodes/[id]/takeaway` route, the
node page, `/atlas/bookmarks`, `lib/atlas/agent/{tools,write,server}.ts`,
`scripts/express-story.ts`, `docs/atlas-agents.md` (§4b as built).

**Tests:**

- the story claim (two concurrent requests → one spawn, one 409; a stale
  claim re-opens);
- `--bookmark` writes `story_id`, and a failed run leaves it null;
- `saveForChild` parity (web and agent leave the same bookmark and events);
- `atlas_save_for_child` idempotency;
- `tonight` selection order on a fixed clock, never returning a node the
  player didn't read;
- `forChild` reaching the placement prompt and the finds list;
- the takeaway box's 401 and idempotency;
- notes are private to their player;
- `server.test.ts`: thirteen tools, with the right annotations.

**Not in M3:** jigsaw dinners, co-op achievements, the kid's own map,
voice capture (the phone's claude.ai voice mode already talks to the
connector), a frontier-note line for the child.

### PR-M4 — cases and inhabitants (spec 2026-12-14)

Pillar **B** (play instead of study), with **E** (a case arrives each
week; clues call back to old pages). Three PRs, in this order.

#### M4a — image backfill (learning-engine; prerequisite)

**As built (branch `claude/atlas-m4a`, owner decision 2026-12-18).** Node
pages draw images only at `[[image:slug]]` markers, so the backfill inserts
a marker under the model's chosen heading, for verified images only (body_md
changes; visuals_json never does). A rejected image leaves the page alone.
The images call asks for exactly one image. Sharding is `--shard k --shards
n` by hand; there is no spawner. The old visuals backfill also stores its
rejections as `backfill`, so those nodes are skipped too (`--force` re-asks).

- `job:atlas images (--map <id> | --all) [--force]` → `backfillImages`
  in `preload.ts`. For every node with a ready one-pager and **no
  verified image**, one images-only call (the one-pager as source, the
  existing image prompt rules, `models.onepager`) →
  `verifyAndStoreImages(db, nodeId, "backfill", …)`. It never touches
  `visuals_json`; that is the bug that left the 32 `'[]'` rows unasked.
- A node that already has a `backfill`-proposed rejection is skipped
  unless `--force`, so a node with no good picture isn't asked forever.
  Workers and sharding as in preload.
- It prints the coverage before and after per map. The PR description
  records the prod numbers. No UI change: images already render.

#### M4b — cases (atlas-core for the schema, learning-engine for drafting)

**As built (branch `claude/atlas-m4b`, stacked on M4a; owner decisions
2026-12-18).**
- **Two calls before the judge:** a pick call (`models.onepager`) chooses
  clue ids from `{ id, title, blurb }` and code checks them (one repair, then
  `failed`); the writer then gets only the chosen one-pagers verbatim.
  Mechanical problems (reveal over 200 words, links, headings, duplicate
  choices) and a judge "revise" share the one revision.
- **Active player** = the player with the newest event (else the first
  player). "Unread" and "read ≥ 30 days ago" use that player's latest
  `read_rung` per node; the 30-day rule is enforced whenever a candidate
  qualifies.
- **Candidates:** siblings, then children, then the rest of the branch,
  capped at 12; the artifact's own node is never a clue. An image used by
  any case, failed included, is never reused.
- **Cadence:** `runWeeklyFrontier` drafts after the page's rungs are
  ready; "unfiled" means no player has filed it correctly. The email teases
  the newest unfiled case (new or not).
- **Files:** migration 0021, `lib/atlas/cases.ts`, `fileCase` in
  `actions.ts`, `agent/cases.ts`, `/api/atlas/cases/[id]` (+`/file`),
  `/api/atlas/maps/[id]/cases`, `caseMarkers` on the map payload, pages
  under `/atlas/[mapId]/cases`.

A case is **one real artifact, one question about it, 2–4 clue pages
already on the map, and a filing**. The evidence is real (a verified
image), the clues are real pages (stored one-pagers), and the model only
*selects* clues and writes the question, filing and reveal from text it
was handed.

- **Migration 0021 (atlas-core): `atlas_cases`** has these columns:
  - `id`;
  - `map_id`;
  - `image_id` (FK `atlas_images`, verified only: the artifact);
  - `title`;
  - `question` (the hook: "Why did this drawing get its author put on
    trial?");
  - `clue_node_ids` (JSON, 2–4 ids on this map);
  - `filing_json` (one question, four choices, `answer`, `why`, secret
    like `quiz_json`);
  - `reveal_md` (≤ 200 words, the markdown subset, no links);
  - `status` (`drafting`/`ready`/`failed`), `error`, `model`;
  - `created_at`, `ready_at`.

  Cases are household-shared, like maps. Per-player progress is derived
  from events.
- **`lib/atlas/cases.ts` `draftCase(db, mapId, deps)`** (learning-engine):
  1. **Pick the artifact:** a verified image on a node with a ready
     one-pager, not used by another case, preferring images whose node
     this household has read (the case calls back to it).
  2. **Candidate clues:** that node's siblings, children and same-branch
     nodes with ready one-pagers, at most 12, as `{ id, title, blurb }`.
     The model picks 2–4 by id and may not invent one. At least one picked
     clue must be unread by the active player, so the case leads somewhere
     new. At least one should be a page read ≥ 30 days ago, when one
     exists: retrieval practice without flashcards.
  3. **One writer call** with the artifact's caption and attribution, the
     chosen pages' one-pagers verbatim, and the rules: every claim in
     the reveal comes from those pages, and the right filing choice needs
     at least two clues. Zod + one repair.
  4. **One judge call** (`models.judge`): "is every claim in the reveal
     supported by these pages, and is the filing answerable from them?"
     A no → one revision, then `failed`. This is what earns "the
     evidence is real" and keeps cases out of the never-judged one-pager
     path.
- **Cadence:** the weekly `note` job drafts one case for the active map
  when it has fewer than 2 unfiled ready cases ("a case arrives on
  Wednesday"; the frontier email gets one line teasing the question). By
  hand: `job:atlas case --map <id> [--node <id>]`.
- **Filing (progression-engine):**
  - `fileCase(db, { caseId, player, choice, via? })` in `actions.ts` logs
    `file_case` `{ caseId, correct, via? }`.
  - There are no hard locks: filing works any time, wrong filings cost
    nothing, and the player can retry freely.
  - The reveal and the `why` are shown only after a correct filing. A miss
    says only "not quite": no right answer, and no hint about which clue
    was missed.
  - A clue is "found" when the player has a `read_rung` on that node, ever
    (derived, no event).
- **Rewards:** base achievements `first-case` and `five-cases`, with loot
  as usual. Filing gives **no XP**: the node quiz stays the one route to
  mastery.
- **Web (skill-tree-ui):**
  - `/atlas/[mapId]/cases` (open and filed cases) and
    `/atlas/[mapId]/cases/[caseId]`: the artifact at full size with its
    attribution, the question, and the clues. An unread clue shows as a
    rumor (its live question, title withheld, as M1 does) and links to the
    node. The page also has the filing form, and the reveal after a
    correct filing.
  - A case marker on the map at the artifact's node.
- **Agent:**
  - `atlas_case(case?)` is a read tool. With no case it lists ready cases
    with filed or unfiled state and clues found. With a case it returns
    the artifact (thumb URL, caption, attribution), the question, and the
    clues, unread ones as rumors.
  - `atlas_file_case(case, choice?)` is a write tool and stateless like
    the quiz. Without `choice` it returns the four choices; with `choice`
    it grades. It never carries `answer`, `why` or the reveal on a miss.
  - The server instructions gain: present the artifact first, let the
    player investigate by reading clues, and never solve the case for
    them.

#### M4c — inhabitants (agent tools; atlas-core for one column)

**As built (branch `claude/atlas-m4c`, stacked on M4b; owner decisions
2026-12-18).**
- **Draft-time tag:** the map children call and the seed placement call
  each return `living` ("living" / "dead" / "unsure"); code keeps it only
  for thinkers, and unsure or missing is null. No extra model call.
  `job:atlas living (--map <id> | --all) [--force]` (`lib/atlas/living.ts`,
  `models.onepager`) asks only untagged thinkers unless `--force`.
- **Portrait:** the first verified image whose caption or file name reads
  as a likeness (portrait, bust, statue, painting, photograph, engraving…);
  otherwise none. A tomb or a title page is never offered as a face.
- **Fog:** a fogged thinker may be met (asking by name is choosing the
  detour). A meet is never a read; the agent logs `atlas_mark_read` only if
  the player then reads the page.
- **Dinner-party side-by-side:** any ready rung on either guest's map whose
  `sidebyside` has one column header naming each guest (full title or last
  word, whole words only), the guests' own pages first, at most two.
- **Debate:** returned on every meet; `offerFirst` when `currentClass` is a
  `*-skeptic` class.
- **Files:** migration 0022, `lib/atlas/living.ts`, `lib/atlas/agent/meet.ts`,
  `meet` in KNOWN_VERBS, the `dinner-party` base rule (sixteen in all), and
  `atlas_meet` (write, idempotent) on the connector (16 tools).

The agent is the GM, so **the server makes no LLM call**. Atlas hands the
agent a grounded character sheet and the rules, and the agent plays the
part.

- **Historical figures only.**
  - Migration 0022 (atlas-core): `atlas_nodes.living` (boolean, nullable).
  - A one-off classifier, `job:atlas living --map <id> | --all`, makes one
    call per map with that map's `thinker` titles and returns living /
    dead / unsure per title. Unsure is stored as null.
  - New thinker nodes get tagged at draft time.
  - **Only `living = false` may be met**, so null refuses. This matters
    now: the Domain Driven Design map's thinkers are mostly living people.
- **`atlas_meet(node, with?)`** is a write tool. It logs `meet` `{ nodeId,
  withNodeId?, via }`, idempotent per node pair per day. It returns:
  - **the sheet:** name, the one-pager verbatim as the *only* biography,
    the verified readings, a verified portrait if the node has one, and
    the node's tier for this player;
  - **dinner party:** with `with` (a second thinker), both sheets plus any
    stored `sidebyside` visual whose column headers name both, rendered as
    the M1 table;
  - **the rules:** speak as the figure, hosted by the persona, who opens
    and closes the scene; stay inside the page; for anything the page
    doesn't cover, say "the page doesn't say", out of character; no
    modern opinions put in their mouth; family-friendly.
  - Refusals: a non-thinker node, `living != false`, and a node with no
    ready one-pager each return why.
- **Debate mode** is server instructions over the same sheet: the player
  picks a side, the agent argues the other from the page, and the persona
  referees. A Skeptic-class player gets it offered first (the class's
  home, `currentClass`).
- **Rewards:** a base achievement `dinner-party` (a `meet` with `with`).
  The jigsaw co-op version waits for a second player (M3 "Not in").
- **Tests:**
  - case drafting: clue ids restricted to the candidates, at least one
    unread clue, the judge-failure path;
  - filing secrecy (no `answer`/`why`/reveal on a miss in any web or
    agent output);
  - clue-found derivation;
  - the weekly cadence cap;
  - the backfill never touching `visuals_json` and its skip-on-rejection
    rule;
  - `atlas_meet` refusing living, null and non-thinker nodes;
  - the dinner-party sidebyside match;
  - `meet` idempotency;
  - `server.test.ts` tool count and annotations.

### PR-M5 — cabinet, annual, wormholes (spec 2026-12-14)

Pillars **C** (it leaves something behind) and **A** (wormholes make
territory). Three PRs; M5a needs M4a's backfill.

#### M5a — the cabinet (skill-tree-ui + agent; no schema)

- **Derived, never stored.** `lib/atlas/cabinet.ts` `cabinetFor(db,
  playerId)` returns one specimen per node this player has **mastered**
  (quiz passed):
  - the node's first verified image by position, with author, license and
    the Commons description link;
  - else its first verified reading (a book from Open Library or a
    Wikipedia article) as a "book specimen" card;
  - else a plain title card. With M4a's backfill this should be rare.
  - Each filed case adds its artifact as a "case file" specimen.
- **Sets** are branches. A branch's set is complete when every non-skipped
  node in it is mastered, and that event is the same as the branch cape,
  so it needs no new reward rule. Partial sets show `?` slots for unmastered
  nodes (fog rules: no title for an unopened node).
- **Web:** `/atlas/cabinet` is a museum wall grouped by field, then by
  set. Each specimen opens a card (the full image, attribution, the node,
  the date mastered). It replaces nothing: the collection grid stays the
  per-map view.
- **Agent:** `atlas_cabinet(map?)` is a read tool: specimens with thumb
  and attribution, set progress as counts. The briefing's teaser counts
  gain "new in the cabinet since your last visit".

#### M5b — the Atlas Annual (atlas-core for the table, then the job)

- **Migration 0023: `atlas_annuals`** has `id`, `player_id`, `from`, `to`
  (ISO dates), `status`, `path`, `page_count`, `error`, `created_at` and
  `ready_at`. The row is the job status.
- `job:atlas annual --player <id> [--from YYYY-MM-DD] [--to …]` (default
  1 January to today) → `lib/atlas/annual.ts` writes the PDF to
  `data/annual/<player>-<from>-<to>.pdf`.
- **Assembly is selection only: no LLM in v1.** The book contains:
  - **Cover:** the player's name, title and class, the persona, the date
    range, the total level, and the sprite rendered from its parts.
  - **One spread per node** the player read a one-pager of in the range,
    grouped into chapters by map, in reading order. Left page: the
    specimen (from M5a) with attribution. Right page: the hook, then the
    player's takeaways and eurekas verbatim and dated. In the margin: the
    kid line (`kid_today`) when the node was saved for the child.
  - **"Charted by you"** chapter: the discoveries placed in the range,
    with the question as asked and where it landed. "<Child>'s finds"
    follow (M3 part 4).
  - **Back matter:** achievements earned in the range (revealed ones
    only), every verified reading from those nodes, and an image credits
    page (every Commons file, author and license; the licenses require
    it).
- **PDF:**
  - `pdf-lib` + `@pdf-lib/fontkit` with one bundled OFL serif TTF.
    StandardFonts are WinAnsi-only and would drop Greek, accents beyond
    Latin-1 and many quote marks.
  - Images are fetched from Commons `thumbUrl` at build time (1200px) and
    cached under `data/annual/cache/`. A failed fetch falls back to the
    title card and never fails the book.
  - Pages are 8.5×8.5 in, so it prints on any square photo-book service.
    A print-service template stays out of v1.
- **Web:** "Make my Annual" on the player page: a range picker (this year,
  last season = the last 3 months, custom), a 202 + polled row, and
  download when ready. `GET /api/atlas/annuals/[id]/pdf` streams the file
  to its own player only. One drafting annual per player (an atomic
  claim, like the stories).
- **Thin-book guard:** below 5 spreads the page says so and offers to
  include everything read, not only nodes with takeaways. A book is never
  refused.

#### M5c — wormholes (atlas-core for the table, learning-engine for content)

- **Migration 0024: `atlas_wormholes`** has these columns:
  - `id`;
  - `a_node_id`, `b_node_id`, on different maps, stored with `a < b`;
  - `title`, `blurb` (the live question the bridge answers);
  - `hook`, `body_md` (one-pager length, the markdown subset);
  - `status`, `model`, `error`;
  - `created_at`, `ready_at`.

  `UNIQUE(a_node_id, b_node_id)`.
- **Finding them, nightly in the `engine` job (learning-engine):**
  1. **Candidates, no LLM:** cross-map pairs whose normalized titles match
     (the same thinker on two maps), plus the top pairs by `cosine` over
     `lib/embeddings` vectors of `title + blurb` above a threshold tuned
     on prod. That is at most 20 candidates a night, and only between
     maps the household has *both* opened.
  2. **One confirm call per candidate** (`models.onepager`): "is there a
     real, specific connection a curious reader would enjoy? If so, a
     title and the live question". A no is stored as a `failed` row with
     the reason, so it's never asked again.
  3. If the embedding model is down, the lexical candidates still run.
- **Body on first open,** like a rung: drafted from both nodes'
  one-pagers only (`ensureRung`'s validate + repair, no judge), cached
  forever, with no readings of its own (each side links to its node's).
- **Visible per player** only once they have read a one-pager on **both**
  sides (derived from events). Before that it doesn't exist for them: no
  rumor and no count, so the surprise survives.
- **Events and rewards:** `open_wormhole` `{ wormholeId, via? }`, no XP,
  plus a base achievement `first-wormhole`. Wormholes are a natural input
  for the Synthesist perk and the nightly model pass, which already reads
  every verb.
- **Web (skill-tree-ui):** a portal mark on both endpoint nodes and the
  wormhole page (both endpoints linked, the body).
- **Agent:** `atlas_read` accepts a wormhole id, and the briefing lists
  newly opened ones by title (they are earned, not rumors).
- **Tests:**
  - the cabinet: mastered-only, fallback order, case files, set
    completion matching the branch rule;
  - the Annual: range filtering, revealed-only achievements, the credits
    page listing every image used, the image-fetch fallback, and a
    non-Latin title rendering;
  - wormholes: candidate generation only across maps the household opened,
    the both-sides visibility rule, a stored refusal never re-asked, and
    `UNIQUE` on the pair.

### Known gaps and follow-ups (not scheduled)

- Readings rejected for *network* reasons are only retried by "Regenerate";
  a cheap re-verify pass for `fetch failed` rows would be kinder.
- The Mac mini's PATH/keychain for `claude` under the web process is the
  same dependency stories have; a failed spawn shows as a `failed` row with
  the error text, not a silent stall.
- Judge latency: a rung is 60–90 s with the editor-judge on. `ATLAS_JUDGE=false`
  drops it to roughly half.
- `lib/stories/claudeCli.ts` is now shared by stories and Atlas; a later
  cleanup could move it to `lib/claudeCli.ts` and re-export.
