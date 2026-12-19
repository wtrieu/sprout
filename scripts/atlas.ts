/**
 * Atlas runner. Every piece of model work for the Atlas module runs here,
 * detached from the web process (spawned by the API routes, or run by hand),
 * on the headless `claude -p` path — Max subscription; ANTHROPIC_API_KEY is
 * stripped inside lib/stories/claudeCli.ts so a run can never bill the API.
 *
 *   pnpm --filter web run job:atlas draft-map --map <id>
 *   pnpm --filter web run job:atlas rung --node <id> --level <eli10|onepager|deepdive> [--force]
 *   pnpm --filter web run job:atlas preload --map <id> [--shard k --shards n]
 *   pnpm --filter web run job:atlas images (--map <id> | --all) [--force] [--shard k --shards n]
 *   pnpm --filter web run job:atlas prefetch --node <id>
 *   pnpm --filter web run job:atlas case --map <id> [--node <id>]
 *   pnpm --filter web run job:atlas living (--map <id> | --all) [--force]
 *   pnpm --filter web run job:atlas engine [--player <id>] [--window-days <n>]
 *   pnpm --filter web run job:atlas note [--force]
 *   pnpm --filter web run job:atlas kid --bookmark <id> [--stamp <ms>]
 *   pnpm --filter web run job:atlas greetings (--map <id> [--force] | --missing)
 *
 * Exit codes: 0 done · 1 usage or unexpected error · 2 the work itself failed
 * (the map/rung row carries the reason for the UI).
 */
import "./env";
import { eq } from "drizzle-orm";
import { db } from "../apps/web/src/db/client";
import { atlasMaps, atlasNodes } from "../apps/web/src/db/schema";
import { assignDisciplines } from "../apps/web/src/lib/atlas/disciplines";
import { runDraftMapJob } from "../apps/web/src/lib/atlas/draftMap";
import { draftMapGreetings, mapsMissingGreetings } from "../apps/web/src/lib/atlas/greetings";
import { activeMapId, runWeeklyFrontier } from "../apps/web/src/lib/atlas/frontier";
import { generateKidVersion } from "../apps/web/src/lib/atlas/kid";
import { classifyLiving } from "../apps/web/src/lib/atlas/living";
import { draftCase } from "../apps/web/src/lib/atlas/cases";
import { backfillImages, imageCoverage, maybeNotifyMapReady, preloadMap } from "../apps/web/src/lib/atlas/preload";
import { prefetchFromNode } from "../apps/web/src/lib/atlas/prefetch";
import { runEngine } from "../apps/web/src/lib/atlas/game/engine";
import { ensureRung, isRungLevel } from "../apps/web/src/lib/atlas/rungs";
import { spawnPreloadShards } from "../apps/web/src/lib/atlas/runner";
import { mapsWithAnchoredSeeds, placePendingSeeds } from "../apps/web/src/lib/atlas/seeds";

const args = process.argv.slice(2);
const sub = args[0];
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const has = (name: string): boolean => args.includes(`--${name}`);

// Seed placement is best-effort: a hiccup there must not sink a map draft or
// the weekly note, so the seed just stays pending for the next run.
const placeSeeds = async (mapId: number): Promise<void> => {
  let attached: Awaited<ReturnType<typeof placePendingSeeds>>["attached"] = [];
  try {
    ({ attached } = await placePendingSeeds(db, mapId, { log: (msg) => console.log(msg) }));
  } catch (err) {
    console.error(`seed placement failed: ${err instanceof Error ? err.message : err}`);
  }
  // A child's find (PR-M3) is for showing to a toddler: write its pages now,
  // the one-pager (an eli10 is written from it) and then the eli10, so the
  // kid-sized version is waiting in the morning. Best effort, like placement.
  for (const { nodeId } of attached.filter((a) => a.forChild)) {
    for (const level of ["onepager", "eli10"] as const) {
      try {
        await ensureRung(db, nodeId, level);
      } catch (err) {
        console.error(`child find #${nodeId}: ${level} failed: ${err instanceof Error ? err.message : err}`);
        break;
      }
    }
  }
};

const usage = (): never => {
  console.error(
    [
      "usage:",
      "  job:atlas draft-map --map <id>",
      "  job:atlas rung --node <id> --level <eli10|onepager|deepdive> [--force]",
      "  job:atlas preload --map <id> [--shard <k> --shards <n>]",
      "  job:atlas images (--map <id> | --all) [--force] [--shard <k> --shards <n>]",
      "  job:atlas prefetch --node <id>",
      "  job:atlas case --map <id> [--node <id>]",
      "  job:atlas living (--map <id> | --all) [--force]",
      "  job:atlas disciplines --map <id> [--force]",
      "  job:atlas engine [--player <id>] [--window-days <n>]",
      "  job:atlas note [--force]",
      "  job:atlas kid --bookmark <id> [--stamp <ms>]",
      "  job:atlas greetings (--map <id> [--force] | --missing)",
    ].join("\n"),
  );
  process.exit(1);
};

const main = async (): Promise<number> => {
  const startedAt = new Date().toISOString();
  switch (sub) {
    case "draft-map": {
      const mapId = Number(flag("map"));
      if (!Number.isInteger(mapId)) usage();
      console.log(`atlas draft-map #${mapId} starting ${startedAt}`);
      // The job also promotes the oldest queued map when it ends (success or
      // failure), so queued drafts start whether this run came from the API
      // or from a hand-run command.
      const res = await runDraftMapJob(db, mapId, {
        onReady: async () => {
          // Captured seeds find their place in the fresh map before the
          // one-pagers are queued, so an attached node is preloaded with the rest.
          await placeSeeds(mapId);
          // The map is browsable fog now; the one-pagers (and the ready email)
          // land in the background.
          const shards = spawnPreloadShards(mapId);
          console.log(`spawned ${shards} preload shards for map #${mapId}`);
          // Persona greetings for this field, while the shards write. Best-
          // effort: a failure leaves the template lines speaking alone.
          draftMapGreetings(db, mapId, { log: (msg) => console.log(msg) });
        },
      });
      return res.ok ? 0 : 2;
    }
    case "preload": {
      const mapId = Number(flag("map"));
      const shard = Number(flag("shard") ?? 0);
      const shards = Number(flag("shards") ?? 1);
      if (!Number.isInteger(mapId)) usage();
      console.log(`atlas preload #${mapId} shard ${shard}/${shards} starting ${startedAt}`);
      const res = await preloadMap(db, mapId, { shard, shards });
      return res.failed > 0 ? 2 : 0;
    }
    case "images": {
      // M4a: one images-only call per ready one-pager with no verified image.
      // Run shards side by side (--shard k --shards n) to go faster.
      const all = has("all");
      const mapId = Number(flag("map"));
      if (all === Number.isInteger(mapId)) usage();
      const shard = Number(flag("shard") ?? 0);
      const shards = Number(flag("shards") ?? 1);
      const mapIds = all
        ? db.select({ id: atlasMaps.id }).from(atlasMaps).where(eq(atlasMaps.status, "ready")).all().map((m) => m.id)
        : [mapId];
      console.log(`atlas images ${all ? "--all" : `#${mapId}`} shard ${shard}/${shards} starting ${startedAt}`);
      let failed = 0;
      for (const id of mapIds) {
        const before = imageCoverage(db, id);
        const res = await backfillImages(db, id, { shard, shards, force: has("force") });
        const after = imageCoverage(db, id);
        failed += res.failed;
        console.log(
          `map #${id}: ${before.withImage}/${before.ready} → ${after.withImage}/${after.ready} pages with an image (asked ${res.asked}: ${res.verified} verified, ${res.rejected} rejected, ${res.failed} failed; ${res.skipped} skipped after an earlier rejection)`,
        );
      }
      return failed > 0 ? 2 : 0;
    }
    case "case": {
      // M4b by hand: draft one case on a map, optionally around a node's image.
      const mapId = Number(flag("map"));
      const nodeFlag = flag("node");
      const nodeId = nodeFlag === undefined ? undefined : Number(nodeFlag);
      if (!Number.isInteger(mapId) || (nodeId !== undefined && !Number.isInteger(nodeId))) usage();
      console.log(`atlas case on map #${mapId}${nodeId ? ` node #${nodeId}` : ""} starting ${startedAt}`);
      const res = draftCase(db, mapId, { nodeId });
      if (res.status === "no-artifact") return 2;
      return res.status === "ready" ? 0 : 2;
    }
    case "living": {
      // M4c: tag each thinker living / dead / unsure (null), one call per map.
      // Only untagged thinkers are asked unless --force.
      const all = has("all");
      const mapId = Number(flag("map"));
      if (all === Number.isInteger(mapId)) usage();
      const mapIds = all
        ? db.select({ id: atlasMaps.id }).from(atlasMaps).where(eq(atlasMaps.status, "ready")).all().map((m) => m.id)
        : [mapId];
      console.log(`atlas living ${all ? "--all" : `#${mapId}`} starting ${startedAt}`);
      let failed = 0;
      for (const id of mapIds) {
        try {
          const res = classifyLiving(db, id, { force: has("force") });
          console.log(
            `map #${id}: asked ${res.asked} → ${res.dead} dead (can be met), ${res.living} living, ${res.unsure} unsure`,
          );
        } catch (err) {
          failed += 1;
          console.error(`map #${id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return failed > 0 ? 2 : 0;
    }
    case "prefetch": {
      // Likely-next prefetch: on a node visit, draft the missing eli10 +
      // one-pager rungs of the next few unvisited nodes (never deep dives).
      // Spawned detached by the visit route via runner.spawnNodePrefetch.
      const nodeId = Number(flag("node"));
      if (!Number.isInteger(nodeId)) usage();
      console.log(`atlas prefetch from node #${nodeId} starting ${startedAt}`);
      const res = await prefetchFromNode(db, nodeId, { log: (msg) => console.log(msg) });
      console.log(`prefetch summary: ${res.drafted} drafted, ${res.skipped} skipped, ${res.failed} failed`);
      return res.failed > 0 ? 2 : 0;
    }
    case "disciplines": {
      // Backfill discipline tags on a map drafted before PR-C (new maps are
      // tagged at draft time). One classification call per branch.
      const mapId = Number(flag("map"));
      if (!Number.isInteger(mapId)) usage();
      console.log(`atlas disciplines #${mapId} starting ${startedAt}`);
      const res = assignDisciplines(db, mapId, { force: has("force") });
      return res.unknownTitles.length > 0 ? 2 : 0;
    }
    case "engine": {
      // The nightly achievement pass (PR-D): base-rule sweep + one model
      // call per player over the window's events. launchd runs it at 04:30
      // (com.sprout.atlas-engine.plist); the flags are for test runs.
      const player = flag("player");
      const windowDays = flag("window-days");
      if (player !== undefined && !Number.isInteger(Number(player))) usage();
      if (windowDays !== undefined && !(Number(windowDays) > 0)) usage();
      console.log(`atlas engine starting ${startedAt}`);
      // Discoveries charted in conversation (PR-M2) are anchored to a map;
      // place them overnight rather than waiting for Wednesday's note.
      // Unanchored web captures keep waiting for the note.
      if (player === undefined) {
        for (const mapId of mapsWithAnchoredSeeds(db)) await placeSeeds(mapId);
      }
      const res = runEngine(db, {
        playerId: player === undefined ? undefined : Number(player),
        windowDays: windowDays === undefined ? undefined : Number(windowDays),
        log: (msg) => console.log(msg),
      });
      console.log(
        `engine run #${res.runId}: ${res.status}, ${res.grants} grant(s), window ${res.windowStart.toISOString()} → ${res.windowEnd.toISOString()}${res.error ? `, error: ${res.error}` : ""}`,
      );
      return res.status === "ready" ? 0 : 2;
    }
    case "note": {
      // The weekly frontier note (PR2): pick, pre-draft both rungs, deliver
      // per the atlasDelivery setting. launchd runs it Wednesdays 06:30
      // (com.sprout.atlas.plist); --force adds a second pick for the week.
      console.log(`atlas note starting ${startedAt}`);
      // Seeds are placed first so a freshly attached node can win the week.
      const seedMap = activeMapId(db);
      if (seedMap !== null) await placeSeeds(seedMap);
      const res = await runWeeklyFrontier(db, { force: has("force"), log: (msg) => console.log(msg) });
      return res.status === "failed" ? 2 : 0;
    }
    case "kid": {
      // The kid version of a bookmark (PR3); the bookmark row is the status
      // the UI polls. Spawned by POST /api/atlas/bookmarks and the PATCH regenerate.
      // --stamp <ms> is the claim's kidStartedAt (kid.spawnKidJob): the job
      // writes only while the row still carries it. Omitted by hand: the job
      // claims the row itself.
      const bookmarkId = Number(flag("bookmark"));
      const rawStamp = flag("stamp");
      const stampMs = rawStamp === undefined ? undefined : Number(rawStamp);
      if (!Number.isInteger(bookmarkId)) usage();
      if (stampMs !== undefined && !Number.isInteger(stampMs)) usage();
      console.log(`atlas kid for bookmark #${bookmarkId} starting ${startedAt}`);
      const res = await generateKidVersion(db, bookmarkId, {
        log: (msg) => console.log(msg),
        stamp: stampMs === undefined ? undefined : new Date(stampMs),
      });
      return res.ok ? 0 : 2;
    }
    case "greetings": {
      // Model-written persona greetings for a map's field. New maps get them
      // right after drafting; --missing backfills every ready map without.
      const ids = has("missing") ? mapsMissingGreetings(db) : [Number(flag("map"))];
      if (!ids.every((id) => Number.isInteger(id))) usage();
      console.log(`atlas greetings for ${ids.length} map(s) starting ${startedAt}`);
      let failed = 0;
      for (const id of ids) {
        const res = draftMapGreetings(db, id, { force: has("force"), log: (msg) => console.log(msg) });
        if (!res.ok) failed += 1;
        else if (res.status === "exists") console.log(`map #${id} already has greetings (--force to redraft)`);
      }
      return failed > 0 ? 2 : 0;
    }
    case "rung": {
      const nodeId = Number(flag("node"));
      const level = flag("level") ?? "";
      if (!Number.isInteger(nodeId) || !isRungLevel(level)) usage();
      console.log(`atlas rung ${level} for node #${nodeId} starting ${startedAt}`);
      const res = await ensureRung(db, nodeId, level, { force: has("force") });
      // A click job can be the map's last missing rung (e.g. during a
      // backfill), so it gets the same "map is ready" claim a preload shard
      // does. Idempotent: notified_at guards against a second email.
      const node = db.select({ mapId: atlasNodes.mapId }).from(atlasNodes).where(eq(atlasNodes.id, nodeId)).get();
      if (node) await maybeNotifyMapReady(db, node.mapId, { log: (msg) => console.log(msg) });
      return res.ok ? 0 : 2;
    }
    default:
      return usage();
  }
};

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
