/**
 * PR-M4c: inhabitants. `atlas_meet` hands the agent a grounded character
 * sheet for a historical thinker (or two, for a dinner party) and the rules
 * for playing them. The server makes no model call: the agent is the GM and
 * plays the part; Atlas only supplies what the page says.
 *
 * Invariants (tested in meet.test.ts):
 *  - only a thinker with `living = false` and a ready one-pager may be met;
 *    a living, untagged (null) or non-thinker node refuses with the reason;
 *  - the one-pager is the only biography, handed over verbatim;
 *  - `meet` is logged once per node pair (either order) per player per day;
 *  - a dinner party carries any stored side-by-side whose column headers
 *    name both guests, rendered as the M1 table.
 * Meeting a fogged thinker is allowed (owner decision 2026-12-18): asking
 * for someone by name is choosing the detour. A meet never counts as a read.
 */
import { eq, inArray } from "drizzle-orm";
import { atlasNodes, atlasRungs } from "../../../db/schema";
import { eventData, eventsForPlayer, logEvent, type EventRow } from "../events";
import { currentClass } from "../game/classes";
import { onEventsLogged } from "../game/hooks";
import { nodeProgressFor } from "../progress";
import { rungFor, verifiedImagesFor, verifiedReadingsFor, type ImageRow } from "../rungs";
import type { Visual } from "../visuals";
import { normalizeTitle } from "../verify";
import { imageCredit, parseVisuals, renderRungForAgent, renderVisualText } from "./render";
import { resolveNode, type NodeRow } from "./resolve";
import { dayKey, nodeUrl, tierLabel, type AgentCtx } from "./tools";
import { NO_CHARACTER, teaser } from "./write";

export const MEET_VERB = "meet";
/** Side-by-sides handed to a dinner party, at most. */
export const MAX_SHARED_VISUALS = 2;

type Refusal = { ok: false; error: string; message: string };

/** Why this node can't be met, or null when it can. */
export const meetRefusal = (ctx: AgentCtx, node: NodeRow): Refusal | null => {
  if (node.kind !== "thinker") {
    return {
      ok: false,
      error: "not_a_thinker",
      message: `${node.title} is a ${node.kind === "branch" ? "region of the map" : node.kind}, not a person, so there's no one to meet. Read the page together instead.`,
    };
  }
  if (node.living === true) {
    return {
      ok: false,
      error: "living",
      message: `${node.title} is a living person, and Atlas never puts words in a living person's mouth. Read their page together instead.`,
    };
  }
  if (node.living !== false) {
    return {
      ok: false,
      error: "living_unknown",
      message: `Atlas isn't sure whether ${node.title} is a historical figure, so they can't be met yet. Read their page together instead.`,
    };
  }
  const rung = rungFor(ctx.db, node.id, "onepager");
  if (rung?.status !== "ready" || !rung.bodyMd) {
    return {
      ok: false,
      error: "no_page",
      message: `${node.title}'s one-pager isn't written yet, and a guest can only speak from their page. Opening the link on the web writes it.`,
    };
  }
  return null;
};

const LIKENESS = /\b(portrait|self-portrait|bust|statue|likeness|photograph|photo|painting|engraving|depiction|fresco|mosaic|relief)\b/i;

/** A verified image whose caption or file name reads as a likeness, else null. */
export const portraitOf = (images: readonly ImageRow[]): ImageRow | null =>
  images.find((i) => LIKENESS.test(`${i.caption ?? ""} ${i.fileTitle ?? ""}`)) ?? null;

const sheetFor = (ctx: AgentCtx & { player: NonNullable<AgentCtx["player"]> }, node: NodeRow) => {
  const rung = rungFor(ctx.db, node.id, "onepager")!;
  const images = verifiedImagesFor(ctx.db, node.id);
  const portrait = portraitOf(images);
  return {
    id: node.id,
    name: node.title,
    question: node.blurb,
    url: nodeUrl(ctx, node.mapId, node.id),
    biography: renderRungForAgent(rung.bodyMd!, rung.visualsJson, images),
    readings: verifiedReadingsFor(ctx.db, node.id).map((r) => ({
      title: r.title,
      author: r.author,
      kind: r.kind,
      url: r.url,
    })),
    portrait: portrait
      ? {
          url: portrait.thumbUrl ?? portrait.url,
          caption: portrait.caption,
          credit: imageCredit(portrait),
          source: portrait.descUrl,
        }
      : null,
    tier: tierLabel(nodeProgressFor(ctx.db, ctx.player.id, node.id).tier),
  };
};

/** True when a column header names this figure: the whole title, or its last word. */
export const headerNames = (header: string, title: string): boolean => {
  const h = ` ${normalizeTitle(header)} `;
  const t = normalizeTitle(title);
  if (!t) return false;
  if (h.includes(` ${t} `)) return true;
  const last = t.split(" ").at(-1) ?? "";
  return last.length >= 3 && h.includes(` ${last} `);
};

/** A side-by-side whose headers name both guests, in different columns. */
export const sideBySideNames = (v: Visual, a: string, b: string): boolean => {
  if (v.kind !== "sidebyside") return false;
  const ai = v.columns.findIndex((c) => headerNames(c.header, a));
  const bi = v.columns.findIndex((c, i) => i !== ai && headerNames(c.header, b));
  return ai >= 0 && bi >= 0;
};

/** Stored side-by-sides naming both guests, from any ready rung on either guest's map. */
export const sharedSideBySides = (ctx: AgentCtx, a: NodeRow, b: NodeRow): string[] => {
  const mapIds = [...new Set([a.mapId, b.mapId])];
  const rows = ctx.db
    .select({ visualsJson: atlasRungs.visualsJson, status: atlasRungs.status, nodeId: atlasRungs.nodeId })
    .from(atlasRungs)
    .innerJoin(atlasNodes, eq(atlasNodes.id, atlasRungs.nodeId))
    .where(inArray(atlasNodes.mapId, mapIds))
    .all();
  // The guests' own pages first, then the rest of the map.
  const own = (id: number) => (id === a.id || id === b.id ? 0 : 1);
  rows.sort((x, y) => own(x.nodeId) - own(y.nodeId) || x.nodeId - y.nodeId);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows) {
    if (r.status !== "ready") continue;
    for (const v of parseVisuals(r.visualsJson).values()) {
      if (!sideBySideNames(v, a.title, b.title)) continue;
      const text = renderVisualText(v);
      if (seen.has(text)) continue;
      seen.add(text);
      out.push(text);
      if (out.length === MAX_SHARED_VISUALS) return out;
    }
  }
  return out;
};

const RULES = [
  "You speak as the figure, hosted by the persona from atlas_briefing: the persona opens the scene, introduces the guest, and closes it.",
  "The biography is the one-pager, and it is the only source. Stay inside it: every claim, quote and story the figure tells comes from that page.",
  "For anything the page doesn't cover, step out of character and say \"the page doesn't say\". Never invent a fact, a quote or a life event.",
  "Put no modern opinions in their mouth: no views on today's politics, people or news. If asked, the persona steps in and says so.",
  "Keep it family-friendly, warm and playful; this is play, not a lecture.",
  "Offer the page link at the end so the player can read the real thing; a meet is not a read, so log atlas_mark_read only if they then read it.",
];

const DINNER_RULES = [
  "A dinner party: both guests are at the table. Each speaks only from their own page; where the pages disagree, let them disagree.",
  "If a side-by-side is given, it is the table's map of where they differ: show it when the conversation reaches that point.",
];

const DEBATE = {
  rules: [
    "Debate mode: the player picks a side. You argue the other side, in character, only from the page.",
    "The persona referees: keeps turns fair, calls out any claim that isn't on the page, and ends with what each side got right.",
    "Never let the player lose to something the page doesn't say.",
  ],
};

const isSkeptic = (classId: string | undefined) => !!classId && classId.endsWith("-skeptic");

/** Same unordered pair, same player, same day. */
const metToday = (events: readonly EventRow[], a: number, b: number | null, today: string): boolean =>
  events.some((e) => {
    if (e.verb !== MEET_VERB || dayKey(e.createdAt) !== today) return false;
    const w = eventData(e).withNodeId;
    const other = typeof w === "number" ? w : null;
    return (e.nodeId === a && other === b) || (b !== null && e.nodeId === b && other === a);
  });

/**
 * Meet a historical thinker, or two at once (a dinner party). Logs `meet`
 * once per pair per day and returns the sheet(s), any shared side-by-side,
 * the rules, and debate mode (offered first to a Skeptic).
 */
export const atlasMeet = (ctx: AgentCtx, args: { node: string | number; with?: string | number }) => {
  if (ctx.player === null) return NO_CHARACTER;
  const pctx = ctx as AgentCtx & { player: NonNullable<AgentCtx["player"]> };
  const { db, player, now } = pctx;

  const first = resolveNode(db, args.node);
  if (!first.ok) return first;
  const host = first.row;
  const refused = meetRefusal(ctx, host);
  if (refused) return refused;

  let guest: NodeRow | null = null;
  if (args.with !== undefined && args.with !== null && args.with !== "") {
    const second = resolveNode(db, args.with);
    if (!second.ok) return second;
    guest = second.row;
    if (guest.id === host.id) {
      return { ok: false as const, error: "same_person", message: "A dinner party needs two different guests." };
    }
    const refusedGuest = meetRefusal(ctx, guest);
    if (refusedGuest) return refusedGuest;
  }

  const today = dayKey(now);
  const already = metToday(eventsForPlayer(db, player.id), host.id, guest?.id ?? null, today);
  if (!already) {
    logEvent(db, {
      playerId: player.id,
      verb: MEET_VERB,
      mapId: host.mapId,
      nodeId: host.id,
      data: { ...(guest ? { withNodeId: guest.id } : {}), via: "agent" },
      at: now,
    });
    onEventsLogged(db, player.id);
  }

  const cls = currentClass(db, player.id);
  const skeptic = isSkeptic(cls?.id);
  return {
    ok: true as const,
    logged: !already,
    ...(already ? { alreadyLogged: true } : {}),
    mode: guest ? ("dinner_party" as const) : ("meet" as const),
    guests: guest ? [sheetFor(pctx, host), sheetFor(pctx, guest)] : [sheetFor(pctx, host)],
    ...(guest ? { sideBySide: sharedSideBySides(ctx, host, guest) } : {}),
    rules: guest ? [...RULES, ...DINNER_RULES] : RULES,
    debate: {
      offerFirst: skeptic,
      note: skeptic
        ? "This player is a Skeptic: offer debate mode before small talk."
        : "Debate mode is available if the player wants to argue a side.",
      rules: DEBATE.rules,
    },
    waitingOnTheWeb: already ? null : teaser(pctx),
  };
};
