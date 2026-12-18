/**
 * Staging fixture and reset (docs/muse-tester.md).
 *
 *   pnpm staging:fixture -- --tester-email <email> [--prod <db>] [--out <db>]
 *       Build data/staging/fixture.db from prod: allowlisted tables plus the
 *       synthetic household. Prod is attached and only read.
 *       (--tester-email may come from STAGING_TESTER_EMAIL instead.)
 *
 *   pnpm staging:reset [-- --db <db>] [--fixture <db>]
 *       Migrate the staging DB and restore it to the fixture, in place.
 *       Refuses any DB that is not in a `staging` directory.
 *
 * Paths are relative to apps/web (pnpm --filter web runs scripts there).
 * Deliberately does NOT import db/client: that would open DATABASE_URL,
 * which may be prod.
 */
import "./env";
import Database from "better-sqlite3";
import path from "node:path";
import { buildFixture } from "../apps/web/src/lib/staging/fixture";
import { defaultFixturePath, resetFromFixture } from "../apps/web/src/lib/staging/reset";

const [cmd, ...rest] = process.argv.slice(2).filter((a) => a !== "--");

const flag = (name: string): string | undefined => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

const abs = (p: string): string => path.resolve(process.cwd(), p);

const main = () => {
  if (cmd === "fixture") {
    const testerEmail = flag("tester-email") ?? process.env.STAGING_TESTER_EMAIL;
    if (!testerEmail || !testerEmail.includes("@")) {
      throw new Error("pass --tester-email <email> (or set STAGING_TESTER_EMAIL)");
    }
    const res = buildFixture({
      prodPath: abs(flag("prod") ?? "../../data/sprout.db"),
      outPath: abs(flag("out") ?? defaultFixturePath()),
      testerEmail,
    });
    console.log(`Built ${res.out}`);
    for (const [t, n] of Object.entries(res.copied)) console.log(`  ${t}: ${n}`);
    console.log(`  tester player id ${res.testerId}, child id ${res.childId}`);
    return;
  }
  if (cmd === "reset") {
    const dbPath = abs(flag("db") ?? "../../data/staging/sprout.db");
    const sqlite = new Database(dbPath);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("busy_timeout = 5000");
    try {
      const res = resetFromFixture(sqlite, { dbPath, fixturePath: flag("fixture") && abs(flag("fixture")!) });
      console.log(`Reset ${dbPath} from ${res.fixture} (built ${res.fixtureBuiltAt.toISOString()}): ${res.tables} tables, ${res.rows} rows`);
    } finally {
      sqlite.close();
    }
    return;
  }
  throw new Error("usage: staging.ts fixture|reset (see the header of scripts/staging.ts)");
};

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
