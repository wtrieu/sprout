import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { atlasNodes } from "../../../db/schema";
import { makeDb, seedWorld } from "../game/testkit";
import { normalizeTitle, resolveMap, resolveNode } from "./resolve";

describe("normalizeTitle", () => {
  it("drops case, accents and punctuation", () => {
    expect(normalizeTitle("  Épicurus's Garden! ")).toBe("epicurus s garden");
  });
});

describe("resolveNode", () => {
  it("resolves by id, '#id', exact title and unique partial title", () => {
    const db = makeDb();
    const w = seedWorld(db, 2, 2);
    const id = w.all[0]!;
    expect(resolveNode(db, id).ok).toBe(true);
    expect(resolveNode(db, `#${id}`).ok).toBe(true);
    const exact = resolveNode(db, "node 1.1");
    expect(exact.ok && exact.row.id).toBe(id);
    db.update(atlasNodes).set({ title: "Stoicism" }).where(eq(atlasNodes.id, id)).run();
    const partial = resolveNode(db, "stoic");
    expect(partial.ok && partial.row.id).toBe(id);
  });

  it("returns candidates instead of guessing when a title is ambiguous", () => {
    const db = makeDb();
    seedWorld(db, 2, 2);
    const r = resolveNode(db, "Node");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("ambiguous");
      expect(r.candidates.length).toBeGreaterThan(1);
      expect(r.candidates[0]!.where).toContain("Philosophy");
    }
  });

  it("an exact title shared across maps is ambiguous", () => {
    const db = makeDb();
    seedWorld(db, 1, 1, "Philosophy");
    seedWorld(db, 1, 1, "Music");
    const r = resolveNode(db, "Node 1.1");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.candidates.map((c) => c.where).sort()).toEqual(["Music › Branch 1", "Philosophy › Branch 1"]);
  });

  it("reports a miss and an unknown id", () => {
    const db = makeDb();
    seedWorld(db, 1, 1);
    const miss = resolveNode(db, "quantum chromodynamics");
    expect(!miss.ok && miss.error).toBe("not_found");
    expect(resolveNode(db, 9999).ok).toBe(false);
  });
});

describe("resolveMap", () => {
  it("finds a map by title or id", () => {
    const db = makeDb();
    const w = seedWorld(db, 1, 1, "Philosophy");
    const r = resolveMap(db, "philosophy");
    expect(r.ok && r.row.id).toBe(w.mapId);
    expect(resolveMap(db, String(w.mapId)).ok).toBe(true);
  });
});
