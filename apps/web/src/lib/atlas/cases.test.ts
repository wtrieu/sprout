import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import type { DB } from "../../db/client";
import { fileCase } from "./actions";
import {
  OPEN_CASES_CAP,
  caseView,
  draftCase,
  maybeDraftWeeklyCase,
  publicFiling,
  type CaseDraft,
} from "./cases";
import { log, makeDb, makePlayer } from "./game/testkit";
import type { AtlasLlm } from "./llm";

const NOW = new Date("2026-12-16T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

/**
 * One branch ("The Renaissance") with five children, each with a ready
 * one-pager. Galileo's page carries a verified image: the artifact.
 */
const seed = (db: DB) => {
  const map = db.insert(schema.atlasMaps).values({ title: "Science", status: "ready" }).returning().get();
  const node = (parentId: number | null, position: number, title: string) =>
    db
      .insert(schema.atlasNodes)
      .values({ mapId: map.id, parentId, position, title, blurb: `Why does ${title} matter?`, kind: "concept" })
      .returning()
      .get();
  const branch = node(null, 0, "The Renaissance");
  const kids = ["Galileo", "Kepler", "Telescopes", "The Inquisition", "Venus phases"].map((t, i) =>
    node(branch.id, i, t),
  );
  for (const n of [branch, ...kids]) {
    db.insert(schema.atlasRungs)
      .values({
        nodeId: n.id,
        level: "onepager",
        status: "ready",
        bodyMd: `### ${n.title}\nThe page about ${n.title}, verbatim.\n\n[[image:bust]]`,
        readyAt: NOW,
      })
      .run();
  }
  const image = db
    .insert(schema.atlasImages)
    .values({
      nodeId: kids[0].id,
      slug: "moon",
      query: "Sidereus Nuncius moon",
      caption: "Galileo's moon drawings, 1610.",
      status: "verified",
      fileTitle: "File:Galileo moon.jpg",
      url: "https://upload.wikimedia.org/moon.jpg",
      thumbUrl: "https://upload.wikimedia.org/thumb/moon.jpg",
      author: "Galileo Galilei",
      license: "Public domain",
      proposedBy: "onepager",
    })
    .returning()
    .get();
  const [galileo, kepler, telescopes, inquisition, venus] = kids;
  return { map, branch, galileo, kepler, telescopes, inquisition, venus, image };
};

const DRAFT: CaseDraft = {
  title: "The Moon on Trial",
  question: "Why did these moon drawings get their author in trouble?",
  filing: {
    question: "What did the drawings undercut?",
    choices: ["Perfect heavens", "Tides", "Comets", "Sunspots"],
    answer: 0,
    why: "Mountains on the moon meant the heavens weren't perfect.",
  },
  reveal_md: "The drawings showed **mountains** on the moon. Together with the phases of Venus, they undercut the old picture of a perfect sky.",
};

type Calls = { picks: string[]; writers: string[]; judges: string[] };

const fakeLlm = (
  calls: Calls,
  opts: { picks?: number[][]; drafts?: CaseDraft[]; verdicts?: Array<"approve" | "revise"> } = {},
): AtlasLlm =>
  ((prompt: string, zschema: { parse: (x: unknown) => unknown }) => {
    if (prompt.includes("CANDIDATE CLUE PAGES")) {
      calls.picks.push(prompt);
      const ids = opts.picks?.[calls.picks.length - 1] ?? opts.picks?.at(-1) ?? [];
      return zschema.parse({ clue_node_ids: ids });
    }
    if (prompt.includes("exacting editor checking a detective case")) {
      calls.judges.push(prompt);
      const v = opts.verdicts?.[calls.judges.length - 1] ?? "approve";
      return zschema.parse(
        v === "approve" ? { verdict: v } : { verdict: v, problems: ["the reveal adds a date"], fixes: ["drop the date"] },
      );
    }
    if (prompt.includes("THE CLUE PAGES (the ONLY source")) {
      calls.writers.push(prompt);
      return zschema.parse(opts.drafts?.[calls.writers.length - 1] ?? DRAFT);
    }
    throw new Error(`unexpected prompt: ${prompt.slice(0, 80)}`);
  }) as AtlasLlm;

const newCalls = (): Calls => ({ picks: [], writers: [], judges: [] });
const quiet = () => {};

const readAt = (db: DB, playerId: number, nodeId: number, at: Date) =>
  log(db, playerId, "read_rung", nodeId, { at, data: { level: "onepager" } });

describe("draftCase", () => {
  it("picks clues from the candidates, hands the writer those pages verbatim, and lands ready", () => {
    const db = makeDb();
    const w = seed(db);
    const player = makePlayer(db);
    readAt(db, player.id, w.galileo.id, NOW);
    const calls = newCalls();
    const res = draftCase(db, w.map.id, {
      llm: fakeLlm(calls, { picks: [[w.venus.id, w.inquisition.id]] }),
      playerId: player.id,
      now: NOW,
      log: quiet,
    });
    expect(res.status).toBe("ready");
    if (res.status !== "ready") return;
    expect(JSON.parse(res.case.clueNodeIds!)).toEqual([w.venus.id, w.inquisition.id]);
    expect(res.case.imageId).toBe(w.image.id);
    // The pick sees ids, titles and questions; the artifact's own node is no candidate.
    expect(calls.picks[0]).toContain(`${w.kepler.id} · Kepler`);
    expect(calls.picks[0]).not.toContain(`${w.galileo.id} · Galileo`);
    // The writer gets the chosen one-pagers verbatim (markers stripped), and no others.
    expect(calls.writers[0]).toContain("The page about Venus phases, verbatim.");
    expect(calls.writers[0]).toContain("The page about The Inquisition, verbatim.");
    expect(calls.writers[0]).not.toContain("The page about Kepler");
    expect(calls.writers[0]).not.toContain("[[image:");
    expect(calls.judges).toHaveLength(1);
  });

  it("repairs an invented clue id once, then fails", () => {
    const db = makeDb();
    const w = seed(db);
    const calls = newCalls();
    const res = draftCase(db, w.map.id, {
      llm: fakeLlm(calls, { picks: [[w.kepler.id, 9999]] }),
      playerId: null,
      now: NOW,
      log: quiet,
    });
    expect(calls.picks).toHaveLength(2);
    expect(calls.picks[1]).toContain("only ids from the list");
    expect(calls.writers).toEqual([]);
    expect(res.status).toBe("failed");
    if (res.status === "failed") expect(res.error).toContain("9999");
  });

  it("needs one clue the player hasn't read, and one read 30+ days ago when there is one", () => {
    const db = makeDb();
    const w = seed(db);
    const player = makePlayer(db);
    readAt(db, player.id, w.kepler.id, new Date(NOW.getTime() - 40 * DAY));
    readAt(db, player.id, w.telescopes.id, NOW);
    const calls = newCalls();
    // First pick: both already read → repaired into an unread page plus the old one.
    const res = draftCase(db, w.map.id, {
      llm: fakeLlm(calls, { picks: [[w.telescopes.id, w.kepler.id], [w.kepler.id, w.venus.id]] }),
      playerId: player.id,
      now: NOW,
      log: quiet,
    });
    expect(calls.picks[0]).toContain(`${w.kepler.id} · Kepler · Why does Kepler matter? · read long ago`);
    expect(calls.picks[0]).toContain(`${w.venus.id} · Venus phases · Why does Venus phases matter? · unread`);
    expect(calls.picks[1]).toContain("NOT read");
    expect(res.status).toBe("ready");

    const second = newCalls();
    const old = draftCase(db, w.map.id, { llm: fakeLlm(second, { picks: [[w.venus.id, w.inquisition.id]] }), playerId: player.id, now: NOW, log: quiet });
    // No second image to build on.
    expect(old.status).toBe("no-artifact");
  });

  it("rejects a pick that skips the long-ago page", () => {
    const db = makeDb();
    const w = seed(db);
    const player = makePlayer(db);
    readAt(db, player.id, w.kepler.id, new Date(NOW.getTime() - 31 * DAY));
    const calls = newCalls();
    const res = draftCase(db, w.map.id, {
      llm: fakeLlm(calls, { picks: [[w.venus.id, w.inquisition.id]] }),
      playerId: player.id,
      now: NOW,
      log: quiet,
    });
    expect(res.status).toBe("failed");
    if (res.status === "failed") expect(res.error).toContain("30+ days ago");
  });

  it("revises once on the judge's no, then fails on a second no", () => {
    const db = makeDb();
    const w = seed(db);
    const revised = newCalls();
    const ok = draftCase(db, w.map.id, {
      llm: fakeLlm(revised, { picks: [[w.venus.id, w.inquisition.id]], verdicts: ["revise", "approve"] }),
      playerId: null,
      now: NOW,
      log: quiet,
    });
    expect(ok.status).toBe("ready");
    expect(revised.writers).toHaveLength(2);
    expect(revised.writers[1]).toContain("drop the date");

    // A second image, so a second case can be drafted.
    db.insert(schema.atlasImages)
      .values({ nodeId: w.kepler.id, slug: "orbit", query: "Kepler orbit", status: "verified", fileTitle: "File:K.jpg", proposedBy: "onepager" })
      .run();
    const twice = newCalls();
    const failed = draftCase(db, w.map.id, {
      llm: fakeLlm(twice, { picks: [[w.venus.id, w.inquisition.id]], verdicts: ["revise", "revise"] }),
      playerId: null,
      now: NOW,
      log: quiet,
    });
    expect(failed.status).toBe("failed");
    expect(twice.writers).toHaveLength(2);
    expect(twice.judges).toHaveLength(2);
    const row = db.select().from(schema.atlasCases).where(eq(schema.atlasCases.id, failed.status === "failed" ? failed.case.id : 0)).get();
    expect(row).toMatchObject({ status: "failed", filingJson: null, revealMd: null });
  });

  it("sends an over-long reveal back as a revision before the judge sees it", () => {
    const db = makeDb();
    const w = seed(db);
    const calls = newCalls();
    const long = { ...DRAFT, reveal_md: Array.from({ length: 220 }, (_, i) => `w${i}`).join(" ") };
    const res = draftCase(db, w.map.id, {
      llm: fakeLlm(calls, { picks: [[w.venus.id, w.inquisition.id]], drafts: [long, DRAFT] }),
      playerId: null,
      now: NOW,
      log: quiet,
    });
    expect(res.status).toBe("ready");
    expect(calls.writers[1]).toContain("keep it to 200");
    expect(calls.judges).toHaveLength(1);
  });

  it("writes nothing when no image qualifies", () => {
    const db = makeDb();
    const w = seed(db);
    db.delete(schema.atlasImages).run();
    const calls = newCalls();
    expect(draftCase(db, w.map.id, { llm: fakeLlm(calls), playerId: null, log: quiet }).status).toBe("no-artifact");
    expect(db.select().from(schema.atlasCases).all()).toEqual([]);
    expect(calls.picks).toEqual([]);
  });
});

describe("filing and what a player sees", () => {
  const readyCase = () => {
    const db = makeDb();
    const w = seed(db);
    const player = makePlayer(db);
    const res = draftCase(db, w.map.id, {
      llm: fakeLlm(newCalls(), { picks: [[w.venus.id, w.inquisition.id]] }),
      playerId: player.id,
      now: NOW,
      log: quiet,
    });
    if (res.status !== "ready") throw new Error("case did not draft");
    return { db, w, player, row: res.case };
  };

  it("keeps the answer, why and reveal secret until a correct filing", () => {
    const { db, player, row } = readyCase();
    const secrets = [DRAFT.filing.why, "mountains", "\"answer\""];
    const before = JSON.stringify([caseView(db, row, player.id), publicFiling(row)]);
    for (const s of secrets) expect(before).not.toContain(s);

    const miss = fileCase(db, { caseId: row.id, player, choice: 2 });
    expect(miss).toEqual({ ok: true, correct: false, attempts: 1 });
    for (const s of secrets) expect(JSON.stringify(miss)).not.toContain(s);
    expect(caseView(db, row, player.id)?.solution).toBeNull();

    const hit = fileCase(db, { caseId: row.id, player, choice: 0, via: "agent" });
    expect(hit.ok && hit.correct).toBe(true);
    if (hit.ok && hit.correct) {
      expect(hit.case.solution).toEqual({ revealMd: DRAFT.reveal_md, why: DRAFT.filing.why });
      expect(hit.attempts).toBe(2);
    }
    const events = db.select().from(schema.atlasEvents).where(eq(schema.atlasEvents.verb, "file_case")).all();
    expect(events.map((e) => JSON.parse(e.data!))).toEqual([
      { caseId: row.id, correct: false },
      { caseId: row.id, correct: true, via: "agent" },
    ]);
  });

  it("shows an unread clue as a rumor and a read one by name", () => {
    const { db, w, player, row } = readyCase();
    const view = caseView(db, row, player.id)!;
    expect(view.clues).toEqual([
      { nodeId: w.venus.id, found: false, title: null, question: "Why does Venus phases matter?" },
      { nodeId: w.inquisition.id, found: false, title: null, question: "Why does The Inquisition matter?" },
    ]);
    readAt(db, player.id, w.venus.id, NOW);
    const after = caseView(db, row, player.id)!;
    expect(after.clues[0]).toMatchObject({ found: true, title: "Venus phases" });
    expect(after.cluesFound).toBe(1);
  });

  it("refuses a case that isn't ready", () => {
    const { db, player } = readyCase();
    expect(fileCase(db, { caseId: 999, player, choice: 0 })).toEqual({ ok: false, error: "not_found" });
  });
});

describe("maybeDraftWeeklyCase", () => {
  it(`drafts only while fewer than ${OPEN_CASES_CAP} ready cases are unfiled`, () => {
    const db = makeDb();
    const w = seed(db);
    const player = makePlayer(db);
    for (const n of [w.kepler, w.telescopes]) {
      db.insert(schema.atlasImages)
        .values({ nodeId: n.id, slug: `pic-${n.id}`, query: n.title, status: "verified", fileTitle: `File:${n.id}.jpg`, proposedBy: "onepager" })
        .run();
    }
    const llm = fakeLlm(newCalls(), { picks: [[w.venus.id, w.inquisition.id]] });
    const first = maybeDraftWeeklyCase(db, w.map.id, { llm, playerId: null, now: NOW, log: quiet });
    const second = maybeDraftWeeklyCase(db, w.map.id, { llm, playerId: null, now: NOW, log: quiet });
    expect(first && second).toBeTruthy();

    const capped = newCalls();
    expect(maybeDraftWeeklyCase(db, w.map.id, { llm: fakeLlm(capped), playerId: null, now: NOW, log: quiet })).toBeNull();
    expect(capped.picks).toEqual([]);

    fileCase(db, { caseId: first!.id, player, choice: 0 });
    const third = maybeDraftWeeklyCase(db, w.map.id, { llm, playerId: null, now: NOW, log: quiet });
    expect(third?.status).toBe("ready");
  });
});
