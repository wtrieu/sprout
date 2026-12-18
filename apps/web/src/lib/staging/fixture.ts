/**
 * The staging fixture (docs/muse-tester.md §4.2): a migrated DB holding the
 * shared Atlas content and reference corpus copied from prod, plus synthetic
 * household state for the tester. Nothing private by construction — tables
 * are copied from an ALLOWLIST, so a table added later stays out until
 * someone lists it here — and a scrub check fails the build if a prod email
 * or child name shows up anyway.
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { and, asc, eq } from "drizzle-orm";
import * as schema from "../../db/schema";
import type { DB } from "../../db/client";
import { logEvent } from "../atlas/events";
import { classDef, insertOffer } from "../atlas/game/classes";
import { lookToLoadout } from "../atlas/game/loadout";
import { createPlayer } from "../atlas/players";

/**
 * Tables copied from prod. Everything else (children, journal, chat, digests,
 * visit preps, research briefs, stories and their art, interests, activities,
 * user materials, jobs, every per-player and per-child Atlas table) is left
 * out. Add a table here only if it holds no household data.
 */
export const FIXTURE_TABLES = [
  // Shared Atlas content.
  "atlas_maps",
  "atlas_nodes",
  "atlas_rungs",
  "atlas_readings",
  "atlas_images",
  "atlas_seeds",
  // Reference corpus and lookup data.
  "sources",
  "documents",
  "chunks",
  "milestones",
  "growth_lms",
  "materials",
  "settings",
] as const;

/** Owns the legacy progress import, so the tester is never the first character. */
export const ANCHOR_EMAIL = "fixture-parent@sprout.invalid";
export const TESTER_NAME = "Muse (tester)";
export const FIXTURE_CHILD = "Pip";
export const CHEST_SLUG = "staging-closed-chest";

export const defaultMigrationsFolder = (): string =>
  path.resolve(process.cwd(), "src/db/migrations");

const q = (id: string): string => `"${id.replace(/"/g, '""')}"`;

const columnsOf = (sqlite: Database.Database, schemaName: string, table: string): string[] =>
  (sqlite.prepare(`PRAGMA ${schemaName}.table_info(${q(table)})`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  );

export const tablesOf = (sqlite: Database.Database, schemaName = "main"): string[] =>
  (
    sqlite
      .prepare(
        `SELECT name FROM ${schemaName}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '__drizzle_migrations' ORDER BY name`,
      )
      .all() as Array<{ name: string }>
  ).map((t) => t.name);

/**
 * Replace each table's rows in `main` with the rows of the attached schema
 * `from`, copying only the columns both sides have (so a source one migration
 * behind still copies). Caller owns the transaction and the FK pragma.
 */
export const copyTables = (sqlite: Database.Database, from: string, tables: readonly string[]): void => {
  const present = new Set(tablesOf(sqlite, from));
  for (const table of tables) {
    if (!present.has(table)) continue;
    const theirs = new Set(columnsOf(sqlite, from, table));
    const cols = columnsOf(sqlite, "main", table).filter((c) => theirs.has(c));
    if (cols.length === 0) continue;
    const list = cols.map(q).join(", ");
    sqlite.prepare(`DELETE FROM main.${q(table)}`).run();
    sqlite.prepare(`INSERT INTO main.${q(table)} (${list}) SELECT ${list} FROM ${from}.${q(table)}`).run();
  }
};

/** Migrate a raw connection, FKs off during the run (see src/db/migrate.ts). */
export const migrateSqlite = (sqlite: Database.Database, migrationsFolder = defaultMigrationsFolder()): void => {
  sqlite.pragma("foreign_keys = OFF");
  migrate(drizzle(sqlite), { migrationsFolder });
  sqlite.pragma("foreign_keys = ON");
};

const isoDateYearsAgo = (now: Date, years: number): string => {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
};

export type SeedResult = { childId: number; anchorId: number; testerId: number };

/**
 * The synthetic household: a 3-year-old, an anchor parent, and the tester
 * with a base look, a little progress, owned loot (headwear included), one
 * closed chest and one queued class offer.
 */
export const seedStaging = (db: DB, opts: { testerEmail: string; now?: Date }): SeedResult => {
  const now = opts.now ?? new Date();
  const child = db
    .insert(schema.children)
    .values({ name: FIXTURE_CHILD, dob: isoDateYearsAgo(now, 3) })
    .returning()
    .get();

  const anchor = createPlayer(db, { email: ANCHOR_EMAIL, name: "Fixture parent", persona: "protege" });
  if (!anchor.ok) throw new Error(`anchor player: ${anchor.error}`);

  const look = lookToLoadout({ sprite: { body: "body-default", hair: "hair-crop", outfit: "outfit-vest" } });
  if (!look.ok) throw new Error(`tester look: ${look.error}`);
  const tester = createPlayer(db, {
    email: opts.testerEmail,
    name: TESTER_NAME,
    persona: "cartographer",
    loadout: look.loadout,
  });
  if (!tester.ok) throw new Error(`tester player: ${tester.error}`);
  const playerId = tester.player.id;

  // A little progress on the first ready map: three nodes opened, a one-pager read.
  // Narrow selects: the seed may run against a fixture one migration behind.
  const map = db
    .select({ id: schema.atlasMaps.id })
    .from(schema.atlasMaps)
    .where(eq(schema.atlasMaps.status, "ready"))
    .orderBy(asc(schema.atlasMaps.id))
    .get();
  if (map) {
    const nodes = db
      .select({ id: schema.atlasNodes.id })
      .from(schema.atlasNodes)
      .where(eq(schema.atlasNodes.mapId, map.id))
      .orderBy(asc(schema.atlasNodes.position), asc(schema.atlasNodes.id))
      .limit(3)
      .all();
    for (const n of nodes) logEvent(db, { playerId, verb: "open_node", mapId: map.id, nodeId: n.id });
    const read = nodes.find((n) =>
      db
        .select({ id: schema.atlasRungs.id })
        .from(schema.atlasRungs)
        .where(
          and(
            eq(schema.atlasRungs.nodeId, n.id),
            eq(schema.atlasRungs.level, "onepager"),
            eq(schema.atlasRungs.status, "ready"),
          ),
        )
        .get(),
    );
    if (read) {
      logEvent(db, { playerId, verb: "read_rung", mapId: map.id, nodeId: read.id, data: { level: "onepager" } });
    }
  }

  // Loot in hand (no achievement = owned and revealed): headwear and an outfit.
  for (const ref of ["hair-hood", "outfit-vest-rare"]) {
    db.insert(schema.atlasItems).values({ playerId, achievementId: null, kind: "sprite_part", ref }).run();
  }

  // One closed chest: a queued achievement whose item stays locked until opened.
  const chest = db
    .insert(schema.atlasAchievements)
    .values({
      playerId,
      slug: CHEST_SLUG,
      title: "Test chest",
      flavor: "A chest left on staging for the tester to open.",
      source: "model",
      revealedAt: null,
    })
    .returning()
    .get();
  db.insert(schema.atlasItems)
    .values({ playerId, achievementId: chest.id, kind: "sprite_part", ref: "item-staff" })
    .run();

  // One queued class offer (revealed with the chest on the next map screen).
  const options = [classDef("analytic-scout"), classDef("empirical-scholar"), null];
  if (options[0] === null || options[1] === null) throw new Error("class ids changed; update the seed");
  insertOffer(db, playerId, 10, options);

  return { childId: child.id, anchorId: anchor.player.id, testerId: playerId };
};

export type ScrubHit = { table: string; column: string; rowid: number; term: string };

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Every text cell in `main` that contains a forbidden term: emails as plain
 * substrings, names as whole words (case-insensitive).
 */
export const scrubCheck = (
  sqlite: Database.Database,
  forbidden: { emails: string[]; names: string[] },
): ScrubHit[] => {
  const tests = [
    ...forbidden.emails.filter(Boolean).map((e) => ({ term: e, re: new RegExp(escapeRegExp(e), "i") })),
    ...forbidden.names
      .filter((n) => n.trim().length > 0)
      .map((n) => ({ term: n, re: new RegExp(`\\b${escapeRegExp(n.trim())}\\b`, "i") })),
  ];
  if (tests.length === 0) return [];
  const hits: ScrubHit[] = [];
  for (const table of tablesOf(sqlite)) {
    const cols = (
      sqlite.prepare(`PRAGMA main.table_info(${q(table)})`).all() as Array<{ name: string; type: string }>
    ).filter((c) => /TEXT|CHAR|CLOB/i.test(c.type) || c.type === "");
    for (const { name: column } of cols) {
      const rows = sqlite
        .prepare(`SELECT rowid AS rowid, ${q(column)} AS v FROM main.${q(table)} WHERE ${q(column)} IS NOT NULL`)
        .all() as Array<{ rowid: number; v: unknown }>;
      for (const r of rows) {
        if (typeof r.v !== "string") continue;
        for (const t of tests) if (t.re.test(r.v)) hits.push({ table, column, rowid: r.rowid, term: t.term });
      }
    }
  }
  return hits;
};

/** What prod knows about the household, read from the attached `prod` schema. */
const forbiddenTerms = (sqlite: Database.Database): { emails: string[]; names: string[] } => {
  const present = new Set(tablesOf(sqlite, "prod"));
  const emails = present.has("atlas_players")
    ? (sqlite.prepare("SELECT email FROM prod.atlas_players").all() as Array<{ email: string }>).map((r) => r.email)
    : [];
  const names = present.has("children")
    ? (sqlite.prepare("SELECT name FROM prod.children").all() as Array<{ name: string }>).map((r) => r.name)
    : [];
  return { emails, names };
};

export type BuildFixtureResult = SeedResult & { copied: Record<string, number>; out: string };

/**
 * Build the fixture at `outPath` from the prod DB at `prodPath` (attached,
 * only ever SELECTed from). Throws, and removes the half-built file, when the
 * scrub check or the FK check fails.
 */
export const buildFixture = (opts: {
  prodPath: string;
  outPath: string;
  testerEmail: string;
  migrationsFolder?: string;
  now?: Date;
}): BuildFixtureResult => {
  const out = path.resolve(opts.outPath);
  const prod = path.resolve(opts.prodPath);
  if (out === prod) throw new Error("the fixture path is the prod DB path");
  if (!fs.existsSync(prod)) throw new Error(`no prod DB at ${prod} (pass --prod <path to the prod sprout.db>)`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.building`;
  for (const f of [tmp, `${tmp}-journal`]) fs.rmSync(f, { force: true });

  const sqlite = new Database(tmp);
  try {
    migrateSqlite(sqlite, opts.migrationsFolder);
    sqlite.prepare("ATTACH DATABASE ? AS prod").run(prod);
    sqlite.pragma("foreign_keys = OFF");
    sqlite.transaction(() => copyTables(sqlite, "prod", FIXTURE_TABLES))();
    sqlite.pragma("foreign_keys = ON");
    const forbidden = forbiddenTerms(sqlite);
    sqlite.prepare("DETACH DATABASE prod").run();

    const db = drizzle(sqlite, { schema }) as unknown as DB;
    const seeded = db.transaction((tx) => seedStaging(tx as unknown as DB, { testerEmail: opts.testerEmail, now: opts.now }));

    const hits = scrubCheck(sqlite, forbidden);
    if (hits.length > 0) {
      const where = hits.slice(0, 20).map((h) => `${h.table}.${h.column} rowid ${h.rowid}`);
      throw new Error(
        `scrub check failed: ${hits.length} cell(s) hold a prod email or child name (${where.join(", ")})`,
      );
    }
    const violations = sqlite.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) throw new Error(`foreign_key_check: ${JSON.stringify(violations.slice(0, 5))}`);

    const copied: Record<string, number> = {};
    for (const t of FIXTURE_TABLES) {
      copied[t] = (sqlite.prepare(`SELECT count(*) AS n FROM ${q(t)}`).get() as { n: number }).n;
    }
    sqlite.close();
    fs.renameSync(tmp, out);
    return { ...seeded, copied, out };
  } catch (err) {
    if (sqlite.open) sqlite.close();
    fs.rmSync(tmp, { force: true });
    throw err;
  }
};
