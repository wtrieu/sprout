import path from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/client", async () => {
  const schema = await import("@/db/schema");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = OFF");
  const db = drizzle(sqlite, { schema });
  migrate(db, {
    migrationsFolder: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../db/migrations"),
  });
  return { db, schema };
});
vi.mock("@/lib/auth", () => ({
  getAuthenticatedEmail: (req: Request) => req.headers.get("x-test-email"),
}));

import { db } from "@/db/client";
import { atlasEvents, atlasItems, atlasPlayers } from "@/db/schema";
import { parseLoadout } from "@/lib/atlas/game/loadout";
import { createPlayer } from "@/lib/atlas/players";
import { PATCH } from "./route";

const EMAIL = "me@x.y";
const patch = (body: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/atlas/players/me", {
      method: "PATCH",
      headers: { "x-test-email": EMAIL },
      body: JSON.stringify(body),
    }),
  );

describe("PATCH /api/atlas/players/me", () => {
  let playerId: number;
  beforeEach(() => {
    db.delete(atlasItems).run();
    db.delete(atlasEvents).run();
    db.delete(atlasPlayers).run();
    const created = createPlayer(db, { email: EMAIL, name: "Me", persona: "cartographer" });
    if (!created.ok) throw new Error(created.error);
    playerId = created.player.id;
    db.insert(atlasItems).values({ playerId, kind: "sprite_part", ref: "hair-hood" }).run();
  });

  // The Look panel sends { loadout } alone: no name or persona to update.
  it("saves a loadout-only patch (headwear) with 200", async () => {
    const res = await patch({ loadout: { sprite: { hair: "hair-hood" } } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.player.name).toBe("Me");
    const row = db.select().from(atlasPlayers).where(eq(atlasPlayers.id, playerId)).get()!;
    expect(parseLoadout(row.loadout)?.sprite.hair).toBe("hair-hood");
  });

  it("still renames", async () => {
    const res = await patch({ name: "Renamed" });
    expect(res.status).toBe(200);
    expect((await res.json()).player.name).toBe("Renamed");
  });
});
