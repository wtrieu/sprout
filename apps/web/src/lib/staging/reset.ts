/**
 * Reset the staging DB to the fixture (docs/muse-tester.md §4.3), in place on
 * the live connection: no restart, and no file swapped out from under an
 * open handle. Shared by POST /api/staging/reset and `pnpm staging:reset`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { copyTables, migrateSqlite, tablesOf } from "./fixture";
import { isStagingDbPath } from "./env";

export const defaultFixturePath = (): string =>
  path.resolve(process.cwd(), process.env.STAGING_FIXTURE_PATH ?? "../../data/staging/fixture.db");

export type ResetResult = { tables: number; rows: number; fixture: string; fixtureBuiltAt: Date };

/**
 * 0. Migrate the staging DB itself.
 * 1. Copy the fixture to a temp file and migrate the copy, so an older
 *    fixture still matches today's schema.
 * 2. Attach it and, FKs off, replace every table's rows (shared columns
 *    only) plus the AUTOINCREMENT counters, in one transaction.
 * 3. FKs back on and checked.
 *
 * Refuses unless `dbPath` is a staging DB (a file in a `staging` directory).
 */
export const resetFromFixture = (
  sqlite: Database.Database,
  opts: { dbPath: string; fixturePath?: string; migrationsFolder?: string },
): ResetResult => {
  if (!isStagingDbPath(opts.dbPath)) {
    throw new Error(`refusing to reset ${opts.dbPath}: not a staging DB (expected …/staging/<file>.db)`);
  }
  const fixture = opts.fixturePath ?? defaultFixturePath();
  if (!fs.existsSync(fixture)) throw new Error(`no fixture at ${fixture}; run pnpm staging:fixture first`);

  // Bring the staging DB itself up to date first (a deploy may have added
  // migrations since the last reset). Already-applied migrations are no-ops.
  migrateSqlite(sqlite, opts.migrationsFolder);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprout-staging-"));
  const tmp = path.join(dir, "fixture.db");
  try {
    fs.copyFileSync(fixture, tmp);
    const copy = new Database(tmp);
    try {
      migrateSqlite(copy, opts.migrationsFolder);
    } finally {
      copy.close();
    }

    sqlite.prepare("ATTACH DATABASE ? AS fixture").run(tmp);
    try {
      const tables = tablesOf(sqlite, "main");
      sqlite.pragma("foreign_keys = OFF");
      try {
        sqlite.transaction(() => {
          copyTables(sqlite, "fixture", tables);
          const hasSeq = (schemaName: string) =>
            sqlite
              .prepare(`SELECT 1 FROM ${schemaName}.sqlite_master WHERE name = 'sqlite_sequence'`)
              .get() !== undefined;
          if (hasSeq("main")) {
            sqlite.prepare("DELETE FROM main.sqlite_sequence").run();
            if (hasSeq("fixture")) {
              sqlite.prepare("INSERT INTO main.sqlite_sequence SELECT * FROM fixture.sqlite_sequence").run();
            }
          }
        })();
      } finally {
        sqlite.pragma("foreign_keys = ON");
      }
      const violations = sqlite.pragma("foreign_key_check") as unknown[];
      if (violations.length > 0) throw new Error(`foreign_key_check: ${JSON.stringify(violations.slice(0, 5))}`);
      const rows = tables.reduce(
        (n, t) => n + (sqlite.prepare(`SELECT count(*) AS n FROM main."${t}"`).get() as { n: number }).n,
        0,
      );
      return { tables: tables.length, rows, fixture, fixtureBuiltAt: fs.statSync(fixture).mtime };
    } finally {
      sqlite.prepare("DETACH DATABASE fixture").run();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
