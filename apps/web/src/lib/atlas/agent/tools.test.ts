import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { DB } from "../../../db/client";
import {
  atlasAchievements,
  atlasBookmarks,
  atlasEvents,
  atlasImages,
  atlasNodes,
  atlasReadings,
  atlasRungs,
  children,
  type AtlasRungLevel,
} from "../../../db/schema";
import { log, makeDb, makePlayer, master, open, seedWorld, type World } from "../game/testkit";
import type { PlayerRow } from "../players";
import {
  atlasBriefing,
  atlasFind,
  atlasJournal,
  atlasKidCorner,
  atlasMap,
  atlasRead,
  type AgentCtx,
} from "./tools";

const NOW = new Date("2026-12-10T15:00:00");
const BASE = "https://sprout.example";

type Briefing = Extract<ReturnType<typeof atlasBriefing>, { nextDoors: unknown }>;
type MapList = Extract<ReturnType<typeof atlasMap>, { maps: unknown[] }>;
type Outline = Extract<ReturnType<typeof atlasMap>, { branches: unknown[] }>;
/** The full briefing (a map exists). */
const briefing = (ctx: AgentCtx) => atlasBriefing(ctx) as Briefing;

const ctxFor = (db: DB, player: PlayerRow | null, now = NOW): AgentCtx => ({ db, player, now, baseUrl: BASE });

const QUIZ = JSON.stringify([
  { question: "Question number 1?", choices: ["a", "b", "c", "d"], answer: 2, why: "SECRET-WHY-1" },
  { question: "Question number 2?", choices: ["a", "b", "c", "d"], answer: 1, why: "SECRET-WHY-2" },
  { question: "Question number 3?", choices: ["a", "b", "c", "d"], answer: 0, why: "SECRET-WHY-3" },
]);

const rung = (
  db: DB,
  nodeId: number,
  level: AtlasRungLevel,
  over: Partial<typeof atlasRungs.$inferInsert> = {},
) =>
  db
    .insert(atlasRungs)
    .values({
      nodeId,
      level,
      status: "ready",
      hook: `Hook for ${nodeId}`,
      bodyMd: "### What it is\nA page body.",
      wordCount: 4,
      ...(level === "onepager" ? { quizJson: QUIZ } : {}),
      ...over,
    })
    .run();

const image = (db: DB, nodeId: number, slug: string, status: "verified" | "rejected" = "verified") =>
  db
    .insert(atlasImages)
    .values({
      nodeId,
      slug,
      query: `query ${slug}`,
      caption: `SECRET-CAPTION-${slug}`,
      status,
      url: `https://img.example/${slug}.jpg`,
      thumbUrl: `https://img.example/thumb-${slug}.jpg`,
      descUrl: `https://commons.example/${slug}`,
      author: "An Artist",
      license: "CC BY 4.0",
      proposedBy: "onepager",
    })
    .run();

/** A world with distinct questions per node, so rumors are recognizable. */
const world = (db: DB): World => {
  const w = seedWorld(db, 3, 3);
  for (const id of w.all) {
    db.update(atlasNodes).set({ blurb: `Question for ${id}?` }).where(eq(atlasNodes.id, id)).run();
  }
  return w;
};

const kidsOf = (w: World, branch: number) => w.kids.get(w.branches[branch]!)!;
const titleOf = (db: DB, id: number) => db.select().from(atlasNodes).where(eq(atlasNodes.id, id)).get()!.title;
const eventCount = (db: DB) => db.select({ n: sql<number>`count(*)` }).from(atlasEvents).get()!.n;
const nodeColumns = (db: DB) =>
  JSON.stringify(
    db.select({ v: atlasNodes.visitedAt, c: atlasNodes.visitCount, l: atlasNodes.lastOpenedAt }).from(atlasNodes).all(),
  );

/** Player who has explored branch 1 only: branches 2 and 3 stay fogged. */
const scene = () => {
  const db = makeDb();
  const w = world(db);
  const p = makePlayer(db);
  const [first, second] = kidsOf(w, 0);
  open(db, p.id, first!, new Date("2026-12-08T09:00:00"));
  master(db, p.id, second!, new Date("2026-12-09T09:00:00"));
  for (const id of w.all) rung(db, id, "onepager");
  return { db, w, p };
};

describe("atlas_briefing", () => {
  it("grounds the conversation: greeting, voice, last place, doors, rumors", () => {
    const { db, w, p } = scene();
    const b = briefing(ctxFor(db, p));
    expect(b.player).toEqual({ name: "Way", persona: "cartographer", class: null });
    expect(b.voice.persona).toBe("cartographer");
    expect(b.voice.rules.join(" ")).toMatch(/Family-friendly/);
    expect(typeof b.greeting).toBe("string");
    expect(b.map).toMatchObject({ id: w.mapId, title: "Philosophy", url: `${BASE}/atlas/${w.mapId}` });
    expect("lastPlace" in b && b.lastPlace?.title).toBe(titleOf(db, kidsOf(w, 0)[1]!));
    expect("nextDoors" in b && b.nextDoors.length).toBe(3);
    expect("rumors" in b && b.rumors.length).toBe(3);
  });

  it("speaks of fogged nodes only as their question, never their title", () => {
    const { db, w, p } = scene();
    const b = briefing(ctxFor(db, p));
    const json = JSON.stringify(b);
    for (const id of [...kidsOf(w, 1), ...kidsOf(w, 2)]) expect(json).not.toContain(titleOf(db, id));
    const rumors = "rumors" in b ? b.rumors : [];
    expect(rumors[0]!.question).toMatch(/^Question for \d+\?$/);
    expect(rumors[0]!.url).toMatch(new RegExp(`^${BASE}/atlas/${w.mapId}/\\d+$`));
  });

  it("teases unrevealed rewards as counts only and never leaks quiz answers", () => {
    const { db, p } = scene();
    db.insert(atlasAchievements)
      .values({ playerId: p.id, slug: "secret", title: "SECRET-CHEST", flavor: "SECRET-FLAVOR", source: "model" })
      .run();
    const b = briefing(ctxFor(db, p));
    const json = JSON.stringify(b);
    expect(json).not.toContain("SECRET");
    expect("waitingOnTheWeb" in b && b.waitingOnTheWeb?.chests).toBe(1);
  });

  it("has a found object from an unvisited node, stable for the day, answer withheld", () => {
    const { db, w, p } = scene();
    const visited = kidsOf(w, 0)[0]!;
    image(db, visited, "visited-one");
    for (const id of [...kidsOf(w, 1), ...kidsOf(w, 2)]) image(db, id, `img-${id}`);
    image(db, kidsOf(w, 1)[0]!, "rejected-one", "rejected");

    const seen = new Set<string>();
    for (let d = 0; d < 12; d += 1) {
      const day = new Date(NOW.getTime() + d * 86_400_000);
      const b = briefing(ctxFor(db, p, day));
      const found = "foundObject" in b ? b.foundObject : null;
      expect(found?.prompt).toBe("What is this?");
      expect(found!.image).not.toContain("visited-one");
      expect(found!.image).not.toContain("rejected-one");
      expect(JSON.stringify(found)).not.toContain("SECRET-CAPTION");
      const again = briefing(ctxFor(db, p, new Date(day.getTime() + 3_600_000)));
      expect("foundObject" in again && again.foundObject?.image).toBe(found!.image);
      seen.add(found!.image!);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it("without a character: a note, no fog, no rumors, no rewards", () => {
    const { db, w } = scene();
    const b = briefing(ctxFor(db, null));
    expect(b.player).toBeNull();
    expect("note" in b && b.note).toMatch(/no Atlas character/);
    expect("rumors" in b && b.rumors).toEqual([]);
    expect("waitingOnTheWeb" in b && b.waitingOnTheWeb).toBeNull();
    expect(JSON.stringify(atlasMap(ctxFor(db, null), { map: w.mapId }))).toContain(titleOf(db, kidsOf(w, 2)[0]!));
  });

  it("with no maps: says so", () => {
    const db = makeDb();
    const p = makePlayer(db);
    const b = atlasBriefing(ctxFor(db, p));
    expect(b.map).toBeNull();
    expect("message" in b && b.message).toMatch(/No ready maps/);
  });
});

describe("atlas_map", () => {
  it("lists maps with progress when no map is named", () => {
    const { db, w, p } = scene();
    const out = atlasMap(ctxFor(db, p), {}) as MapList;
    expect("maps" in out && out.maps[0]).toMatchObject({ id: w.mapId, nodes: 12, explored: 2, mastered: 1 });
  });

  it("shows charted nodes with tiers and fogged ones as uncharted rumors", () => {
    const { db, w, p } = scene();
    const out = atlasMap(ctxFor(db, p), { map: "philosophy" }) as Outline;
    if (!("branches" in out)) throw new Error("expected an outline");
    const [b1, b2] = out.branches;
    expect(b1!.nodes.map((n) => n.tier)).toEqual(["visited", "mastered ★", "unexplored"]);
    expect(b1!.uncharted).toEqual([]);
    expect(b2!.nodes).toEqual([]);
    expect(b2!.uncharted.map((u) => u.question)).toEqual(kidsOf(w, 1).map((id) => `Question for ${id}?`));
    expect(JSON.stringify(b2)).not.toContain(titleOf(db, kidsOf(w, 1)[0]!));
  });

  it("narrows to a branch, and reports a missing one with candidates", () => {
    const { db, p } = scene();
    const one = atlasMap(ctxFor(db, p), { map: "Philosophy", branch: "branch 2" }) as Outline;
    expect("branches" in one && one.branches?.map((b) => b.title)).toEqual(["Branch 2"]);
    const miss = atlasMap(ctxFor(db, p), { map: "Philosophy", branch: "Aesthetics" });
    expect("error" in miss && miss.error).toBe("not_found");
  });
});

describe("atlas_read", () => {
  it("returns the page, verified readings only, quiz availability without answers", () => {
    const { db, w, p } = scene();
    const id = kidsOf(w, 0)[1]!;
    db.insert(atlasReadings)
      .values([
        { nodeId: id, kind: "wikipedia", title: "Good Reading", url: "https://w.example/good", status: "verified", verifiedVia: "wikipedia_summary", proposedBy: "onepager" },
        { nodeId: id, kind: "web", title: "BAD-READING", status: "rejected", rejectReason: "fetch failed", proposedBy: "onepager" },
      ])
      .run();
    const out = atlasRead(ctxFor(db, p), { node: titleOf(db, id) });
    expect(out).toMatchObject({ status: "ready", hook: `Hook for ${id}`, tier: "mastered ★" });
    expect("body" in out && out.body).toContain("A page body.");
    expect("readings" in out && out.readings.map((r) => r.title)).toEqual(["Good Reading"]);
    expect("quiz" in out && out.quiz).toMatchObject({ available: true, passed: true, attempts: 1 });
    const json = JSON.stringify(out);
    expect(json).not.toContain("SECRET-WHY");
    expect(json).not.toContain("BAD-READING");
    expect(json).not.toContain('"answer"');
  });

  it("never generates: a missing or drafting level says so with the web link", () => {
    const { db, w, p } = scene();
    const id = kidsOf(w, 0)[0]!;
    const missing = atlasRead(ctxFor(db, p), { node: id, level: "deepdive" });
    expect(missing).toMatchObject({ status: "missing", url: `${BASE}/atlas/${w.mapId}/${id}?rung=deepdive` });
    rung(db, id, "eli10", { status: "drafting", bodyMd: null });
    expect(atlasRead(ctxFor(db, p), { node: id, level: "eli10" })).toMatchObject({ status: "drafting" });
    expect(db.select().from(atlasRungs).where(eq(atlasRungs.level, "deepdive")).all()).toEqual([]);
  });

  it("reads a fogged node asked for by name, and keeps its fogged neighbors as rumors", () => {
    const { db, w, p } = scene();
    const fogged = kidsOf(w, 2)[0]!;
    const out = atlasRead(ctxFor(db, p), { node: fogged });
    expect(out).toMatchObject({ status: "ready" });
    const doors = "nextDoors" in out ? out.nextDoors : [];
    const siblingTitle = titleOf(db, kidsOf(w, 2)[1]!);
    expect(JSON.stringify(doors)).not.toContain(siblingTitle);
  });

  it("passes ambiguity back instead of guessing", () => {
    const { db, p } = scene();
    expect(atlasRead(ctxFor(db, p), { node: "Node" })).toMatchObject({ ok: false, error: "ambiguous" });
  });
});

describe("atlas_find", () => {
  it("matches titles and questions, flags uncharted matches", () => {
    const { db, w, p } = scene();
    const fogged = kidsOf(w, 2)[0]!;
    const out = atlasFind(ctxFor(db, p), { query: titleOf(db, fogged) });
    expect(out.onMap).toBe(true);
    expect(out.matches[0]).toMatchObject({ id: fogged, uncharted: true, tier: "unexplored", where: "Philosophy › Branch 3" });
  });

  it("reports uncharted territory when nothing matches", () => {
    const { db, p } = scene();
    expect(atlasFind(ctxFor(db, p), { query: "volcanoes" })).toMatchObject({ onMap: false, matches: [] });
  });
});

describe("atlas_journal", () => {
  it("groups the week by day and lists only revealed achievements", () => {
    const { db, w, p } = scene();
    db.insert(atlasAchievements)
      .values([
        { playerId: p.id, slug: "dawn", title: "Dawn Ascetic", flavor: "Up early.", source: "base", grantedAt: new Date("2026-12-09T10:00:00"), revealedAt: new Date("2026-12-09T11:00:00") },
        { playerId: p.id, slug: "hidden", title: "SECRET-CHEST", flavor: "x", source: "model", grantedAt: new Date("2026-12-09T10:00:00") },
      ])
      .run();
    log(db, p.id, "grant_achievement", null, { at: new Date("2026-12-09T10:00:00"), data: { slug: "hidden" } });
    const out = atlasJournal(ctxFor(db, p), {});
    const json = JSON.stringify(out);
    expect(json).not.toContain("SECRET");
    expect(out.days.map((d) => d.day)).toEqual(["2026-12-08", "2026-12-09"]);
    const dec9 = out.days[1]!.lines;
    const masteredTitle = titleOf(db, kidsOf(w, 0)[1]!);
    expect(dec9).toContain(`read the deep dive of ${masteredTitle}`);
    expect(dec9).toContain(`passed the quiz on ${masteredTitle} ★`);
    expect(dec9).toContain('earned "Dawn Ascetic": Up early.');
    expect(out.totals).toMatchObject({ nodesOpened: 2, quizzesPassed: 1, achievements: 1 });
  });

  it("respects the window", () => {
    const { db, p } = scene();
    expect(atlasJournal(ctxFor(db, p), { days: 1 }).days).toEqual([]);
  });

  it("needs a character", () => {
    const { db } = scene();
    expect(atlasJournal(ctxFor(db, null), {})).toMatchObject({ days: [] });
  });
});

describe("atlas_kid_corner", () => {
  it("says so when there is no child", () => {
    const { db, p } = scene();
    expect(atlasKidCorner(ctxFor(db, p))).toMatchObject({ child: null });
  });

  it("reads the child from the DB, tonight's question, and due time capsules", () => {
    const { db, w, p } = scene();
    const child = db.insert(children).values({ name: "Robin", dob: "2023-06-01" }).returning().get();
    const [a, b] = kidsOf(w, 0);
    db.insert(atlasBookmarks)
      .values([
        { nodeId: a!, childId: child.id, kidStatus: "ready", kidMd: "Kid words.", kidToday: "Ask: why do we share?", targetAgeYears: 3, createdAt: new Date("2026-12-08T00:00:00") },
        { nodeId: b!, childId: child.id, kidStatus: "ready", kidMd: "Later words.", kidToday: "Later question", targetAgeYears: 12, createdAt: new Date("2026-11-01T00:00:00") },
      ])
      .run();
    const out = atlasKidCorner(ctxFor(db, p));
    expect(out.child).toEqual({ name: "Robin", age: "3y 6m", ageMonths: 42 });
    // No page read today, so tonight falls back to this week's newest kid version (PR-M3).
    expect("tonight" in out && out.tonight).toMatchObject({
      from: titleOf(db, a!),
      why: "this_week",
      sayAloud: "Kid words.",
      tryToday: "Ask: why do we share?",
    });
    expect("timeCapsulesDue" in out && out.timeCapsulesDue).toEqual([titleOf(db, a!)]);
    expect(atlasBriefing(ctxFor(db, p)).kidToday).toEqual({
      child: "Robin",
      from: titleOf(db, a!),
      today: "Ask: why do we share?",
    });
  });
});

describe("read-only", () => {
  it("no tool writes an event, touches node columns, or creates a rung", () => {
    const { db, w, p } = scene();
    const before = { events: eventCount(db), nodes: nodeColumns(db), rungs: db.select().from(atlasRungs).all().length };
    for (const player of [p, null]) {
      const ctx = ctxFor(db, player);
      atlasBriefing(ctx);
      atlasMap(ctx, {});
      atlasMap(ctx, { map: w.mapId });
      atlasRead(ctx, { node: w.all[0]! });
      atlasRead(ctx, { node: w.all[1]!, level: "deepdive" });
      atlasFind(ctx, { query: "node" });
      atlasJournal(ctx, { days: 30 });
      atlasKidCorner(ctx);
    }
    expect(eventCount(db)).toBe(before.events);
    expect(nodeColumns(db)).toBe(before.nodes);
    expect(db.select().from(atlasRungs).all().length).toBe(before.rungs);
  });
});
