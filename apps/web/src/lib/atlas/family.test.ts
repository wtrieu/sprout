/**
 * PR-M3, the family loop (parent → toddler): docs/atlas.md "PR-M3".
 * Takeaways and notes, save for the child (web and agent parity), "Make it a
 * story" and its claim, tonight, and things the child noticed.
 */
import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import {
  atlasBookmarks,
  atlasEvents,
  atlasNodes,
  atlasRungs,
  children,
  stories,
  type AtlasRungLevel,
} from "../../db/schema";
import {
  nodeNotes,
  requestStory,
  saveForChild,
  saveTakeaway,
  storyJobArgs,
} from "./actions";
import { atlasKidCorner, tonightFor, type AgentCtx } from "./agent/tools";
import { atlasChart, atlasEureka, atlasMakeStory, atlasSaveForChild, atlasTakeaway } from "./agent/write";
import { eventData, eventsForPlayer } from "./events";
import { makeDb, makePlayer, read, seedWorld, type World } from "./game/testkit";
import { STORY_CLAIM_MS, claimStory, listBookmarkViews, storyStateOf } from "./kid";
import type { AtlasLlm } from "./llm";
import type { PlayerRow } from "./players";
import { childFinds, nodeOrigin, placePendingSeeds } from "./seeds";

const NOW = new Date("2026-12-14T19:00:00");
const BASE = "https://sprout.example";
const quiet = () => {};
const noSpawn = () => {};

const ctxFor = (db: DB, player: PlayerRow | null, now = NOW): AgentCtx => ({ db, player, now, baseUrl: BASE });

const rung = (db: DB, nodeId: number, level: AtlasRungLevel) =>
  db
    .insert(atlasRungs)
    .values({ nodeId, level, status: "ready", hook: `Hook ${nodeId}`, bodyMd: "### What it is\nA page.", wordCount: 4 })
    .run();

const scene = (withChild = true) => {
  const db = makeDb();
  const w: World = seedWorld(db, 2, 3);
  for (const id of w.all) for (const l of ["eli10", "onepager"] as const) rung(db, id, l);
  const p = makePlayer(db);
  const child = withChild
    ? db.insert(children).values({ name: "Robin", dob: "2025-05-18" }).returning().get()
    : null;
  return { db, w, p, child, node: w.all[0]! };
};

const nodeRow = (db: DB, w: World, i = 0) => {
  const id = w.all[i]!;
  return db.select().from(atlasNodes).where(eq(atlasNodes.id, id)).get()!;
};

const events = (db: DB) => db.select({ n: sql<number>`count(*)` }).from(atlasEvents).get()!.n;
const bookmarkCount = (db: DB) => db.select({ n: sql<number>`count(*)` }).from(atlasBookmarks).get()!.n;

/** A finished book, as the express job leaves it. */
const book = (db: DB, childId: number) =>
  db.insert(stories).values({ childId, prompt: "A true book", ageMonths: 19, pageCount: 8 }).returning().get().id;

/** A ready kid version on a node, as the kid job leaves it. */
const readyBookmark = (db: DB, nodeId: number, childId: number, createdAt = NOW) =>
  db
    .insert(atlasBookmarks)
    .values({ nodeId, childId, kidStatus: "ready", kidMd: `Kid words ${nodeId}.`, kidToday: `Try ${nodeId}`, createdAt })
    .returning()
    .get();

describe("takeaways and notes (part 0)", () => {
  it("the web and the agent write the same takeaway once, and notes are private", () => {
    const { db, w, p } = scene();
    const node = nodeRow(db, w);
    expect(saveTakeaway(db, { player: p, node, text: "Virtue is a skill.", now: NOW })).toEqual({ saved: true });
    // The agent's copy of the same words (different case and spacing) is a repeat.
    const again = atlasTakeaway(ctxFor(db, p), { node: node.id, text: "  virtue is a SKILL " });
    expect(again).toMatchObject({ ok: true, saved: false, alreadySaved: true });
    atlasEureka(ctxFor(db, p), { node: node.id, text: "Saw it at the museum" });

    const notes = nodeNotes(db, p.id, node.id);
    expect(notes.map((n) => [n.kind, n.text, n.fromConversation])).toEqual([
      ["eureka", "Saw it at the museum", true],
      ["takeaway", "Virtue is a skill.", false],
    ]);
    // Another player sees none of them.
    const other = makePlayer(db, "partner@x.y");
    expect(nodeNotes(db, other.id, node.id)).toEqual([]);
  });

  it("a takeaway from the web carries no via", () => {
    const { db, w, p } = scene();
    saveTakeaway(db, { player: p, node: nodeRow(db, w), text: "Mine" });
    const e = eventsForPlayer(db, p.id).find((x) => x.verb === "takeaway")!;
    expect(eventData(e)).toEqual({ text: "Mine" });
  });
});

describe("save for the child (part 2)", () => {
  it("web and agent saves leave the same bookmark and event, and spawn the kid job once", () => {
    const spawned: number[] = [];
    const spawnKid = (id: number) => spawned.push(id);

    const web = scene();
    const viaWeb = saveForChild(web.db, { player: web.p, node: nodeRow(web.db, web.w), note: "Ask about it", now: NOW, spawnKid });
    const agent = scene();
    const viaAgent = atlasSaveForChild(ctxFor(agent.db, agent.p), { node: agent.node, note: "Ask about it" }, { spawnKid });

    expect(viaWeb.status).toBe("created");
    expect(viaAgent).toMatchObject({ ok: true, saved: true });
    expect(spawned).toHaveLength(2);
    const strip = (db: DB) => {
      const { id: _id, createdAt: _c, kidStartedAt: _k, ...rest } = db.select().from(atlasBookmarks).get()!;
      return rest;
    };
    expect(strip(agent.db)).toEqual(strip(web.db));
    const save = (db: DB, pid: number) => eventsForPlayer(db, pid).find((e) => e.verb === "save_for_child")!;
    expect(eventData(save(web.db, web.p.id))).toEqual({ bookmarkId: 1 });
    expect(eventData(save(agent.db, agent.p.id))).toEqual({ bookmarkId: 1, via: "agent" });
  });

  it("is idempotent: a second save returns the first and spawns nothing", () => {
    const { db, p, node } = scene();
    const spawned: number[] = [];
    const spawnKid = (id: number) => spawned.push(id);
    atlasSaveForChild(ctxFor(db, p), { node }, { spawnKid });
    const before = events(db);
    const again = atlasSaveForChild(ctxFor(db, p), { node, note: "different" }, { spawnKid });
    expect(again).toMatchObject({ ok: true, saved: false, alreadySaved: true });
    expect(spawned).toHaveLength(1);
    expect(bookmarkCount(db)).toBe(1);
    expect(events(db)).toBe(before);
  });

  it("refuses with no child profile, and with no character, writing nothing", () => {
    const noKid = scene(false);
    expect(atlasSaveForChild(ctxFor(noKid.db, noKid.p), { node: noKid.node }, { spawnKid: noSpawn })).toMatchObject({
      ok: false,
      error: "no_child",
    });
    expect(bookmarkCount(noKid.db)).toBe(0);

    const { db, node } = scene();
    const before = events(db);
    for (const r of [
      atlasSaveForChild(ctxFor(db, null), { node }, { spawnKid: noSpawn }),
      atlasMakeStory(ctxFor(db, null), { node }, { spawn: noSpawn }),
      atlasChart(ctxFor(db, null), { question: "Why the moon follows us", forChild: true }),
    ]) {
      expect(r).toMatchObject({ ok: false, error: "no_character" });
    }
    expect([events(db), bookmarkCount(db)]).toEqual([before, 0]);
  });
});

describe("Make it a story (part 1)", () => {
  it("claims once: of two requests one spawns, the other is busy", () => {
    const { db, p, node, child } = scene();
    const b = readyBookmark(db, node, child!.id);
    const spawns: string[][] = [];
    const spawn = (args: string[]) => spawns.push(args);
    const first = requestStory(db, { bookmarkId: b.id, player: p, now: NOW, spawn });
    const second = requestStory(db, { bookmarkId: b.id, player: p, now: new Date(NOW.getTime() + 1000), spawn });
    expect(first.status).toBe("started");
    expect(second.status).toBe("busy");
    expect(spawns).toHaveLength(1);
    expect(spawns[0]).toEqual(storyJobArgs(listBookmarkViews(db, { id: b.id })[0]!.storyTopic, b.id));
    expect(spawns[0]).toContain("--nonfiction");
    const req = eventsForPlayer(db, p.id).filter((e) => e.verb === "request_story");
    expect(req.map((e) => eventData(e))).toEqual([{ bookmarkId: b.id }]);
  });

  it("a stale claim with no book re-opens; a book closes it for good", () => {
    const { db, node, child } = scene();
    const b = readyBookmark(db, node, child!.id);
    expect(claimStory(db, b.id, NOW)).not.toBeNull();
    const row = () => db.select().from(atlasBookmarks).where(eq(atlasBookmarks.id, b.id)).get()!;
    expect(storyStateOf(row(), NOW)).toBe("writing");
    // Timestamps are stored to the second.
    const later = new Date(NOW.getTime() + STORY_CLAIM_MS + 1000);
    expect(storyStateOf(row(), later)).toBe("none");
    expect(claimStory(db, b.id, later)).not.toBeNull();

    // The express job links the book (scripts/express-story.ts --bookmark).
    const story = book(db, child!.id);
    db.update(atlasBookmarks).set({ storyId: story }).where(eq(atlasBookmarks.id, b.id)).run();
    const muchLater = new Date(later.getTime() + 2 * STORY_CLAIM_MS);
    expect(storyStateOf(row(), muchLater)).toBe("ready");
    expect(claimStory(db, b.id, muchLater)).toBeNull();
  });

  it("the agent: not_saved, then writing, then exists with the link", () => {
    const { db, p, node, child } = scene();
    const spawn = () => {};
    expect(atlasMakeStory(ctxFor(db, p), { node }, { spawn })).toMatchObject({ ok: true, status: "not_saved" });
    atlasSaveForChild(ctxFor(db, p), { node }, { spawnKid: noSpawn });
    const started = atlasMakeStory(ctxFor(db, p), { node }, { spawn });
    expect(started).toMatchObject({ ok: true, status: "writing" });
    expect(atlasMakeStory(ctxFor(db, p), { node }, { spawn })).toMatchObject({ status: "writing" });
    const story = book(db, child!.id);
    db.update(atlasBookmarks).set({ storyId: story }).run();
    expect(atlasMakeStory(ctxFor(db, p), { node }, { spawn })).toMatchObject({
      status: "exists",
      bookmark: { book: "ready", bookUrl: `${BASE}/stories/${story}` },
    });
    const req = eventsForPlayer(db, p.id).filter((e) => e.verb === "request_story");
    expect(req.map((e) => eventData(e).via)).toEqual(["agent"]);
  });
});

describe("tonight (part 3)", () => {
  it("prefers a page read today with a ready kid version", () => {
    const { db, w, p, child } = scene();
    const [a, b] = [w.all[0]!, w.all[1]!];
    readyBookmark(db, a, child!.id, new Date("2026-12-13T09:00:00"));
    readyBookmark(db, b, child!.id, new Date("2026-12-01T09:00:00"));
    read(db, p.id, b, "onepager", new Date("2026-12-14T08:00:00"));
    const t = tonightFor(ctxFor(db, p), listBookmarkViews(db));
    expect(t).toMatchObject({ why: "read_today", sayAloud: `Kid words ${b}.`, tryToday: `Try ${b}` });
  });

  it("suggests saving a page read today that isn't saved", () => {
    const { db, w, p, child } = scene();
    readyBookmark(db, w.all[0]!, child!.id, new Date("2026-12-13T09:00:00"));
    read(db, p.id, w.all[2]!, "onepager", new Date("2026-12-14T08:00:00"));
    const t = tonightFor(ctxFor(db, p), listBookmarkViews(db));
    expect(t).toMatchObject({ why: "read_today", suggest: "save_for_child" });
    expect(t).not.toHaveProperty("sayAloud");
  });

  it("falls back to this week's newest, and never to a page older than a week", () => {
    const { db, w, p, child } = scene();
    // Read yesterday, not today: it doesn't count as tonight's page.
    read(db, p.id, w.all[2]!, "onepager", new Date("2026-12-13T21:00:00"));
    readyBookmark(db, w.all[0]!, child!.id, new Date("2026-12-01T09:00:00"));
    expect(tonightFor(ctxFor(db, p), listBookmarkViews(db))).toBeNull();
    readyBookmark(db, w.all[1]!, child!.id, new Date("2026-12-10T09:00:00"));
    expect(tonightFor(ctxFor(db, p), listBookmarkViews(db))).toMatchObject({ why: "this_week", sayAloud: `Kid words ${w.all[1]}.` });
    // Without a character there's no "read today", only the fallback.
    expect(tonightFor(ctxFor(db, null), listBookmarkViews(db))).toMatchObject({ why: "this_week" });
  });

  it("links the book once it exists", () => {
    const { db, w, p, child } = scene();
    const b = readyBookmark(db, w.all[0]!, child!.id);
    const story = book(db, child!.id);
    db.update(atlasBookmarks).set({ storyId: story }).where(eq(atlasBookmarks.id, b.id)).run();
    read(db, p.id, w.all[0]!, "eli10", NOW);
    expect(tonightFor(ctxFor(db, p), listBookmarkViews(db))).toMatchObject({
      book: { state: "ready", url: `${BASE}/stories/${story}` },
    });
  });
});

describe("noticed by the child (part 4)", () => {
  const attach = (branch: number, title: string): AtlasLlm => (prompt, zschema) =>
    zschema.parse({ action: "attach", parentId: branch, title, blurb: "Why does it follow us?", kind: "concept", reason: "Fits." });

  it("charts for the child, tells the placer the child's age, and lists the find", async () => {
    const { db, w, p, child } = scene();
    const out = atlasChart(ctxFor(db, p), { question: "The moon follows our car", from: w.all[0]!, forChild: true });
    expect(out).toMatchObject({ ok: true, charted: true, chartedBy: "Way", noticedBy: "Robin" });
    const add = eventsForPlayer(db, p.id).find((e) => e.verb === "add_seed")!;
    expect(eventData(add)).toMatchObject({ forChildId: child!.id, chartedBy: "Way", via: "agent" });

    const prompts: string[] = [];
    const llm: AtlasLlm = (prompt, zschema, opts) => {
      prompts.push(prompt);
      return attach(w.branches[0]!, "The Moon")(prompt, zschema, opts);
    };
    const res = await placePendingSeeds(db, w.mapId, { llm, log: quiet });
    expect(res.attached).toEqual([expect.objectContaining({ forChild: true })]);
    expect(prompts[0]).toMatch(/something Robin \(\d+ months?|something Robin \(1y/);
    expect(prompts[0]).toMatch(/prefer a node a parent can show/);

    const nodeId = res.attached[0]!.nodeId;
    expect(nodeOrigin(db, { seedId: res.attached[0]!.seedId })).toMatchObject({ chartedBy: "Way", noticedBy: "Robin" });
    expect(childFinds(db, child!.id).map((f) => f.nodeId)).toEqual([nodeId]);
    expect(atlasKidCorner(ctxFor(db, p))).toMatchObject({ finds: [{ node: "The Moon" }] });
  });

  it("a plain discovery is not a child's find, and its prompt doesn't mention the child", async () => {
    const { db, w, p, child } = scene();
    atlasChart(ctxFor(db, p), { question: "Stoicism and CBT", from: w.all[0]! });
    const prompts: string[] = [];
    const llm: AtlasLlm = (prompt, zschema, opts) => {
      prompts.push(prompt);
      return attach(w.branches[0]!, "Stoicism and CBT")(prompt, zschema, opts);
    };
    const res = await placePendingSeeds(db, w.mapId, { llm, log: quiet });
    expect(res.attached).toEqual([expect.objectContaining({ forChild: false })]);
    expect(prompts[0]).not.toMatch(/Robin/);
    expect(childFinds(db, child!.id)).toEqual([]);
  });

  it("refuses forChild with no child profile", () => {
    const { db, p } = scene(false);
    expect(atlasChart(ctxFor(db, p), { question: "The moon", forChild: true })).toMatchObject({ ok: false, error: "no_child" });
  });
});
