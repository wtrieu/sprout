import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import type { DB } from "../../db/client";
import { seedWorld } from "../atlas/game/testkit";
import { equipLoadout, parseLoadout } from "../atlas/game/loadout";
import { pendingFor } from "../atlas/game/pending";
import { isStagingDbPath } from "./env";
import {
  ANCHOR_EMAIL,
  CHEST_SLUG,
  FIXTURE_CHILD,
  FIXTURE_TABLES,
  TESTER_NAME,
  buildFixture,
  defaultMigrationsFolder,
  migrateSqlite,
  tablesOf,
} from "./fixture";
import { resetFromFixture } from "./reset";

const TESTER = "tester+muse@x.y";
const OWNER = "owner@x.y";
const REAL_CHILD = "Ada";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "staging-test-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const open = (file: string) => {
  const sqlite = new Database(file);
  return { sqlite, db: drizzle(sqlite, { schema }) as unknown as DB };
};

/** A small "prod": one ready map with a one-pager, plus private household rows. */
const makeProd = (opts: { plantName?: boolean } = {}): string => {
  const file = path.join(dir, "prod.db");
  const { sqlite, db } = open(file);
  migrateSqlite(sqlite);
  const world = seedWorld(db, 2, 3);
  db.insert(schema.atlasRungs)
    .values({
      nodeId: world.all[0]!,
      level: "onepager",
      status: "ready",
      bodyMd: opts.plantName ? `A page written for ${REAL_CHILD} and her blocks.` : "A plain page.",
    })
    .run();
  const child = db.insert(schema.children).values({ name: REAL_CHILD, dob: "2023-05-01" }).returning().get();
  db.insert(schema.journalEntries)
    .values({ childId: child.id, kind: "note", content: "private note", ageMonths: 30 })
    .run();
  db.insert(schema.atlasPlayers).values({ email: OWNER, name: "Owner", persona: "cartographer" }).run();
  sqlite.close();
  return file;
};

const build = (prod: string, out = path.join(dir, "staging", "fixture.db"), migrationsFolder?: string) =>
  buildFixture({ prodPath: prod, outPath: out, testerEmail: TESTER, migrationsFolder });

describe("isStagingDbPath", () => {
  it("accepts only a file inside a directory named staging", () => {
    expect(isStagingDbPath("/srv/data/staging/sprout.db")).toBe(true);
    expect(isStagingDbPath("/srv/data/sprout.db")).toBe(false);
    expect(isStagingDbPath("/srv/staging-ish/sprout.db")).toBe(false);
  });
});

describe("FIXTURE_TABLES", () => {
  it("never lists a household or per-player table", () => {
    const privateTables = [
      "children",
      "journal_entries",
      "chat_sessions",
      "chat_messages",
      "digests",
      "visit_preps",
      "research_briefs",
      "stories",
      "story_pages",
      "characters",
      "interests",
      "activities",
      "atlas_players",
      "atlas_events",
      "atlas_bookmarks",
      "atlas_frontier_picks",
    ];
    for (const t of privateTables) expect(FIXTURE_TABLES).not.toContain(t);
  });
});

describe("buildFixture", () => {
  it("copies allowlisted tables only and seeds the synthetic household", () => {
    const res = build(makeProd());
    expect(res.copied.atlas_maps).toBe(1);
    expect(res.copied.atlas_rungs).toBe(1);

    const { sqlite, db } = open(res.out);
    // A table that is not on the allowlist arrives empty: the real child and
    // the journal stay behind; only the synthetic child exists.
    expect(db.select().from(schema.journalEntries).all()).toHaveLength(0);
    expect(db.select().from(schema.children).all().map((c) => c.name)).toEqual([FIXTURE_CHILD]);
    // The owner's player is not copied; the anchor and the tester are seeded.
    const players = db.select().from(schema.atlasPlayers).all();
    expect(players.map((p) => p.email).sort()).toEqual([ANCHOR_EMAIL, TESTER].sort());
    const tester = players.find((p) => p.email === TESTER)!;
    expect(tester.name).toBe(TESTER_NAME);
    expect(parseLoadout(tester.loadout)?.sprite.hair).toBe("hair-crop");

    // Headwear is owned and wearable.
    const equipped = equipLoadout(db, tester.id, { sprite: { hair: "hair-hood" } });
    expect(equipped.ok).toBe(true);
    // One closed chest and one queued offer wait on the map screen.
    const pending = pendingFor(db, tester.id);
    expect(pending.achievements.map((a) => a.slug)).toContain(CHEST_SLUG);
    expect(pending.offer).not.toBeNull();
    sqlite.close();
  });

  it("never writes to prod", () => {
    const prod = makeProd();
    const before = fs.readFileSync(prod);
    build(prod);
    expect(fs.readFileSync(prod).equals(before)).toBe(true);
  });

  it("fails, and leaves no fixture, when a prod child name leaks into copied content", () => {
    const out = path.join(dir, "staging", "fixture.db");
    expect(() => build(makeProd({ plantName: true }), out)).toThrow(/scrub check failed.*atlas_rungs\.body_md/);
    expect(fs.existsSync(out)).toBe(false);
  });

  it("refuses to write over the prod DB", () => {
    const prod = makeProd();
    expect(() => build(prod, prod)).toThrow(/prod DB path/);
  });
});

describe("resetFromFixture", () => {
  const stagingDb = () => path.join(dir, "staging", "sprout.db");

  it("refuses a DB outside a staging directory", () => {
    const prod = makeProd();
    const { sqlite } = open(prod);
    expect(() => resetFromFixture(sqlite, { dbPath: prod, fixturePath: path.join(dir, "x.db") })).toThrow(
      /not a staging DB/,
    );
    sqlite.close();
  });

  it("creates a fresh staging DB from the fixture, then restores it after a test run", () => {
    const fixture = build(makeProd()).out;
    const { sqlite, db } = open(stagingDb());
    resetFromFixture(sqlite, { dbPath: stagingDb(), fixturePath: fixture });

    const tester = () => db.select().from(schema.atlasPlayers).where(eq(schema.atlasPlayers.email, TESTER)).get()!;
    const before = tester().loadout;
    // A test run: wear the hood, rename, delete the map, drop an item.
    equipLoadout(db, tester().id, { sprite: { hair: "hair-hood" } });
    db.update(schema.atlasPlayers).set({ name: "Renamed" }).where(eq(schema.atlasPlayers.id, tester().id)).run();
    db.delete(schema.atlasMaps).run();
    db.delete(schema.atlasItems).where(eq(schema.atlasItems.ref, "outfit-vest-rare")).run();

    const res = resetFromFixture(sqlite, { dbPath: stagingDb(), fixturePath: fixture });
    expect(res.rows).toBeGreaterThan(0);
    expect(tester().loadout).toBe(before);
    expect(tester().name).toBe(TESTER_NAME);
    expect(db.select().from(schema.atlasMaps).all()).toHaveLength(1);
    expect(db.select().from(schema.atlasItems).where(eq(schema.atlasItems.ref, "outfit-vest-rare")).all()).toHaveLength(1);
    // New rows after a reset do not collide with restored ids.
    const id = db.insert(schema.atlasSeeds).values({ text: "x", kind: "idea" }).returning().get().id;
    expect(id).toBeGreaterThan(0);
    sqlite.close();
  });

  it("restores a fixture built one migration behind the current schema", () => {
    // A migrations folder without the newest migration stands in for an old fixture.
    const full = defaultMigrationsFolder();
    const older = path.join(dir, "migrations-older");
    fs.cpSync(full, older, { recursive: true });
    const journalPath = path.join(older, "meta", "_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    const last = journal.entries.pop()!;
    fs.writeFileSync(journalPath, JSON.stringify(journal));
    fs.rmSync(path.join(older, `${last.tag}.sql`));

    const fixture = build(makeProd(), path.join(dir, "staging", "fixture.db"), older).out;
    const { sqlite, db } = open(stagingDb());
    const res = resetFromFixture(sqlite, { dbPath: stagingDb(), fixturePath: fixture, migrationsFolder: full });
    expect(res.tables).toBe(tablesOf(sqlite).length);
    expect(db.select().from(schema.atlasPlayers).where(eq(schema.atlasPlayers.email, TESTER)).get()).toBeDefined();
    sqlite.close();
  });
});
