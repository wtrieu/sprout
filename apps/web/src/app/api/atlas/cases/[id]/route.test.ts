import path from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
vi.mock("@/lib/auth", () => ({ getAuthenticatedEmail: () => "way@x.y" }));

import { db } from "@/db/client";
import { atlasCases, atlasImages, atlasMaps, atlasNodes } from "@/db/schema";
import { createPlayer } from "@/lib/atlas/players";
import { GET } from "./route";
import { POST } from "./file/route";

const SECRET_WHY = "SECRET-WHY the heavens weren't perfect.";
const SECRET_REVEAL = "SECRET-REVEAL mountains on the moon.";
let caseId = 0;

beforeAll(() => {
  createPlayer(db, { email: "way@x.y", name: "Way", persona: "cartographer" });
  const map = db.insert(atlasMaps).values({ title: "Science", status: "ready" }).returning().get();
  const node = db
    .insert(atlasNodes)
    .values({ mapId: map.id, parentId: null, position: 0, title: "Galileo", blurb: "Why Galileo?", kind: "concept" })
    .returning()
    .get();
  const image = db
    .insert(atlasImages)
    .values({ nodeId: node.id, slug: "moon", query: "moon", status: "verified", proposedBy: "onepager" })
    .returning()
    .get();
  caseId = db
    .insert(atlasCases)
    .values({
      mapId: map.id,
      imageId: image.id,
      title: "The Moon on Trial",
      question: "Why the trouble?",
      clueNodeIds: JSON.stringify([node.id]),
      filingJson: JSON.stringify({ question: "What broke?", choices: ["Heavens", "Tides", "Comets", "Sun"], answer: 0, why: SECRET_WHY }),
      revealMd: SECRET_REVEAL,
      status: "ready",
    })
    .returning()
    .get().id;
});

const params = () => ({ params: Promise.resolve({ id: String(caseId) }) });
const file = (choice: unknown) =>
  POST(
    new NextRequest(`http://localhost/api/atlas/cases/${caseId}/file`, {
      method: "POST",
      body: JSON.stringify({ choice }),
      headers: { "content-type": "application/json" },
    }),
    params(),
  );
const leaks = (text: string) => /SECRET|"answer"/.test(text);

describe("case routes keep the filing secret", () => {
  it("GET shows the choices but not the answer, why or reveal", async () => {
    const res = await GET(new NextRequest(`http://localhost/api/atlas/cases/${caseId}`), params());
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text).filing).toEqual({ question: "What broke?", choices: ["Heavens", "Tides", "Comets", "Sun"] });
    expect(leaks(text)).toBe(false);
  });

  it("a miss says only correct: false; a hit returns the solution", async () => {
    const miss = await file(2);
    const missText = await miss.text();
    expect(JSON.parse(missText)).toEqual({ correct: false, attempts: 1 });
    expect(leaks(missText)).toBe(false);
    expect((await file(9)).status).toBe(400);

    const hit = await (await file(0)).json();
    expect(hit).toMatchObject({ correct: true, case: { solution: { revealMd: SECRET_REVEAL, why: SECRET_WHY } } });
  });
});
