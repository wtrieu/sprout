import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "../../../db/client";
import { atlasAchievements, atlasClassOffers, atlasImages, atlasNodes, atlasRungs } from "../../../db/schema";
import { eventData, eventsForPlayer } from "../events";
import { makeDb, makePlayer, seedWorld } from "../game/testkit";
import type { PlayerRow } from "../players";
import type { Visual } from "../visuals";
import { atlasMeet, headerNames, portraitOf, sideBySideNames } from "./meet";
import type { AgentCtx } from "./tools";

const NOW = new Date("2026-12-10T15:00:00");
const LATER_SAME_DAY = new Date("2026-12-10T21:00:00");
const NEXT_DAY = new Date("2026-12-11T10:00:00");

const ctxFor = (db: DB, player: PlayerRow | null, now = NOW): AgentCtx => ({
  db,
  player,
  now,
  baseUrl: "https://sprout.example",
});

const sbs = (slug: string, a: string, b: string): Visual => ({
  kind: "sidebyside",
  slug,
  title: `${a} and ${b}`,
  caption: null,
  columns: [
    { header: a, rows: ["one", "two"] },
    { header: b, rows: ["three", "four"] },
  ],
  row_labels: null,
});

/** Three thinkers (dead, dead, living), one untagged thinker, one school. */
const scene = () => {
  const db = makeDb();
  const w = seedWorld(db, 1, 5);
  const [kant, hume, living, untagged, school] = w.all as [number, number, number, number, number];
  const tag = (id: number, title: string, kind: "thinker" | "school", alive: boolean | null) =>
    db.update(atlasNodes).set({ title, kind, living: alive }).where(eq(atlasNodes.id, id)).run();
  tag(kant, "Immanuel Kant", "thinker", false);
  tag(hume, "David Hume", "thinker", false);
  tag(living, "Eric Evans", "thinker", true);
  tag(untagged, "Somebody Unsure", "thinker", null);
  tag(school, "Stoicism", "school", null);
  for (const id of w.all) {
    db.insert(atlasRungs)
      .values({
        nodeId: id,
        level: "onepager",
        status: "ready",
        bodyMd: `### Life\nPage for node ${id}.\n\n[[visual:${id === kant ? "pair" : "none"}]]`,
        visualsJson: id === kant ? JSON.stringify([sbs("pair", "Kant", "Hume"), sbs("other", "Kant", "Leibniz")]) : null,
      })
      .run();
  }
  const img = (nodeId: number, slug: string, caption: string, position: number) =>
    db.insert(atlasImages)
      .values({
        nodeId,
        slug,
        query: slug,
        caption,
        status: "verified",
        proposedBy: "onepager",
        url: `https://img/${slug}.jpg`,
        thumbUrl: `https://img/${slug}-thumb.jpg`,
        author: "Someone",
        license: "CC BY-SA 4.0",
        position,
      })
      .run();
  img(kant, "tomb", "Kant's tomb in Kaliningrad", 0);
  img(kant, "face", "A portrait of Kant, around 1790", 1);
  const p = makePlayer(db);
  return { db, w, p, kant, hume, living, untagged, school };
};

const meets = (db: DB, p: PlayerRow) => eventsForPlayer(db, p.id).filter((e) => e.verb === "meet");

describe("atlas_meet refusals", () => {
  it("refuses living, unsure and non-thinker nodes, and pages that aren't written, logging nothing", () => {
    const s = scene();
    const ctx = ctxFor(s.db, s.p);
    expect(atlasMeet(ctx, { node: s.living })).toMatchObject({ ok: false, error: "living" });
    expect(atlasMeet(ctx, { node: s.untagged })).toMatchObject({ ok: false, error: "living_unknown" });
    expect(atlasMeet(ctx, { node: s.school })).toMatchObject({ ok: false, error: "not_a_thinker" });
    // A refused second guest refuses the whole party.
    expect(atlasMeet(ctx, { node: s.kant, with: s.living })).toMatchObject({ ok: false, error: "living" });
    expect(atlasMeet(ctx, { node: s.kant, with: s.kant })).toMatchObject({ ok: false, error: "same_person" });
    s.db.update(atlasRungs).set({ status: "drafting" }).where(eq(atlasRungs.nodeId, s.hume)).run();
    expect(atlasMeet(ctx, { node: s.hume })).toMatchObject({ ok: false, error: "no_page" });
    expect(meets(s.db, s.p)).toHaveLength(0);
  });

  it("needs a character", () => {
    const s = scene();
    expect(atlasMeet(ctxFor(s.db, null), { node: s.kant })).toMatchObject({ ok: false, error: "no_character" });
  });
});

describe("atlas_meet sheet", () => {
  it("hands over the one-pager verbatim, a likeness only, the tier and the rules", () => {
    const s = scene();
    const out = atlasMeet(ctxFor(s.db, s.p), { node: "Immanuel Kant" });
    if (!out.ok) throw new Error(out.message);
    expect(out.mode).toBe("meet");
    const [sheet] = out.guests;
    expect(sheet!.name).toBe("Immanuel Kant");
    expect(sheet!.biography).toContain(`Page for node ${s.kant}.`);
    // The marker is drawn as the M1 table, like atlas_read.
    expect(sheet!.biography).toContain("| Kant | Hume |");
    // The tomb comes first by position, but only a likeness is a portrait.
    expect(sheet!.portrait?.caption).toBe("A portrait of Kant, around 1790");
    expect(sheet!.tier).toBeTruthy();
    expect(out.rules.join(" ")).toMatch(/the page doesn't say/);
    expect(out).not.toHaveProperty("sideBySide");
  });

  it("returns no portrait when no image reads as a likeness", () => {
    const s = scene();
    const out = atlasMeet(ctxFor(s.db, s.p), { node: s.hume });
    if (!out.ok) throw new Error(out.message);
    expect(out.guests[0]!.portrait).toBeNull();
  });
});

describe("meet idempotency", () => {
  it("logs once per pair per day, in either order", () => {
    const s = scene();
    expect(atlasMeet(ctxFor(s.db, s.p), { node: s.kant })).toMatchObject({ ok: true, logged: true });
    expect(atlasMeet(ctxFor(s.db, s.p, LATER_SAME_DAY), { node: s.kant })).toMatchObject({
      ok: true,
      logged: false,
      alreadyLogged: true,
    });
    // A dinner party is a different pair from a solo meet.
    expect(atlasMeet(ctxFor(s.db, s.p), { node: s.kant, with: s.hume })).toMatchObject({ logged: true });
    expect(atlasMeet(ctxFor(s.db, s.p), { node: s.hume, with: s.kant })).toMatchObject({ logged: false });
    expect(atlasMeet(ctxFor(s.db, s.p, NEXT_DAY), { node: s.kant })).toMatchObject({ logged: true });
    const rows = meets(s.db, s.p);
    expect(rows).toHaveLength(3);
    expect(rows.every((e) => eventData(e).via === "agent")).toBe(true);
    expect(rows.filter((e) => eventData(e).withNodeId === s.hume)).toHaveLength(1);
  });
});

describe("dinner party", () => {
  it("adds the side-by-side naming both guests, and grants dinner-party", () => {
    const s = scene();
    const out = atlasMeet(ctxFor(s.db, s.p), { node: s.hume, with: "Immanuel Kant" });
    if (!out.ok) throw new Error(out.message);
    expect(out.mode).toBe("dinner_party");
    expect(out.guests.map((g) => g.name)).toEqual(["David Hume", "Immanuel Kant"]);
    expect(out.sideBySide).toHaveLength(1);
    expect(out.sideBySide![0]).toContain("| Kant | Hume |");
    expect(out.sideBySide!.join("\n")).not.toContain("Leibniz");
    const slugs = s.db
      .select({ slug: atlasAchievements.slug })
      .from(atlasAchievements)
      .where(eq(atlasAchievements.playerId, s.p.id))
      .all()
      .map((r) => r.slug);
    expect(slugs).toContain("dinner-party");
  });

  it("matches a header by full name or surname, never inside another word", () => {
    expect(headerNames("Kant", "Immanuel Kant")).toBe(true);
    expect(headerNames("Immanuel Kant (1724-1804)", "Immanuel Kant")).toBe(true);
    expect(headerNames("Kantian ethics", "Immanuel Kant")).toBe(false);
    expect(headerNames("Laozi", "Laozi")).toBe(true);
    expect(sideBySideNames(sbs("x", "Kant", "Hume"), "David Hume", "Immanuel Kant")).toBe(true);
    // Both guests in one header is not a side-by-side of the two.
    expect(sideBySideNames(sbs("x", "Kant and Hume", "Leibniz"), "Immanuel Kant", "David Hume")).toBe(false);
  });
});

describe("debate mode", () => {
  it("is offered first to a Skeptic", () => {
    const s = scene();
    const before = atlasMeet(ctxFor(s.db, s.p), { node: s.kant });
    if (!before.ok) throw new Error(before.message);
    expect(before.debate.offerFirst).toBe(false);
    s.db.insert(atlasClassOffers)
      .values({ playerId: s.p.id, gateLevel: 5, options: "[]", status: "accepted", choice: "reasoning-skeptic" })
      .run();
    const after = atlasMeet(ctxFor(s.db, s.p), { node: s.kant });
    if (!after.ok) throw new Error(after.message);
    expect(after.debate.offerFirst).toBe(true);
  });
});

describe("portraitOf", () => {
  it("skips non-likenesses", () => {
    const row = (caption: string) => ({ caption, fileTitle: null }) as Parameters<typeof portraitOf>[0][number];
    expect(portraitOf([row("Title page of the Critique"), row("Bust of Kant")])?.caption).toBe("Bust of Kant");
    expect(portraitOf([row("Kant's tomb")])).toBeNull();
  });
});
