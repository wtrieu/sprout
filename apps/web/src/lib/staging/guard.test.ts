import path from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => [] as string[][]);
vi.mock("node:child_process", () => ({
  spawn: (_cmd: string, args: string[]) => {
    spawned.push(args);
    return { unref: () => {} };
  },
}));
vi.mock("@/db/client", async () => {
  const schema = await import("@/db/schema");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = OFF");
  const db = drizzle(sqlite, { schema });
  migrate(db, {
    migrationsFolder: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../db/migrations"),
  });
  return { db, schema, dbPath: ":memory:" };
});

import { spawnAtlasJob } from "@/lib/atlas/runner";
import { POST as createMap } from "@/app/api/atlas/maps/route";
import { POST as runJobs } from "@/app/api/jobs/run/route";
import { JOBS_DISABLED_MESSAGE } from "./env";

const post = (url: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body) });

describe("SPROUT_SPAWN_JOBS=off", () => {
  beforeEach(() => {
    spawned.length = 0;
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("spawnAtlasJob skips the spawn", () => {
    vi.stubEnv("SPROUT_SPAWN_JOBS", "off");
    spawnAtlasJob(["prefetch", "--node", "1"]);
    expect(spawned).toEqual([]);
  });

  it("spawnAtlasJob spawns when the switch is unset (prod)", () => {
    spawnAtlasJob(["prefetch", "--node", "1"]);
    expect(spawned).toEqual([["run", "job:atlas", "prefetch", "--node", "1"]]);
  });

  it("explicit generate routes answer 503 and create nothing", async () => {
    vi.stubEnv("SPROUT_SPAWN_JOBS", "off");
    const map = await createMap(post("/api/atlas/maps", { title: "Birds" }));
    expect(map.status).toBe(503);
    expect((await map.json()).error).toBe(JOBS_DISABLED_MESSAGE);
    const jobs = await runJobs(post("/api/jobs/run", {}));
    expect(jobs.status).toBe(503);
    expect(spawned).toEqual([]);
  });
});
