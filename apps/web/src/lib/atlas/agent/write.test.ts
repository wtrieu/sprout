import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { DB } from "../../../db/client";
import {
  atlasAchievements,
  atlasEvents,
  atlasNodes,
  atlasRungs,
  atlasSeeds,
  type AtlasRungLevel,
} from "../../../db/schema";
import { recordVisit, submitQuiz } from "../actions";
import { eventData, eventsForPlayer } from "../events";
import { makeDb, makePlayer, open, seedWorld, type World } from "../game/testkit";
import type { AtlasLlm } from "../llm";
import type { PlayerRow } from "../players";
import { mapProgressFor } from "../progress";
import { placePendingSeeds } from "../seeds";
import { atlasJournal, atlasRead, type AgentCtx } from "./tools";
import { atlasChart, atlasEureka, atlasMarkRead, atlasQuiz, atlasTakeaway } from "./write";

const NOW = new Date("2026-12-10T15:00:00");
const LATER_SAME_DAY = new Date("2026-12-10T21:00:00");
const NEXT_DAY = new Date("2026-12-11T10:00:00");
const BASE = "https://sprout.example";

// Answers: 2, 1, 0.
const QUIZ = JSON.stringify([
  { question: "Question number 1?", choices: ["a1", "b1", "c1", "d1"], answer: 2, why: "SECRET-WHY-1" },
  { question: "Question number 2?", choices: ["a2", "b2", "c2", "d2"], answer: 1, why: "SECRET-WHY-2" },
  { question: "Question number 3?", choices: ["a3", "b3", "c3", "d3"], answer: 0, why: "SECRET-WHY-3" },
]);
const RIGHT = [2, 1, 0];
const WRONG = [2, 3, 0];

const ctxFor = (db: DB, player: PlayerRow | null, now = NOW): AgentCtx => ({ db, player, now, baseUrl: BASE });

const rung = (db: DB, nodeId: number, level: AtlasRungLevel) =>
  db
    .insert(atlasRungs)
    .values({
      nodeId,
      level,
      status: "ready",
      hook: `Hook ${nodeId}`,
      bodyMd: "### What it is\nA page.",
      wordCount: 4,
      ...(level === "onepager" ? { quizJson: QUIZ } : {}),
    })
    .run();

/** A world where every node has all three rungs ready and a quiz. */
const scene = () => {
  const db = makeDb();
  const w: World = seedWorld(db, 2, 3);
  for (const id of [...w.branches, ...w.all]) for (const l of ["eli10", "onepager", "deepdive"] as const) rung(db, id, l);
  const p = makePlayer(db);
  return { db, w, p, node: w.all[0]! };
};

const count = (db: DB, table: typeof atlasEvents | typeof atlasSeeds) =>
  db.select({ n: sql<number>`count(*)` }).from(table).get()!.n;
const sharedMemory = (db: DB) =>
  JSON.stringify([
    db.select({ v: atlasNodes.visitedAt, c: atlasNodes.visitCount }).from(atlasNodes).all(),
    db.select({ r: atlasRungs.readAt, c: atlasRungs.readCount }).from(atlasRungs).all(),
  ]);

/** Every key anywhere in a JSON value. */
const keysOf = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysOf(x, out);
    }
  }
  return out;
};

const ACTION_VERBS = new Set(["open_node", "read_rung", "pass_quiz", "fail_quiz", "add_seed", "takeaway", "eureka"]);

describe("no character", () => {
  it("every write tool refuses politely and writes nothing", () => {
    const { db, node } = scene();
    const ctx = ctxFor(db, null);
    const before = [count(db, atlasEvents), count(db, atlasSeeds), sharedMemory(db)];
    const results = [
      atlasMarkRead(ctx, { node }),
      atlasQuiz(ctx, { node }),
      atlasQuiz(ctx, { node, answers: RIGHT }),
      atlasChart(ctx, { question: "What does Stoicism have to do with CBT?" }),
      atlasTakeaway(ctx, { node, text: "Mine" }),
      atlasEureka(ctx, { node, text: "Saw it" }),
    ];
    for (const r of results) {
      expect(r).toMatchObject({ ok: false, error: "no_character" });
      expect((r as { message: string }).message).toMatch(/no Atlas character/);
    }
    expect([count(db, atlasEvents), count(db, atlasSeeds), sharedMemory(db)]).toEqual(before);
  });
});

describe("via: agent", () => {
  it("tags every action event an agent writes", () => {
    const { db, w, p, node } = scene();
    const ctx = ctxFor(db, p);
    atlasMarkRead(ctx, { node, level: "eli10" });
    atlasQuiz(ctx, { node, answers: WRONG });
    atlasQuiz(ctx, { node, answers: RIGHT });
    atlasChart(ctx, { question: "Stoicism and CBT", from: node });
    atlasTakeaway(ctx, { node, text: "Control what you can." });
    atlasEureka(ctx, { node: w.branches[0]!, text: "Saw a play about it" });

    const actions = eventsForPlayer(db, p.id).filter((e) => ACTION_VERBS.has(e.verb));
    expect(new Set(actions.map((e) => e.verb))).toEqual(ACTION_VERBS);
    for (const e of actions) expect(eventData(e).via).toBe("agent");
  });

  it("leaves web events untagged", () => {
    const { db, p, node } = scene();
    const n = db.select().from(atlasNodes).where(eq(atlasNodes.id, node)).get()!;
    recordVisit(db, { player: p, node: n });
    recordVisit(db, { player: p, node: n, rung: "onepager" });
    submitQuiz(db, { player: p, node: n, answers: RIGHT });
    for (const e of eventsForPlayer(db, p.id).filter((x) => ACTION_VERBS.has(x.verb))) {
      expect(eventData(e).via).toBeUndefined();
    }
  });
});

describe("atlas_quiz secrecy", () => {
  it("serves one question at a time and never shows the key, the whys or the picks", () => {
    const { db, p, node } = scene();
    const ctx = ctxFor(db, p);
    const outputs = [
      atlasQuiz(ctx, { node }),
      atlasQuiz(ctx, { node, answers: [2] }),
      atlasQuiz(ctx, { node, answers: [2, 3] }),
      atlasQuiz(ctx, { node, answers: WRONG }),
      atlasQuiz(ctx, { node, answers: RIGHT }),
    ];
    expect(outputs[0]).toMatchObject({ step: "1 of 3", question: "Question number 1?" });
    expect(outputs[1]).toMatchObject({ step: "2 of 3", question: "Question number 2?" });
    expect(outputs[2]).toMatchObject({ step: "3 of 3", question: "Question number 3?" });
    expect(outputs[3]).toMatchObject({ passed: false, score: 2, missedQuestions: [2] });
    expect(outputs[4]).toMatchObject({ passed: true, score: 3, tier: "mastered ★" });
    for (const out of outputs) {
      const text = JSON.stringify(out);
      expect(text).not.toMatch(/SECRET-WHY/);
      const keys = keysOf(out);
      for (const k of ["answer", "answers", "why", "explanations", "correct"]) expect(keys.has(k)).toBe(false);
    }
    // Serving a question writes nothing; only the two graded attempts logged.
    expect(eventsForPlayer(db, p.id).filter((e) => e.verb.endsWith("_quiz")).map((e) => e.verb)).toEqual([
      "fail_quiz",
      "pass_quiz",
    ]);
  });

  it("rejects out-of-range picks without logging", () => {
    const { db, p, node } = scene();
    const before = count(db, atlasEvents);
    expect(atlasQuiz(ctxFor(db, p), { node, answers: [0, 1, 2, 3] })).toMatchObject({ error: "invalid_answers" });
    expect(atlasQuiz(ctxFor(db, p), { node, answers: [7] })).toMatchObject({ error: "invalid_answers" });
    expect(count(db, atlasEvents)).toBe(before);
  });

  it("says so when the node has no quiz", () => {
    const { db, w, p } = scene();
    db.update(atlasRungs).set({ quizJson: null }).where(eq(atlasRungs.nodeId, w.all[1]!)).run();
    const before = count(db, atlasEvents);
    expect(atlasQuiz(ctxFor(db, p), { node: w.all[1]!, answers: RIGHT })).toMatchObject({ error: "no_quiz" });
    expect(count(db, atlasEvents)).toBe(before);
  });
});

describe("no reveal leaks", () => {
  it("teases what a write earned as counts only", () => {
    const { db, p, node } = scene();
    const out = atlasMarkRead(ctxFor(db, p), { node });
    const granted = db.select().from(atlasAchievements).where(eq(atlasAchievements.playerId, p.id)).all();
    expect(granted.length).toBeGreaterThan(0); // first open + first stamp
    expect(out).toMatchObject({ waitingOnTheWeb: { chests: granted.length } });
    const text = JSON.stringify(out);
    for (const a of granted) {
      expect(text).not.toContain(a.title);
      expect(text).not.toContain(a.flavor);
    }
  });

  it("teases nothing while a quiz is under way", () => {
    const { db, p, node } = scene();
    atlasMarkRead(ctxFor(db, p), { node }); // chests now waiting
    for (const answers of [[], [2], [2, 1]]) {
      expect(keysOf(atlasQuiz(ctxFor(db, p), { node, answers })).has("waitingOnTheWeb")).toBe(false);
    }
    expect(atlasQuiz(ctxFor(db, p), { node, answers: RIGHT })).toHaveProperty("waitingOnTheWeb.chests");
  });
});

describe("idempotency", () => {
  it("mark read: once per node, level and day", () => {
    const { db, p, node } = scene();
    const first = atlasMarkRead(ctxFor(db, p), { node });
    expect(first).toMatchObject({ ok: true, logged: ["open_node", "read_rung"], tier: "read the one-pager" });
    const n = count(db, atlasEvents);
    const memory = sharedMemory(db);
    expect(atlasMarkRead(ctxFor(db, p, LATER_SAME_DAY), { node })).toMatchObject({ alreadyLogged: true });
    expect(count(db, atlasEvents)).toBe(n);
    expect(sharedMemory(db)).toBe(memory);
    // Another level, or another day, is a new read; open_node is not repeated.
    expect(atlasMarkRead(ctxFor(db, p, LATER_SAME_DAY), { node, level: "deepdive" })).toMatchObject({
      logged: ["read_rung"],
    });
    expect(atlasMarkRead(ctxFor(db, p, NEXT_DAY), { node })).toMatchObject({ logged: ["read_rung"] });
  });

  it("mark read: an already-opened node only logs the read", () => {
    const { db, p, node } = scene();
    open(db, p.id, node);
    expect(atlasMarkRead(ctxFor(db, p), { node })).toMatchObject({ logged: ["read_rung"] });
  });

  it("mark read: a rung that isn't ready logs nothing", () => {
    const { db, p, node } = scene();
    db.update(atlasRungs).set({ status: "drafting" }).where(eq(atlasRungs.nodeId, node)).run();
    const before = [count(db, atlasEvents), sharedMemory(db)];
    expect(atlasMarkRead(ctxFor(db, p), { node })).toMatchObject({ ok: false, error: "not_ready" });
    expect([count(db, atlasEvents), sharedMemory(db)]).toEqual(before);
  });

  it("chart, takeaway and eureka write once", () => {
    const { db, p, node } = scene();
    const ctx = ctxFor(db, p);
    expect(atlasChart(ctx, { question: "Stoicism and CBT", from: node })).toMatchObject({ charted: true });
    expect(atlasChart(ctx, { question: "  stoicism and CBT " })).toMatchObject({ alreadyCharted: true });
    expect(count(db, atlasSeeds)).toBe(1);

    expect(atlasTakeaway(ctx, { node, text: "Control what you can." })).toMatchObject({ saved: true });
    expect(atlasTakeaway(ctxFor(db, p, NEXT_DAY), { node, text: "control what you can" })).toMatchObject({
      alreadySaved: true,
    });

    expect(atlasEureka(ctx, { node, text: "Saw a play" })).toMatchObject({ logged: true });
    expect(atlasEureka(ctxFor(db, p, LATER_SAME_DAY), { node, text: "Saw a play" })).toMatchObject({
      alreadyLogged: true,
    });
    expect(atlasEureka(ctxFor(db, p, NEXT_DAY), { node, text: "Saw a play" })).toMatchObject({ logged: true });

    const verbs = eventsForPlayer(db, p.id).map((e) => e.verb);
    expect(verbs.filter((v) => v === "add_seed")).toHaveLength(1);
    expect(verbs.filter((v) => v === "takeaway")).toHaveLength(1);
    expect(verbs.filter((v) => v === "eureka")).toHaveLength(2);
  });
});

describe("parity with the web", () => {
  it("the same reads and quizzes leave the same levels through either path", () => {
    const web = scene();
    const agent = scene();
    const [a, b] = [web.w.all[0]!, web.w.all[4]!];
    const nodeOf = (db: DB, id: number) => db.select().from(atlasNodes).where(eq(atlasNodes.id, id)).get()!;

    // Web: the page open, the rung beacons and the quiz POST, as the routes call them.
    for (const id of [a, b]) {
      recordVisit(web.db, { player: web.p, node: nodeOf(web.db, id), now: NOW });
      for (const level of ["eli10", "onepager"] as const) {
        recordVisit(web.db, { player: web.p, node: nodeOf(web.db, id), rung: level, now: NOW });
      }
    }
    submitQuiz(web.db, { player: web.p, node: nodeOf(web.db, a), answers: WRONG, now: NOW });
    submitQuiz(web.db, { player: web.p, node: nodeOf(web.db, a), answers: RIGHT, now: NOW });

    // Agent: the same session in conversation.
    const ctx = ctxFor(agent.db, agent.p);
    for (const id of [a, b]) {
      atlasMarkRead(ctx, { node: id, level: "eli10" });
      atlasMarkRead(ctx, { node: id, level: "onepager" });
    }
    atlasQuiz(ctx, { node: a, answers: WRONG });
    atlasQuiz(ctx, { node: a, answers: RIGHT });

    const levels = (s: ReturnType<typeof scene>) => {
      const m = mapProgressFor(s.db, s.p.id, s.w.mapId);
      return { tiers: m.tiers, branches: m.branches, field: m.field, disciplines: m.disciplines, total: m.totalLevel };
    };
    expect(levels(agent)).toEqual(levels(web));
    expect(levels(agent).tiers[a]?.mastered).toBe(true);
    // The shared memory and the earned achievements match too.
    expect(sharedMemory(agent.db)).toBe(sharedMemory(web.db));
    const slugs = (s: ReturnType<typeof scene>) =>
      s.db.select({ slug: atlasAchievements.slug }).from(atlasAchievements).all().map((r) => r.slug).sort();
    expect(slugs(agent)).toEqual(slugs(web));
  });
});

describe("atlas_chart (discoveries)", () => {
  it("anchors the seed to where the player was and names the discoverer", () => {
    const { db, w, p } = scene();
    const where = w.all[4]!;
    open(db, p.id, w.all[0]!);
    open(db, p.id, where);
    const out = atlasChart(ctxFor(db, p), { question: "What does Stoicism have to do with CBT?" });
    expect(out).toMatchObject({ charted: true, chartedBy: "Way", near: { title: "Node 2.2" } });
    const seed = db.select().from(atlasSeeds).get()!;
    expect(seed).toMatchObject({ status: "pending", mapId: w.mapId, kind: "idea" });
    const e = eventsForPlayer(db, p.id).find((x) => x.verb === "add_seed")!;
    expect(e.nodeId).toBe(where);
    expect(eventData(e)).toMatchObject({ seedId: seed.id, via: "agent", chartedBy: "Way", fromNodeId: where });
  });

  it("points to an existing node instead of charting it", () => {
    const { db, p } = scene();
    const before = count(db, atlasEvents);
    expect(atlasChart(ctxFor(db, p), { question: "node 1.2" })).toMatchObject({ onMap: true, node: { title: "Node 1.2" } });
    expect(count(db, atlasSeeds)).toBe(0);
    expect(count(db, atlasEvents)).toBe(before);
  });

  it("is placed by the job next to its anchor, and the node reads as charted by the player", async () => {
    const { db, w, p } = scene();
    const other = seedWorld(db, 1, 1, "Music");
    const anchor = w.all[4]!;
    const branch = w.branches[1]!;
    atlasChart(ctxFor(db, p), { question: "Stoicism and CBT", from: anchor });

    const prompts: string[] = [];
    const llm: AtlasLlm = (prompt, zschema) => {
      prompts.push(prompt);
      return zschema.parse({
        action: "attach",
        parentId: branch,
        title: "Stoicism and CBT",
        blurb: "Did the Stoics invent therapy?",
        kind: "concept",
        reason: "A side passage.",
      });
    };
    const quiet = () => {};
    // Another map's run leaves the anchored seed alone.
    expect(await placePendingSeeds(db, other.mapId, { llm, log: quiet })).toMatchObject({ attached: [] });
    expect(prompts).toHaveLength(0);

    const res = await placePendingSeeds(db, w.mapId, { llm, log: quiet });
    expect(res.attached).toHaveLength(1);
    expect(prompts[0]).toContain(`while reading "Node 2.2" in branch [${branch}] Branch 2`);

    const read = atlasRead(ctxFor(db, p), { node: "Stoicism and CBT" }) as { node: { chartedBy?: string } };
    expect(read.node.chartedBy).toBe("Way");
  });
});

describe("atlas_journal", () => {
  it("narrates discoveries, takeaways and eurekas", () => {
    const { db, w, p, node } = scene();
    const ctx = ctxFor(db, p);
    atlasChart(ctx, { question: "Stoicism and CBT", from: node });
    atlasTakeaway(ctx, { node, text: "Control what you can." });
    atlasEureka(ctx, { node: w.branches[0]!, text: "Saw a play" });
    const lines = atlasJournal(ctx, {}).days.flatMap((d) => d.lines);
    expect(lines).toEqual(
      expect.arrayContaining([
        "charted a discovery off Node 1.1",
        'took away from Node 1.1: "Control what you can."',
        'eureka on Branch 1: "Saw a play"',
      ]),
    );
  });
});
