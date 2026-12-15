import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/client", async () => {
  const schema = await import("@/db/schema");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = OFF");
  const db = drizzle(sqlite, { schema });
  migrate(db, {
    migrationsFolder: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../db/migrations"),
  });
  // Named like a staging DB so resetFromFixture's path check passes.
  return { db, schema, dbPath: "/srv/data/staging/sprout.db" };
});

import { db } from "@/db/client";
import { atlasPlayers } from "@/db/schema";
import { buildFixture } from "@/lib/staging/fixture";
import { GET, POST } from "./route";

describe("/api/staging/reset", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("does not exist outside staging", async () => {
    expect((await POST()).status).toBe(404);
    expect(GET().status).toBe(404);
  });

  it("restores the fixture on staging", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staging-route-"));
    try {
      const prod = path.join(dir, "prod.db");
      const p = new Database(prod);
      p.close();
      const { out } = buildFixture({
        prodPath: prod,
        outPath: path.join(dir, "staging", "fixture.db"),
        testerEmail: "tester@x.y",
      });
      vi.stubEnv("SPROUT_ENV", "staging");
      vi.stubEnv("STAGING_FIXTURE_PATH", out);
      vi.spyOn(console, "log").mockImplementation(() => {});

      const res = await POST();
      expect(res.status).toBe(200);
      expect(db.select().from(atlasPlayers).all().map((r) => r.email)).toContain("tester@x.y");
      expect((await GET().json()).fixtureBuiltAt).not.toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
