# Atlas for agents — design and direction

Status: owner-approved 2026-12-11. **The five pillars (section 2) are the
direction for all Atlas work from 2026-12-12 on**, not only the agent
surface; `docs/atlas.md` points here. PR-M1 (section 4) is built; M2
(participation, section 4a; spec in `docs/atlas.md` "PR-M2") is built;
M3–M5 are specced in `docs/atlas.md` ("PR-M3", "PR-M4", "PR-M5", 2026-12-14),
re-aimed by the live data: M3 is parent → toddler, M4 opens with an image
backfill, the Annual is a PDF on demand. Spec of record for what is already
shipped stays `docs/atlas.md`.

## Context

The owner wants their Claude-based agents (Muse, Claude Duet, others, running
in claude.ai and on the phone) to read from Sprout, starting with Atlas. The
end goal is a learning journey that is fun, doesn't feel like studying, and
takes as many detours and alternative paths as the learner likes. A first
draft of this plan leaned on Atlas's infrastructure (the event log,
verification, personas) as the differentiators. The owner found that weak,
and rightly so: those are ingredients, not the dish. This revision designs
the *experiences* first and treats the infrastructure as what makes them
possible.

**Decisions so far (owner, 2026-12-11):** cloud clients (claude.ai and
phone), so a remote MCP behind Cloudflare Access · v1 is read-only ·
household & kid corner first after the core · loot and achievement reveals
stay on the web, and the agent only teases them.

## 1. The reframe

Search is a vending machine: a question goes in, an answer comes out, and
nothing is left behind. Atlas should be a **world**: a place that grows where
you wander, has things happening in it, gives you a companion and play
instead of homework, and leaves something on your shelf.

**The agent is the game master; Atlas is the world state and the
rulebook.** A conversational agent is a natural GM: it narrates, improvises,
plays characters and runs scenes. What it lacks is a persistent world, rules,
real artifacts and memory, and that's exactly what Atlas holds. So the MCP
tools shouldn't be CRUD reads ("get node 42"). They're **world verbs**:
discover, open a case, meet someone, log a eureka, file a find.

## 2. Five pillars

### A. Detours make territory: the map grows where you wander

- **Discoveries.** Go off-map in any conversation ("wait, what does
  Stoicism have to do with CBT?") and the agent charts a *side passage*: a
  new node hung off where you were, **named for the discoverer** ("charted
  by Waylan, Dec 2026"). The cartographer is beside itself. Over months your
  atlas takes the shape of your curiosity, and no two households' maps look
  alike. Search forgets your detours; Atlas turns them into land.
- **Wormholes.** When two maps touch the same idea (Pythagoras in
  Philosophy and in Music), a bridge node opens between them, but only once
  you've been on both sides. It's an essay that exists *only for your
  combination of fields*. This puts "combination beats raw power" (the
  class design) to work in content, not just in rewards.
- **Lenses and vibe doors (alternative paths).** One territory, many trails:
  "Philosophy through feuds", "…through food", "…through people the
  textbooks skipped", "…through questions a 4-year-old asks". Next-door
  choices labeled by *vibe* rather than topic: "a feud", "a weird
  experiment", "something to try tonight". A lens changes the order and the
  hooks, not the pages, so it's cheap.
- **Builds on:** seeds + `placePendingSeeds` (attach / new_map), the
  discipline spine, `frontierCandidates`, the hooks on rungs. A discovery is
  a seed whose `add_seed` event names the player, so it needs no schema
  change. Wormholes need a cross-map link table (atlas-core).

### B. Play instead of study: the lesson is the reveal

- **Cases (mysteries with real artifacts).** Start from a *real* object: a
  verified Wikimedia woodcut, a manuscript page, a quote, a map. "Why did
  this drawing get its author put on trial?" You investigate by visiting
  nodes, and the answer assembles from what you read. The quiz becomes
  *filing the case*. Verification stops being a back-office asset and
  becomes the point: **the evidence is real, never generated**, which a
  search box can't stage and a pure chatbot can't guarantee. Cases can call
  back to something you read months ago, which is retrieval practice without
  flashcards.
- **Meet the inhabitants.** Thinker nodes become characters you can talk
  to, hosted by your persona and grounded in the one-pager and verified
  readings. **Dinner party:** seat Hume and Kant at one table from the
  side-by-side visual already stored and argue it out. **Debate mode** (the
  Skeptic class's home): pick a side, the agent argues the other, and the
  persona referees.
- **Rumors.** Fogged nodes appear as their *live question* without the
  title: "A rumor in Ethics: *can a machine be blamed?*" Every node's blurb
  is already "the live question it answers", so this curiosity gap costs no
  new content.
- **Builds on:** `verifiedImagesFor`, `sidebyside` visuals, node blurbs, the
  quiz gate (still the only route to mastery), the persona's
  "unconfirmed rumor" framing in `persona.ts`.

### C. It leaves something behind: a cabinet and an annual

- **Cabinet of curiosities.** Each mastered node earns a *specimen*: a real,
  attributed artifact from its verified images. It's a museum of things you
  "acquired" (Galileo's moon sketches, the Rosetta Stone), with sets ("all
  five pre-Socratics") and gifting between partners. It upgrades the Balatro
  collection grid with real objects in place of stickers.
- **Field journal → Atlas Annual.** Your takeaways, teach-backs, dinner
  conversations and detours accumulate in your own words. At the end of a
  season they print as a **book**: one spread per node (the bookstore book
  that inspired Atlas, but yours), with your discoveries as chapters, the
  kid's questions in the margins, and artifacts from your cabinet.
- **Builds on:** verified images with author and license, the event log,
  `pdf-lib` and the story-PDF pipeline. The cabinet needs no schema change
  (it's derived). The annual needs the v2 `takeaway` verb plus a PDF job.

### D. It's a family's curiosity, not one user's

- **The kid's questions steer the parent's map.** "Why is the sky blue?" at
  breakfast is captured by voice and becomes a discovery on the parent's
  atlas. Months later there's a branch called *Questions <child> asked*.
- **Co-explorers.** The kid gets a tiny map at their age band (stickers, a
  protégé creature), and parent and child "meet" at shared nodes. Tonight's
  bedtime story comes from today's node (the existing `HOOK(atlas-story)` →
  `POST /api/stories/express`).
- **Jigsaw dinners.** The agent gives each partner one side of a feud, and
  you explain it to each other at dinner. Co-op achievements reward it
  ("The Dinner Party: both sides of a debate mastered"). Opt-in, as the
  existing sharing rule requires.
- **Builds on:** bookmarks + `kid.ts` age bands, stories express, players
  per Access email, household summaries.

### E. The world has weather: seasons, events and serendipity

- **Seasons and episodes.** A narrative arc through nodes (Season 1: *The
  Death of Socrates*), delivered as episodes in the persona's voice on the
  phone. It's a podcast you're in.
- **Events.** A traveling scholar arrives with a rare scroll: an adjacent
  field's rare node opens for 48 hours. Expeditions unfold over days ("find
  what Hypatia and Ada Lovelace share; report back Friday").
- **Found object of the day.** One verified image from a node next to where
  you were, captioned only "What is this?" Tap to follow it.
- **Eurekas from life** (tabled in `docs/atlas.md`, and the agent makes
  them frictionless). "I just saw a play about Galileo!" → the agent logs a
  eureka and the cartographer stamps the branch. It ties learning to life
  instead of a desk.
- **On this day.** "Galileo was tried today in 1633, and it's next door to
  you." A reason to come back that isn't a streak nag.
- **Builds on:** rare nodes, `rare_node_key` items, the frontier week, the
  engine's nightly pass (it can notice eurekas and seasons), verified
  images.

### Guardrails (the existing decisions still hold)

- No hard locks. Cases, lenses and events are optional overlays.
- Levels never drop, so there's no decay and no re-fogging.
- No flashcards: revisits come from case callbacks and seasons.
- Family-friendly, with humor aimed at the material.
- No reveals mid-lesson.
- Real images only, never generated art.
- Talking to inhabitants is limited to historical figures, framed as a
  hosted role-play, and grounded in the stored page.

## 3. Recommendation: what to try first

| Order | Pick | Why first | Cost |
|---|---|---|---|
| In M1, free | **Rumors** + **Found object of the day** in the briefing | Fun on day one; pure selection from data already stored; no LLM, no schema | Small |
| 1 | **Discoveries** (pillar A) | It's the owner's stated goal (detours as the main path) and it makes every atlas unique | Seeds already exist; the agent's capture tool (M2) + named discoverer + faster placement |
| 2 | **Family loop** (pillar D): kid questions → discoveries, bedtime story from a node, jigsaw dinners | The household priority the owner already chose; nobody else can do it | Mostly existing pieces (bookmarks, stories express) |
| 3 | **Cases** (pillar B) | Converts studying into play and gives verification a visible purpose | A new case structure (schema, atlas-core) + GM prompts |
| Later | Cabinet → Annual, Wormholes, Seasons, Inhabitants | Each one deepens the world once the loop above is sticky | Mixed |

Roadmap with these folded in: **M1** is read-only plus rumors and the found
object. **M2** is participation (mark read, quiz, capture = discoveries,
takeaway, eureka). **M3** is the family loop. **M4** is cases and
inhabitants. **M5** is the cabinet, the annual and wormholes. Each later PR
gets its own spec in `docs/atlas.md` when it's next, in the shape of the
PR-A…PR-F specs. (Done 2026-12-14: see "M3–M5: what the live data changed"
there. The family loop is parent → toddler for now; jigsaw dinners, co-op
achievements and the kid's own map wait for a second player and an older
child.)

## 4. v1 build (PR-M1): read-only remote MCP

### Tools (prefixed `atlas_`, titles accepted wherever IDs are, each result carries a deep `url`)

| Tool | Returns |
|---|---|
| `atlas_briefing()` | Player, class, total level and next gate · today's persona greeting (`personaLine` + `greetingsFor`) · active map and field level · this week's frontier pick (`pickView`) · last node + the next 3 doors (`anchorNodeId`, `frontierCandidates`) · **2–3 rumors** (blurbs of fogged nodes next to recent activity, titles withheld) · **found object of the day** (one verified image from a nearby unvisited node, seeded by date: thumb + "What is this?", answer withheld until the node is read) · teaser counts (chest / offer waiting, from `pendingFor`, counts only) · the kid's "today" prompt · a **`voice`** sheet (the persona's character, rules, sample lines) |
| `atlas_map(map?, branch?)` | The maps with progress, or one outline with this player's fog. Fogged nodes appear as rumors (question only) |
| `atlas_read(node, level="onepager")` | Hook + the body as markdown for agents (side-by-side → table, diagram → `A → B` lines, geomap → list of places, image → caption + attribution) + verified readings with `verified_via` + neighbors + tier and quiz availability. A rung that isn't ready returns `drafting`/`missing` and is never generated |
| `atlas_find(query)` | Lexical match over titles, blurbs and hooks across maps; with no hit, `onMap: false` (in M2 it becomes "chart it as a discovery?") |
| `atlas_journal(since="7d")` | Activity by day, ready to narrate; revealed achievements only |
| `atlas_kid_corner()` | The child's name and age from `children`, bookmarks with kid versions and "today" prompts (`listBookmarkViews`), and time capsules now due |

Every result carries a deep link: one tap on the phone opens the page, and
the existing visit beacon logs progress. That bridges the gap while v1
can't write.

### Files

The new area is `apps/web/src/lib/atlas/agent/`. It needs no schema change
and no migration.

- `tools.ts` holds the six functions `(db, player | null, args) → JSON`.
  It reuses existing code:
  - from `progress.ts`: `mapProgressFor`, `nodeProgressFor`,
    `mapGreetingContext`
  - from `picker.ts`: `frontierCandidates`, `anchorNodeId`
  - from `frontier.ts`: `activeMapId`, `currentPick`, `pickView`,
    `weekStartOf`
  - from `rungs.ts`: `rungsFor`, `verifiedReadingsFor`,
    `verifiedImagesFor`
  - from `game/`: `pendingFor`, `currentClass`, `nextGateFor`
  - from `quiz.ts`: `parseQuizJson`
  - from `events.ts`: `eventsForPlayer`, `eventData`
  - from `kid.ts`: `listBookmarkViews`
  - from `lib/age.ts`: `ageInMonths`
  - from `persona.ts`: `hashSeed` (the date-seeded pick)
- `render.ts` converts a rung to markdown for agents (`segmentBody` and
  `VisualSchema` from `visuals.ts`). Malformed visuals are dropped.
- `resolve.ts` resolves a node or map from an ID or title. Ambiguity
  returns candidates.
- `voice.ts` builds the persona sheet from `persona.ts`.
- `server.ts` builds a stateless MCP server for one request's player.
- `apps/web/src/app/api/mcp/route.ts` uses stateless Streamable HTTP. The
  player comes from `getAuthenticatedEmail` → `playerForEmail`. With no
  character there's a shared read-only view.
- Dependency: `@modelcontextprotocol/sdk` 1.x, which works with the repo's
  zod 3.25. Use its web-standard transport, or `mcp-handler` 1.x, decided
  in the spike. Avoid `mcp-handler` 2.x, which needs zod 4.
- Docs: an "Agents (MCP)" section in `docs/atlas.md` (tools, invariants,
  Cloudflare setup, and the five pillars as the roadmap of record) plus a
  line in the README.

### Auth: Cloudflare Access Managed OAuth (set up 2026-12-12)

1. **Managed OAuth** is on for the `sprout` Access app (Zero Trust →
   Access controls → Applications → Edit → Advanced settings; API:
   `oauth_configuration` on the Access app). Settings: dynamic client
   registration on, allowed redirect URI
   `https://claude.ai/api/mcp/auth_callback` (claude.ai's callback; add
   others a client's error names), access token lifetime 15m, grant session
   336h (two weeks). Localhost and loopback clients are allowed, which lets
   a local Claude Code or desktop client connect too. The whole app is in
   scope; browsers are unaffected, and only non-browser clients get the
   OAuth 401 instead of a redirect.
2. **Identity.** Per Cloudflare's docs the origin sees an OAuth request
   exactly like a browser login (Access resolves the opaque token and
   forwards a signed assertion), so `cf-access-authenticated-user-email`
   should arrive and `getAuthenticatedEmail` needs no change. If the
   briefing says the account has no Atlas character for a household
   member who has one, only `cf-access-jwt-assertion` arrived: read the
   verified JWT's `email` claim there, with tests.
3. **Bot blocking.** A known failure is a bare 403 to `Claude-User` after
   OAuth succeeds, from "Block AI bots" or Super Bot Fight Mode
   (anthropics/claude-code#46140). `jetfoundry.io` is on the Free plan with
   Bot Fight Mode off, AI-bot protection disabled and no custom or managed
   WAF rules, so nothing needs skipping today. If any of those is turned on
   later, add a custom rule first in order: `(ip.src in {160.79.104.0/21}
   and starts_with(http.request.uri.path, "/api/mcp"))` → Skip (Free plan:
   Bot Fight Mode cannot be skipped, so leave it off).
4. **Connect:** claude.ai → Settings → Connectors → Add custom connector →
   `https://sprout.jetfoundry.io/api/mcp`. The route must be deployed first
   (merge, then deploy with the `build` step). Each household member
   connects their own account and gets their own player.

### Invariants (tested)

- Quiz answers never appear in any output.
- The found object's answer and rumor titles are withheld until the node
  is opened.
- Unrevealed rewards appear only as counts.
- Only verified readings and images appear.
- No tool calls an LLM or spawns a job. v1 writes nothing.
- The child's name comes from the DB.

### As built (PR-M1)

- `apps/web/src/lib/atlas/agent/`: `tools.ts` (the six tools as plain
  functions over an `AgentCtx {db, player, now, baseUrl}`), `render.ts`,
  `resolve.ts`, `voice.ts`, `server.ts` (`createAtlasMcpServer`,
  `handleMcpRequest`, `SERVER_INSTRUCTIONS`), each with a `.test.ts`.
- `apps/web/src/app/api/mcp/route.ts`: POST only (GET/DELETE answer 405);
  the existing middleware still admits only Access-authenticated requests.
- Transport: `@modelcontextprotocol/sdk` 1.32's
  `WebStandardStreamableHTTPServerTransport`, stateless
  (`sessionIdGenerator: undefined`) with JSON responses, called directly from
  the route. No `mcp-handler`, no zod bump.
- Deviations from the table above: `atlas_journal` takes `days` (default 7,
  max 90) instead of `since`; "where you left off" and the doors are
  re-based on the requesting player's own events (the node columns are the
  household's shared memory, so the picker reads a per-player copy); rumors
  and the found object appear only for a player with a character (no
  character = no fog, as on the web).
- Every tool is annotated `readOnlyHint`; nothing writes, including the
  stale-row reapers the web routes run on read.

## 4a. PR-M2 as built: participation

Spec of record: `docs/atlas.md` "PR-M2". Five write tools join the six read
tools: `atlas_mark_read`, `atlas_quiz`, `atlas_chart`, `atlas_takeaway`,
`atlas_eureka` (`lib/atlas/agent/write.ts`). The M1 invariant "v1 writes
nothing" now holds for the read tools only.

- **One engine.** The visit and quiz routes' logic moved into
  `lib/atlas/actions.ts` (`recordVisit`, `submitQuiz`); the web routes and
  the agent call the same functions, and the seeds route and `atlas_chart`
  share `captureSeed` (`seeds.ts`). Agent events carry `via: "agent"`;
  web events stay untagged.
- **New verbs:** `takeaway` and `eureka`, no XP.
- **Discoveries** are pending seeds anchored to a map (`atlas_seeds.map_id`
  set while pending) with the anchor node and discoverer in the `add_seed`
  event. `placePendingSeeds` places an anchored seed only into its map and
  tells the placer where the player was; the nightly `engine` job places
  anchored seeds (before PR-M2 placement ran only with the weekly note and
  a map draft). `atlas_read` shows `chartedBy` on a placed discovery.
- **Annotations:** read tools `readOnlyHint: true`; write tools
  `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint` true
  except `atlas_quiz`.
- **Checked end to end** with `DEV_BYPASS_AUTH=true next dev` on a copy of
  the prod DB and curl: tools/list, every write tool, the journal, and the
  events written.
- **Not in M2:** a web surface for takeaways and eurekas, and "charted by"
  on the web node page (atlas-core owns it).

## 4b. PR-M3 as built: the family loop (parent → toddler)

Spec of record: `docs/atlas.md` "PR-M3". Two write tools join, for
thirteen in all:

- `atlas_save_for_child(node, note?, targetAgeYears?)` is idempotent: one
  bookmark per node.
- `atlas_make_story(node)` answers `writing`, `exists` (with the book's
  link) or `not_saved`.

Changes to existing tools:

- `atlas_chart` takes `forChild` ("noticed by <child>", charted by the
  parent).
- `atlas_kid_corner` returns `tonight` and `finds`.
- `atlas_read` shows `noticedBy` on a child's find.

The same functions back the web: `saveForChild`, `requestStory` and
`saveTakeaway` in `lib/atlas/actions.ts`.

The agent path now spawns two jobs, the kid version and the book. Each is
the action's own product and goes through the same function as the web.
Nothing else is spawned, and no request calls an LLM.

## 4c. PR-M4b as built: cases

Two tools join the connector (15 in all). `atlas_case` (read) lists cases,
or opens one: the artifact (thumb, caption, credit), the question, and the
clues, an unread one as a rumor (its question, no title). `atlas_file_case`
(write, stateless like the quiz) returns the filing question and choices,
then grades a pick through the web's `fileCase`: a miss is "not quite", a
hit returns the reveal and its `why`. Neither tool ever returns the answer
index, and the reveal only after this player's correct filing. The server
instructions say to present the artifact first and never solve the case.
Code: `src/lib/atlas/agent/cases.ts`; the rules are in docs/atlas.md M4b.

## 4d. PR-M4c as built: inhabitants

`atlas_meet` joins the connector (16 tools). It is a write tool that makes
no model call: Atlas returns the guest's sheet (name, the one-pager
verbatim as the only biography, verified readings, a likeness if one is
verified, this player's tier) and the rules, and the agent plays the part,
hosted by the persona. With `with`, it is a dinner party: both sheets plus
any stored side-by-side naming both. Only thinkers tagged `living = false`
with a ready one-pager may be met; everything else returns why. `meet` is
logged once per pair per day; a dinner party earns `dinner-party`. Debate
mode comes back with every meet and is offered first to a Skeptic. Code:
`src/lib/atlas/agent/meet.ts`; the rules are in docs/atlas.md M4c.

## 5. Verification

- **Unit:** `lib/atlas/agent/*.test.ts` on `makeDb` / `seedWorld` /
  `makePlayer` / `master` (`lib/atlas/game/testkit.ts`). Cover:
  - one test for each invariant above;
  - rumors drawn only from fogged nodes, with no title;
  - the found object stable for a day, changing the next day, and never
    taken from a visited node;
  - render cases for each visual kind and for malformed JSON;
  - title resolution, with ambiguity;
  - a briefing for a player with no events and with no character;
  - the event-log row count unchanged after every call.
- **Route:** the MCP route lists six tools and answers a canned
  `tools/call`, with a player resolved from the header.
- **Gates:** `pnpm typecheck`, `pnpm lint`,
  `pnpm --filter web exec vitest run --passWithNoTests`.
- **Local end to end:** `DEV_BYPASS_AUTH=true pnpm --filter web dev` +
  `npx @modelcontextprotocol/inspector` pointed at
  `http://localhost:3100/api/mcp`. Compare each tool with the web UI for
  the same player.
- **On the mini:** deploy as usual (the `build` step is mandatory). Run the
  spike checklist, connect claude.ai, ask on the phone "where was I in my
  atlas?", get a rumor and a found object, tap through, and confirm an
  `open_node` event lands.

Branch: `claude/laughing-galileo-fqljbk`. Never push to `main`; open a PR
for review.
