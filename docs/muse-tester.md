# Muse as a UI tester: spec

Status: **proposed 2026-12-14** for issue #124. Nothing here is built yet.
Section 7 lists the decisions Waylan needs to make before the build starts.

## 1. Goal

Muse (the owner's Claude agent) can open Sprout in a real browser, pass
Cloudflare Access as its own identity, use Atlas the way a household member
would (including changing the character's look and headwear), take
screenshots, and file GitHub issues that someone can reproduce. Waylan
doesn't have to step in for each run, and test state can be reset.

## 2. What exists today (the constraints)

- **There is no app login.** Cloudflare Access is the only gate. The
  middleware (`apps/web/src/middleware.ts`) and `lib/auth.ts` read
  `cf-access-authenticated-user-email`, then check it against
  `ALLOWED_EMAILS`. The Atlas player is keyed by that email
  (`atlas_players.email`, `lib/atlas/players.ts`). An email that is allowed
  through gets everything in the app.
- **There are no roles.** `atlas_players` says it outright: "Household-only:
  there is no public profile and no roles — everyone behind Access is
  family". Every page (growth charts, journal, chat, research, stories,
  jobs, settings) is household-wide. So a tester account on prod can't be
  given less than full access.
- **There is one environment.** The prod web server runs on
  `127.0.0.1:3100` (`com.sprout.web`) against `data/sprout.db`, behind the
  `sprout` tunnel at `sprout.jetfoundry.io`. There is no staging.
- **Prod holds private household data.** It has a real child (name and date
  of birth), journal entries, chat history, research briefs, 28 stories
  with character art built from uploads (`data/images/uploads`,
  `data/images/characters`), and Waylan's own player and progress.
- **The web process starts LLM work.** These all spawn detached `pnpm run
  job:*` children that inherit its env: map creation and preload
  (`lib/atlas/runner.ts`), "Generate now" and greenlight for stories, and
  `/api/jobs/run`. Some of those shell out to `claude -p` on Waylan's
  subscription. The preload's "map is ready" email goes out through Resend
  when `RESEND_API_KEY` is set and is a dry-run log line when it isn't.
- **Headwear today** is one loot part, `hair-hood` ("Wanderer's hood"), in
  the `hair` slot. Equipping it keeps the chosen base hair as `hairUnder`.
  The other four headwear pieces (laurel, scholar cap, explorer hat,
  goggles) are approved art that hasn't been ported yet. A loot item with
  `achievementId = null` counts as owned and revealed (`isItemRevealed`),
  so a seed can hand one out directly.

## 3. Options

| | A. Tester email on prod | **B. Staging instance (recommended)** |
|---|---|---|
| Setup | One email added to the Access policy and `ALLOWED_EMAILS` | One extra launchd service, hostname, Access app, fixture DB and reset |
| Least privilege | **No.** Muse sees the child's health data, journal and chats, and can delete shared maps and start `claude` jobs | Yes. Muse can only reach a DB that holds no private data |
| Reset | Impossible without touching real data | Restore the fixture with one button or command |
| Code changes | None | Small: a banner, a fixture builder, a reset route and script |

Option A fails the issue's own least-privilege requirement, and the app has
no roles that could fix that. **Option B is the simplest secure setup.** It
also needs **no auth code changes**, because the tester is an ordinary
player on a separate DB.

## 4. Recommended design

### 4.1 Staging instance on the Mac mini

- **Process:** `com.sprout.web-staging` (new plist in `infra/launchd/`)
  runs `pnpm --filter web exec next start --port 3101 --hostname 127.0.0.1`
  from the same checkout and `.next` build as prod. That means staging
  always runs the deployed code (but see 4.7).
- **Env:**
  - `SPROUT_ENV=staging`
  - `DATABASE_URL=…/data/staging/sprout.db`
  - `IMAGES_DIR=…/data/staging/images`, left empty, so no story or upload
    images are served
  - `ALLOWED_EMAILS=<tester email>,waylantrieu@gmail.com`
  - `SPROUT_BASE_URL=https://sprout-staging.jetfoundry.io`
  - **no `RESEND_API_KEY`**, so every email is a dry-run log line
  - the same Ollama and PATH values as prod
- **Logs:** `/tmp/sprout-staging.log` and `/tmp/sprout-staging.err.log`.
- **Visible marker:** when `SPROUT_ENV=staging`, the `(app)` layout shows a
  fixed "STAGING · test data" strip. Every screenshot then says which
  environment it came from, and nobody mistakes the two.
- **Spawn guard** (pending decision D3): with `SPROUT_SPAWN_JOBS=off`, the
  spawn sites (`runner.ts` and the jobs, premises and stories routes) skip
  the spawn and log it, and the UI gets a clear "disabled on staging"
  error instead of a job that never finishes.

The launchd nightly jobs (`atlas-engine`, `nightly`, `digest` and others)
keep pointing at the prod DB only. Staging doesn't need them: achievements
are granted in-process after each event write (`game/hooks.ts`).

### 4.2 Fixture database (no private data by construction)

`scripts/staging/build-fixture.ts` (`pnpm staging:fixture`) builds
`data/staging/fixture.db`:

1. Create a fresh DB and run the migrations.
2. Open prod read-only and copy an **allowlist** of tables. A table not on
   the list isn't copied, so new tables stay private by default.
   - Shared Atlas content: `atlas_maps`, `atlas_nodes`, `atlas_rungs`,
     `atlas_readings`, `atlas_images`, `atlas_seeds`.
   - Reference corpus and lookup data: `sources`, `documents`, `chunks`,
     `milestones`, `growth_lms`, `materials`, `settings`.
   - Everything else is left out: `children`, journal, chat, digests,
     visit preps, research briefs, stories and pages, characters, arcs,
     premises, interests, activities, user materials, jobs, every per-player
     Atlas table and every per-child Atlas table.
3. Seed synthetic state:
   - **Child:** "Pip", date of birth set so Pip is 3, for bookmarks
     ("Save for Pip") and the kid corner.
   - **Anchor player:** `fixture-parent@sprout.invalid`. It exists because
     `createPlayer` imports the legacy progress into the *first* character
     ever created, and the tester should never be the first.
   - **Tester player:** named "Muse (tester)", persona `cartographer`, with
     a base look, a few `visit`/`read_rung` events on one map, and owned
     loot with `achievementId = null`: `hair-hood`, `item-staff`,
     `outfit-vest-rare`.
   - **One closed chest:** an achievement with `revealedAt = null` and its
     item, so the chest-opening flow can be tested.
   - **One queued class offer**, so the offer flow can be tested.
4. **Scrub check.** The build fails if any text cell in the fixture
   contains a prod `atlas_players.email` or a prod `children.name`. That
   catches personalized content that got in through an allowed table.

Waylan rebuilds the fixture when he wants fresher maps. The fixture lives
under `data/` (gitignored) and is never committed.

### 4.3 Reset

`resetStaging(db)` in `lib/staging/reset.ts` is shared by the CLI and a
route:

1. Copy the fixture to a temp file and run the migrations on the copy, so
   an older fixture still matches the current schema.
2. Run `ATTACH` on the temp DB, set `foreign_keys = OFF`, and in one
   transaction `DELETE` and `INSERT … SELECT` every table except
   `__drizzle_migrations`, using explicit column lists from
   `PRAGMA table_info` (the columns both copies share). Then copy
   `sqlite_sequence`, turn `foreign_keys` back on and run
   `foreign_key_check`. Doing this in-process means no restart and no
   swapping a file out from under an open connection.
3. **Entry points:**
   - **CLI:** `pnpm staging:reset`, which refuses to run unless
     `DATABASE_URL` ends in `staging/sprout.db`.
   - **Route:** `POST /api/staging/reset`, a 404 unless
     `SPROUT_ENV=staging`, plus a "Reset test data" button on a small
     `/staging` page that only exists on staging.
   - **Optional:** a nightly launchd reset at 04:30.

Muse resets at the **start** of each run, not the end. That keeps each run
deterministic and leaves the last run's state for Waylan to inspect.

### 4.4 Cloudflare changes (Waylan, in the dashboard and CLI)

1. **DNS:** `cloudflared tunnel route dns sprout sprout-staging.jetfoundry.io`.
   Keep the hostname one level deep: Universal SSL on the Free plan covers
   `*.jetfoundry.io` but not `*.sprout.jetfoundry.io`.
2. **Tunnel ingress:** add a rule in `infra/cloudflared/config.yml` (part
   of the PR), placed before the 404 catch-all:
   `hostname: sprout-staging.jetfoundry.io → http://localhost:3101`. Then
   restart `com.sprout.cloudflared`.
3. **Login method:** in Zero Trust → Settings → Authentication, make sure
   **One-time PIN** is enabled.
4. **New Access application** `sprout-staging`:
   - Self-hosted, domain `sprout-staging.jetfoundry.io`.
   - Login methods: One-time PIN, plus Google for Waylan.
   - **Session duration: 7 days** (decision D2).
   - Hidden in the App Launcher.
   - No Managed OAuth: the MCP connector stays prod-only.
   - **Policy "Muse tester":** Allow, Include Emails = the tester email.
   - **Policy "Owner":** Allow, Include Emails = `waylantrieu@gmail.com`.
5. **Prod `sprout` app: no change.** Confirm its policy lists explicit
   emails, not a domain rule like `@gmail.com`, so the tester email can't
   pass prod Access. Prod `ALLOWED_EMAILS` stays as it is, as a second
   lock.
6. **Bot settings: no change.** Bot Fight Mode and AI-bot blocking are
   already off and no WAF rules exist (see `docs/atlas-agents.md`). Keep
   them off, or the one-time PIN page and Muse's automated browser can hit
   challenges. Access's own PIN page has no CAPTCHA.

### 4.5 Muse's identity and login

- **Email:** a separate address (decision D1). The one-time PIN arrives
  there and Muse reads it. Access treats the full address as the
  identity, so a plus-alias is a distinct user.
- **Nothing to hand over.** There are no passwords: the one-time PIN is
  the only factor, and there is no app login or MFA beyond it. If D1 picks
  a dedicated mailbox, that mailbox's password is the one secret. It goes
  into Muse's credential store, never into chat, GitHub or this repo.
- **Dedicated browser profile (required).** Muse must use its own
  Chrome/browser profile and never Waylan's. Access keeps a global session
  at the team domain, so a profile already signed in as Waylan would be
  signed into staging *as Waylan*, and the run would quietly use the wrong
  identity. In its own profile, the `CF_Authorization` cookie lasts the
  7-day session, so Muse signs in about once a week:
  1. open the URL
  2. enter the email
  3. read the PIN from the mailbox
  4. enter it
- **Audit trail:**
  - Access logs show the tester email.
  - Atlas events carry the tester's `player_id`.
  - The player is named "Muse (tester)".
  - Issues carry the `muse` label and a footer (4.6).

### 4.6 Boundaries and issue format

These go into the runbook section of this doc once the build is done, and
into Muse's own instructions.

**Muse may do these on staging:**
- Create or rename its character and switch persona.
- Equip and unequip any slot, including headwear.
- Open chests, accept or let lapse class offers, and use items.
- Read nodes and rungs, take quizzes, mark visits and skips.
- Add and remove bookmarks for Pip, and add seeds.
- Delete maps. Staging can be reset.
- Reset the test data.
- Create **at most 2 new maps per run**, if D3 allows generation at all.

**Muse must never:**
- Touch `sprout.jetfoundry.io` (prod), for any reason.
- Try to get around Access or the allowlist, or send forged headers.
- Press story "Generate now", greenlight or express, or any `/jobs` run
  button, unless D3 opens them.
- Change `/settings` or `/sources`, or start crawls.
- Upload photos of real people.
- Post secrets, PINs or cookies anywhere.

There are no purchases anywhere in the app.

**Filing:** Muse files issues directly on `wtrieu/sprout` with the `muse`
and `bug` labels (decision D4). This is safe because the backlog loop only
**triages** new issues: it adds kind and priority labels and a plan
comment. It implements only after a human adds `claude-approved`, so a Muse
finding never turns into code without Waylan's review. Muse searches open
`muse` issues before filing and comments on a match instead of filing a
duplicate.

Issue body template:

```markdown
**Environment:** staging (sprout-staging.jetfoundry.io), build <commit from the footer or "deployed <date>">, browser + viewport
**Account / state:** Muse (tester), fixture reset at <time>; anything changed before the bug
**Severity:** blocker | major | minor | polish   **Blocks the flow:** yes/no

### Steps to reproduce
1. …

### Expected
…

### Actual
…

### Screenshots
<attached>

---
Filed by Muse (UI tester) · run <date/time>
```

Severity means:
- **blocker:** the flow can't be completed
- **major:** wrong result, or data lost
- **minor:** works, but in an awkward way
- **polish:** visual only

No severity labels: priority is the backlog loop's call at triage.

### 4.7 Later (not in the first build)

- **Testing a PR before merge.** Serve staging from its own worktree
  (`~/repos/sprout-staging`) with `pnpm staging:deploy <ref>`, which runs
  fetch, checkout, install, build, migrate, reset and restart. That moves
  Muse from testing what shipped to testing what is about to ship. It needs
  a second `node_modules` and build, which is why it isn't in v1.
- **Headwear coverage** grows when the four approved headwear pieces are
  ported. Add them to the tester's seeded loot then.
- **A GitHub machine user** for Muse, if the `muse` label and footer turn
  out not to be enough attribution (decision D4).

## 5. Build plan

**PR 1, code (about 300 lines):**
- `SPROUT_ENV` banner in `(app)/layout.tsx`.
- `lib/staging/reset.ts`, `/api/staging/reset` and the `/staging` page.
- The `scripts/staging/build-fixture.ts` and `reset.ts` scripts, plus the
  `staging:fixture` and `staging:reset` package scripts.
- The spawn guard, if D3 says off.
- `infra/launchd/com.sprout.web-staging.plist` with `CHANGE_ME` for the
  tester email.
- The ingress rule in `infra/cloudflared/config.yml`.
- This doc turned into the runbook.

Tests:
- The fixture allowlist excludes every private table, and the guard is
  that a newly added table isn't copied.
- The scrub check fails on a planted name.
- Reset restores the tester's loadout and loot after changes, and survives
  a schema that is one migration ahead of the fixture.
- The reset route is a 404 without `SPROUT_ENV=staging`.
- The spawn guard short-circuits.

**Waylan, by hand:**
- The Cloudflare steps in 4.4.
- The tester mailbox (D1) and Muse's browser profile.
- Install the plist, then run `pnpm staging:fixture` and
  `pnpm staging:reset`.

**Checks after setup:**
1. `curl -H 'cf-access-authenticated-user-email: nobody@example.com' 127.0.0.1:3101/atlas`
   returns 403. This also confirms the middleware reads `ALLOWED_EMAILS`
   at runtime rather than from build time.
2. The same request with the tester email returns 200, and prod (3100)
   returns 403 for the tester email.
3. In a clean browser profile, the tester email gets past Access on
   staging and is denied on prod.
4. Muse runs one pass:
   1. reset
   2. open the atlas and a map
   3. read a node
   4. open the Look panel
   5. equip `hair-hood`, then take it off, and the chosen hair comes back
   6. open the chest
   7. file a practice issue and close it

## 6. Acceptance criteria (from the issue) → where met

| Criterion | Met by |
|---|---|
| Reaches the URL, passes Access and logs in with no help from Waylan | 4.4, 4.5: one-time PIN to a mailbox Muse reads, 7-day session, own profile |
| Basic Atlas pass and changing character or headwear | 4.2 seeded loot (`hair-hood`), 5 checks |
| Test state can be reset | 4.3 button, CLI and optional nightly |
| Setup, URLs, boundaries and reset documented | This doc, which becomes the runbook |
| No secrets committed or posted | No passwords exist; the only secret (D1-b) goes in Muse's store; `data/` and credentials are gitignored |

## 7. Decisions for Waylan

- **D1. Tester mailbox.**
  - **(a) Recommended:** the plus-alias `waylantrieu+muse@gmail.com`, if
    Muse already reads Waylan's Gmail. There's no new account or secret,
    and Access treats it as a separate identity.
  - **(b)** A dedicated mailbox that Muse signs into. This separates
    things more cleanly, but it adds a password to store, and Google may
    challenge automated sign-ins.
- **D2. Access session length for staging.**
  - **7 days, recommended**, or 24 hours if you'd rather Muse re-verify
    every day.
- **D3. Generation on staging.**
  - **Off, recommended:** the spawn guard is on, and Muse tests every flow
    except LLM generation. Map creation then fails cleanly on staging.
  - **On, with a cap:** map creation is allowed (at most 2 maps per run),
    using Ollama and `claude` on your subscription. Story jobs stay off
    either way.
- **D4. Issue attribution.**
  - **Recommended:** file directly under your account with the `muse`
    label and footer.
  - **Alternative:** a GitHub machine user with a fine-grained token
    (Issues: write, this repo only).
- **D5. Where Muse's browser runs.** For example, Claude in Chrome on a
  dedicated profile on your Mac, or a computer-use VM. Either works, as
  long as it's a profile that has never signed in as you.
