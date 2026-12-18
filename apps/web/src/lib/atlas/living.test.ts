import { describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { atlasNodes } from "../../db/schema";
import { MapOutlineSchema, normalizeMapDraft, storeMapDraft } from "./draftMap";
import { makeDb, seedWorld } from "./game/testkit";
import type { AtlasLlm } from "./llm";
import { classifyLiving, livingColumn } from "./living";

const replying = (reply: unknown) => {
  const prompts: string[] = [];
  const llm: AtlasLlm = (prompt, schema) => {
    prompts.push(prompt);
    return schema.parse(reply);
  };
  return { prompts, llm };
};
const quiet = () => {};

/** A map with four thinkers and one school. */
const scene = () => {
  const db = makeDb();
  const w = seedWorld(db, 1, 5);
  const titles = ["Immanuel Kant", "Eric Evans", "The Gang of Four", "Laozi"];
  titles.forEach((title, i) =>
    db.update(atlasNodes).set({ title, kind: "thinker" }).where(eq(atlasNodes.id, w.all[i]!)).run(),
  );
  const living = () =>
    db
      .select({ title: atlasNodes.title, kind: atlasNodes.kind, living: atlasNodes.living })
      .from(atlasNodes)
      .where(eq(atlasNodes.mapId, w.mapId))
      .orderBy(asc(atlasNodes.id))
      .all()
      .filter((n) => n.kind !== "branch");
  return { db, w, living };
};

describe("livingColumn", () => {
  it("only a thinker is tagged, and unsure is null", () => {
    expect(livingColumn("thinker", "dead")).toBe(false);
    expect(livingColumn("thinker", "living")).toBe(true);
    expect(livingColumn("thinker", "unsure")).toBeNull();
    expect(livingColumn("thinker", undefined)).toBeNull();
    expect(livingColumn("school", "dead")).toBeNull();
  });
});

describe("classifyLiving", () => {
  it("one call over the map's thinkers; a garbled or missing title stays null", () => {
    const s = scene();
    const { prompts, llm } = replying({
      people: [
        { title: "immanuel kant", status: "dead" },
        { title: "Eric Evans", status: "living" },
        { title: "The Gang of 4", status: "dead" }, // not the title asked: ignored
      ],
    });
    const res = classifyLiving(s.db, s.w.mapId, { llm, log: quiet });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("- Laozi");
    expect(prompts[0]).not.toContain("Node 1.5");
    expect(res).toEqual({ asked: 4, living: 1, dead: 1, unsure: 2 });
    expect(s.living().map((n) => n.living)).toEqual([false, true, null, null, null]);
  });

  it("asks only untagged thinkers unless forced, and skips the call when none are left", () => {
    const s = scene();
    classifyLiving(s.db, s.w.mapId, {
      llm: replying({ people: [{ title: "Immanuel Kant", status: "dead" }, { title: "Eric Evans", status: "living" }] }).llm,
      log: quiet,
    });
    const second = replying({ people: [{ title: "Laozi", status: "dead" }] });
    expect(classifyLiving(s.db, s.w.mapId, { llm: second.llm, log: quiet }).asked).toBe(2);
    expect(second.prompts[0]).not.toContain("- Immanuel Kant");
    // Laozi now tagged; the Gang of Four is still null, so it is asked again.
    const third = replying({ people: [] });
    expect(classifyLiving(s.db, s.w.mapId, { llm: third.llm, log: quiet }).asked).toBe(1);
    const forced = replying({ people: [] });
    expect(classifyLiving(s.db, s.w.mapId, { llm: forced.llm, log: quiet, force: true }).asked).toBe(4);
    // Forcing with an empty answer clears tags back to null: unsure fails safe.
    expect(s.living().every((n) => n.living === null)).toBe(true);
  });
});

describe("draft-time tagging", () => {
  it("stores a thinker's verdict from the children call, and null for everything else", () => {
    const db = makeDb();
    const { w } = { w: seedWorld(db, 1, 1) };
    const outline = MapOutlineSchema.parse({
      title: "Philosophy",
      blurb: "Twenty-five centuries of arguing about how to live.",
      branches: Array.from({ length: 6 }, (_, i) => ({
        title: `Branch ${i}`,
        blurb: `What does branch ${i} keep asking?`,
        discipline: "reasoning",
      })),
    });
    const child = (title: string, kind: "thinker" | "concept", living?: "living" | "dead" | "unsure") => ({
      title,
      blurb: `Why does ${title} still matter?`,
      kind,
      discipline: "reasoning" as const,
      ...(living ? { living } : {}),
    });
    const draft = normalizeMapDraft(outline, [
      [child("Seneca", "thinker", "dead"), child("Peter Singer", "thinker", "living")],
      [child("Somebody", "thinker", "unsure"), child("Old Shape", "thinker")],
      [child("Virtue", "concept", "dead")],
      [],
      [],
      [],
    ]);
    storeMapDraft(db, w.mapId, draft);
    const rows = db
      .select({ title: atlasNodes.title, living: atlasNodes.living })
      .from(atlasNodes)
      .where(eq(atlasNodes.mapId, w.mapId))
      .all();
    const by = new Map(rows.map((r) => [r.title, r.living]));
    expect(by.get("Seneca")).toBe(false);
    expect(by.get("Peter Singer")).toBe(true);
    expect(by.get("Somebody")).toBeNull();
    expect(by.get("Old Shape")).toBeNull();
    expect(by.get("Virtue")).toBeNull();
    expect(by.get("Branch 0")).toBeNull();
  });
});
