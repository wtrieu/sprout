import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { atlasNodes, atlasRungs } from "../../db/schema";
import { recordVisit, submitQuiz } from "./actions";
import { eventsForPlayer } from "./events";
import { makeDb, makePlayer, seedWorld } from "./game/testkit";

const QUIZ = JSON.stringify(
  [0, 1, 2].map((i) => ({ question: `Question ${i}?`, choices: ["a", "b", "c", "d"], answer: i, why: `why ${i}` })),
);

const setup = () => {
  const db = makeDb();
  const w = seedWorld(db, 1, 2);
  const id = w.all[0]!;
  db.insert(atlasRungs).values({ nodeId: id, level: "onepager", status: "ready", bodyMd: "x", quizJson: QUIZ }).run();
  const node = () => db.select().from(atlasNodes).where(eq(atlasNodes.id, id)).get()!;
  return { db, w, node, p: makePlayer(db) };
};

describe("recordVisit", () => {
  it("stamps the shared memory even with no character, and logs nothing", () => {
    const { db, node } = setup();
    expect(recordVisit(db, { player: null, node: node(), rung: "onepager" })).toEqual({ opened: false, read: false });
    expect(node().visitCount).toBe(1);
    expect(db.select().from(atlasRungs).get()!.readCount).toBe(1);
  });

  it("logs a read only for a ready rung", () => {
    const { db, node, p } = setup();
    expect(recordVisit(db, { player: p, node: node(), rung: "deepdive" })).toEqual({ opened: false, read: false });
    expect(recordVisit(db, { player: p, node: node(), rung: "onepager" })).toEqual({ opened: false, read: true });
    expect(recordVisit(db, { player: p, node: node() })).toEqual({ opened: true, read: false });
    expect(node().visitCount).toBe(3);
    expect(eventsForPlayer(db, p.id).map((e) => e.verb)).toEqual(
      expect.arrayContaining(["read_rung", "open_node"]),
    );
  });
});

describe("submitQuiz", () => {
  it("grades on the web's rules: all three to pass, retry freely", () => {
    const { db, node, p } = setup();
    const miss = submitQuiz(db, { player: p, node: node(), answers: [0, 1, 3] });
    expect(miss).toMatchObject({ ok: true, grade: { passed: false, score: 2 } });
    const pass = submitQuiz(db, { player: p, node: node(), answers: [0, 1, 2] });
    expect(pass).toMatchObject({ ok: true, grade: { passed: true }, progress: { quiz: { attempts: 2 } } });
    expect(pass.ok && pass.progress.tier.mastered).toBe(true);
  });

  it("reports a node with no quiz", () => {
    const { db, w, p } = setup();
    const other = db.select().from(atlasNodes).where(eq(atlasNodes.id, w.all[1]!)).get()!;
    expect(submitQuiz(db, { player: p, node: other, answers: [0, 1, 2] })).toEqual({ ok: false, error: "no_quiz" });
  });
});
