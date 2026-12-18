import { describe, expect, it } from "vitest";
import * as schema from "../../../db/schema";
import type { DB } from "../../../db/client";
import { log, makeDb, makePlayer } from "../game/testkit";
import type { PlayerRow } from "../players";
import { atlasCase, atlasFileCase } from "./cases";
import type { AgentCtx } from "./tools";

const NOW = new Date("2026-12-16T12:00:00Z");
const BASE = "https://sprout.example";
const ctxFor = (db: DB, player: PlayerRow | null): AgentCtx => ({ db, player, now: NOW, baseUrl: BASE });

const FILING = {
  question: "What did the drawings undercut?",
  choices: ["Perfect heavens", "Tides", "Comets", "Sunspots"],
  answer: 0,
  why: "SECRET-WHY mountains meant the heavens weren't perfect.",
};
const REVEAL = "SECRET-REVEAL The drawings showed mountains on the moon.";

/** A map with a ready case: artifact on Galileo, clues Venus phases and Kepler. */
const seed = (db: DB) => {
  const map = db.insert(schema.atlasMaps).values({ title: "Science", status: "ready" }).returning().get();
  const node = (title: string) =>
    db
      .insert(schema.atlasNodes)
      .values({ mapId: map.id, parentId: null, position: 0, title, blurb: `Why does ${title} matter?`, kind: "concept" })
      .returning()
      .get();
  const [galileo, venus, kepler] = ["Galileo", "Venus phases", "Kepler"].map(node);
  const image = db
    .insert(schema.atlasImages)
    .values({
      nodeId: galileo.id,
      slug: "moon",
      query: "moon",
      caption: "Galileo's moon drawings, 1610.",
      status: "verified",
      thumbUrl: "https://upload.wikimedia.org/thumb/moon.jpg",
      descUrl: "https://commons.wikimedia.org/wiki/File:Moon.jpg",
      author: "Galileo Galilei",
      license: "Public domain",
      proposedBy: "onepager",
    })
    .returning()
    .get();
  const row = db
    .insert(schema.atlasCases)
    .values({
      mapId: map.id,
      imageId: image.id,
      title: "The Moon on Trial",
      question: "Why did these drawings get their author in trouble?",
      clueNodeIds: JSON.stringify([venus.id, kepler.id]),
      filingJson: JSON.stringify(FILING),
      revealMd: REVEAL,
      status: "ready",
      readyAt: NOW,
    })
    .returning()
    .get();
  return { map, venus, kepler, row };
};

const hasSecret = (out: unknown) => /SECRET|"answer"/.test(JSON.stringify(out));

describe("atlas_case", () => {
  it("lists cases and shows unread clues as rumors, with no secrets", () => {
    const db = makeDb();
    const w = seed(db);
    const player = makePlayer(db);
    log(db, player.id, "read_rung", w.kepler.id, { at: NOW, data: { level: "onepager" } });
    const ctx = ctxFor(db, player);

    const list = atlasCase(ctx, {});
    expect(list.ok && "cases" in list && list.cases).toEqual([
      expect.objectContaining({ id: w.row.id, filed: false, cluesFound: "1 of 2", url: `${BASE}/atlas/${w.map.id}/cases/${w.row.id}` }),
    ]);

    const one = atlasCase(ctx, { case: "the moon on trial" });
    expect(one).toMatchObject({
      ok: true,
      artifact: { caption: "Galileo's moon drawings, 1610.", attribution: "Galileo Galilei · Public domain" },
      clues: [
        { found: false, rumor: "Why does Venus phases matter?" },
        { found: true, title: "Kepler" },
      ],
    });
    expect(JSON.stringify(one)).not.toContain("Venus phases\"");
    expect(hasSecret(list) || hasSecret(one)).toBe(false);
  });

  it("files statelessly: choices without the answer, a bare miss, the reveal on a hit", () => {
    const db = makeDb();
    const w = seed(db);
    const player = makePlayer(db);
    const ctx = ctxFor(db, player);

    const ask = atlasFileCase(ctx, { case: w.row.id });
    expect(ask).toMatchObject({ ok: true, question: FILING.question, choices: FILING.choices.map((text, pick) => ({ pick, text })) });
    expect(hasSecret(ask)).toBe(false);

    const miss = atlasFileCase(ctx, { case: w.row.id, choice: 3 });
    expect(miss).toMatchObject({ ok: true, correct: false, attempts: 1 });
    expect(hasSecret(miss)).toBe(false);
    expect(hasSecret(atlasCase(ctx, { case: w.row.id }))).toBe(false);

    const hit = atlasFileCase(ctx, { case: String(w.row.id), choice: 0 });
    expect(hit).toMatchObject({ ok: true, correct: true, solution: { revealMd: REVEAL, why: FILING.why } });
    expect(atlasCase(ctx, { case: w.row.id })).toMatchObject({ filed: true, solution: { revealMd: REVEAL } });
  });

  it("refuses a filing without a character, and an unknown case", () => {
    const db = makeDb();
    const w = seed(db);
    expect(atlasFileCase(ctxFor(db, null), { case: w.row.id, choice: 0 })).toMatchObject({ ok: false, error: "no_character" });
    expect(db.select().from(schema.atlasEvents).all()).toEqual([]);
    expect(atlasCase(ctxFor(db, null), { case: 999 })).toMatchObject({ ok: false, error: "not_found" });
  });
});
