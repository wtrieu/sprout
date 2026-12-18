# Muse as a UI tester: spec

Status: **built 2026-12-14** (issue #124), using the recommended default
for each decision in section 7. **Section 5 is the install runbook**; the
Cloudflare steps in 4.4 are still to do by hand. Section 8 records two
findings from the build.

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
  runs `pnpm --filter web exec next start --port 3110 --hostname 127.0.0.1`
  from its own checkout of `main`, `~/repos/sprout-staging`, with its own
  `.next` build. Prod's checkout (`~/repos/sprout`) can sit on a feature
  branch with uncommitted work, so staging can't share it: it follows
  `main`, which is what PRs merge into. `pnpm staging:deploy` updates it.
- **Env:**
  - `SPROUT_ENV=staging`
  - `DATABASE_URL=~/repos/sprout-staging/data/staging/sprout.db`
  - `IMAGES_DIR=~/repos/sprout-staging/data/staging/images`, left empty, so no story or upload
    images are served
  - `ALLOWED_EMAILS=<tester email>,waylantrieu@gmail.com`
  - `SPROUT_BASE_URL=https://sprout-staging.jetfoundry.io`
  - `DEV_BYPASS_AUTH=false`, `EMAIL_DRY_RUN=true` and an empty
    `RESEND_API_KEY`, pinned: `next start` also loads the checkout's
    `apps/web/.env.local` if one is ever added, and only keys the plist
    sets win over it (see 8).
    The code enforces both on `SPROUT_ENV=staging` too.
  - the same Ollama and PATH values as prod
- **Port 3110**, not 3101: a stray `sprout-review` server already holds
  3101 (see 8).
- **Migrates its own DB at every start** (`db:migrate` runs before
  `next start`).
- **Logs:** `/tmp/sprout-staging.log` and `/tmp/sprout-staging.err.log`.
- **Visible marker:** a fixed "STAGING · test data · reset" tag in the
  bottom-left corner of every `(app)` page, so every screenshot says which
  environment it came from. It decides in the browser (hostname
  `sprout-staging.*` or port 3110), because most pages are prerendered and
  staging serves prod's build, so a server env read would be baked in.
- **Spawn guard** (D3 = off): with `SPROUT_SPAWN_JOBS=off`,
  `spawnAtlasJob` skips and logs passive triggers (visit prefetch, kid
  versions), and the explicit generate routes (new map, retry, preload,
  rung, frontier note, jobs run, premise generate and greenlight, express
  story) answer 503 with "Background generation is turned off on staging".
  A rung or kid version left drafting is reaped as stale later.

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
2. **Tunnel ingress: nothing to do here.** The PR already adds the rule
   `sprout-staging.jetfoundry.io → http://localhost:3110` to
   `infra/cloudflared/config.yml`, before the 404 catch-all. The tunnel
   (`com.sprout.cloudflared`) reads that file from prod's checkout,
   `~/repos/sprout`, not the staging one, so the rule has to be in that
   checkout. Restart the tunnel as the last install step in section 5,
   after the staging service is up.
   The port is 3110, not 3101: 3101 is taken (see 4.1).
3. **Login method:** in Zero Trust → Integrations → Identity providers,
   check that **One-time PIN** is listed. If it isn't, choose Add new
   identity provider → One-time PIN. (Older dashboards had this under
   Settings → Authentication.)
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

- **Testing a PR before merge.** Staging now has its own checkout, so
  `pnpm staging:deploy origin/<branch>` already serves a pushed branch.
  What's missing is the habit and the guard rails: a PR with migrations
  leaves them in the staging DB when you go back to `main` (delete
  `data/staging/sprout.db` and reset to clear them).
- **Headwear coverage** grows when the four approved headwear pieces are
  ported. Add them to the tester's seeded loot then.
- **A GitHub machine user** for Muse, if the `muse` label and footer turn
  out not to be enough attribution (decision D4).

## 5. As built, and the install runbook

**In the repo:**
- `lib/staging/`:
  - `env.ts`: the switches
  - `fixture.ts`: the allowlist, the seed and the scrub check
  - `reset.ts`: the in-place reset
- `scripts/staging.ts`, run as `pnpm staging:fixture` and
  `pnpm staging:reset`.
- `scripts/staging-deploy.sh`, run as `pnpm staging:deploy`.
- `POST /api/staging/reset` and the `/staging` page, both 404 off staging.
- `components/StagingBanner.tsx`.
- `infra/launchd/com.sprout.web-staging.plist`.
- The `sprout-staging` ingress rule in `infra/cloudflared/config.yml`.

**Install (Waylan, on the mini):**
1. Do the Cloudflare steps in 4.4: DNS route, Access app, and one-time PIN
   login.
2. Clone `main` into the staging checkout and install. Run every later
   step from there:
   ```bash
   git clone https://github.com/wtrieu/sprout.git ~/repos/sprout-staging
   ```
   ```bash
   cd ~/repos/sprout-staging && pnpm install --frozen-lockfile
   ```
3. Build the fixture from prod's DB. Prod is only read:
   ```bash
   pnpm staging:fixture -- --tester-email <tester email> --prod ~/repos/sprout/data/sprout.db
   ```
   If it stops with "scrub check failed", a prod email or child name is in
   copied content. The message names the table, column and row; fix or
   drop that row, or leave the table out of the allowlist.
4. Create the staging DB:
   ```bash
   pnpm staging:reset
   ```
5. Build:
   ```bash
   pnpm staging:deploy
   ```
6. Copy the plist to `~/Library/LaunchAgents/` and replace
   `CHANGE_ME_TESTER_EMAIL` with the same email. Then load it:
   ```bash
   launchctl load -w ~/Library/LaunchAgents/com.sprout.web-staging.plist
   ```
7. Make sure prod's checkout has the `sprout-staging` rule in
   `~/repos/sprout/infra/cloudflared/config.yml` (it arrives with `main`;
   while that checkout is on a branch without it, take just that file with
   `git -C ~/repos/sprout checkout origin/main -- infra/cloudflared/config.yml`).
   Then restart the tunnel. Prod drops for a few seconds:
   ```bash
   launchctl kickstart -k gui/$(id -u)/com.sprout.cloudflared
   ```

**Updating staging:** `pnpm staging:deploy` moves the staging checkout to
the latest `main`, builds and restarts. It refuses if the checkout has
local changes. Pass a ref (`origin/<branch>`) to serve a pushed branch.
Rebuild the fixture (step 3) only when you want fresher maps.

**Checks after setup:**
1. `curl -H 'cf-access-authenticated-user-email: nobody@example.com' 127.0.0.1:3110/atlas`
   returns 403, and the tester email returns 200.
2. In a clean browser profile, the tester email gets past Access on
   staging and is refused by Access on prod.
3. Muse runs one pass:
   1. reset from `/staging`
   2. open the atlas and a map
   3. read a node
   4. open the Look panel
   5. equip the Wanderer's hood, then take it off, and the chosen hair
      comes back
   6. open the chest and see the class offer
   7. file a practice issue and close it

**What has been verified (2026-12-14):**
- The unit tests: allowlist, scrub, seed, reset (including against a
  fixture one migration behind), the reset route, the spawn guard, and the
  staging auth and email overrides.
- A real fixture build from a read-only backup of prod, which passed the
  scrub check.
- This branch's build run as staging on 3110, with a `.env.local` that
  turned the bypass on, where:
  - 401 with no identity, 403 off the allowlist, 200 for the tester
  - new map refused with 503
  - hood on and off
  - chest opened
  - reset restored the look
- Not yet verified: Cloudflare and a real browser. Those come after
  install.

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

## 8. Found while building (2026-12-14)

1. **Prod ignores the identity Access sends.** The prod checkout's
   `apps/web/.env.local` sets `DEV_BYPASS_AUTH=true`. `next start` loads
   it, and `com.sprout.web.plist` doesn't override it, so prod treats
   *every* request as the first `ALLOWED_EMAILS` entry (the owner). A
   request carrying the tester's email got 200 and came back as the
   owner's character.
   - Cloudflare Access is therefore prod's only gate, and the
     `ALLOWED_EMAILS` "second lock" in 4.4 step 5 isn't active today.
   - Every household member and every MCP client reaches prod as the
     owner's player.
   - Staging is protected (the plist pins and the code override). **Prod
     is unchanged by this PR.** Turning the bypass off there is a separate
     decision, because it changes who prod thinks each person is.
2. **A stray server on port 3101.** A `next-server` from
   `~/repos/sprout-review/apps/web` has been running since 2026-10-26 and
   listens on all interfaces (`*:3101`). Staging uses 3110 instead. That
   server is reachable from the LAN and probably isn't wanted.
3. **Fixed here: saving a look always reported an error.** The Look panel
   PATCHes `{ loadout }` alone, and `updatePlayer` then ran an empty
   `.set()`, which drizzle rejects ("No values to set"). The look saved,
   but the route answered 500 and the panel said "Couldn't save that
   look." `updatePlayer` now returns the row unchanged when there's nothing
   to set (`players/me/route.test.ts`).
