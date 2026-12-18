/**
 * Atlas for agents (docs/atlas-agents.md): the read-only world state an
 * agent needs to play game master. Each tool is a plain function
 * `(ctx, args) → JSON`, so the MCP server (server.ts) is a thin shell and
 * everything here is tested on the in-memory DB.
 *
 * Invariants (PR-M1, tested):
 *  - nothing here writes: no events, no node/rung columns, no reapers, no
 *    LLM calls, no spawned jobs (the PR-M2 write tools live in write.ts);
 *  - quiz answers never leave the server; unrevealed achievements, loot and
 *    offers surface only as counts;
 *  - only verified readings and images;
 *  - fog is respected per player: a fogged node is a rumor (its question,
 *    never its title) until the player opens it; the found object withholds
 *    its node and caption the same way.
 */
import { and, asc, eq, gte, inArray, isNotNull } from "drizzle-orm";
import type { DB } from "../../../db/client";
import {
  atlasAchievements,
  atlasMaps,
  atlasNodes,
  atlasRungLevels,
  atlasRungs,
  children,
  type AtlasRungLevel,
} from "../../../db/schema";
import { ageInMonths, formatAge } from "../../age";
import { eventData, eventsForPlayer, type EventRow } from "../events";
import { deliverablePickView, activeMapId, weekStartOf } from "../frontier";
import { tierFor, type NodeTier } from "../game";
import { currentClass, nextGateFor } from "../game/classes";
import { pendingFor } from "../game/pending";
import { greetingsFor } from "../greetings";
import { listBookmarkViews, type BookmarkView } from "../kid";
import { hashSeed, personaLine } from "../persona";
import { anchorNodeId, frontierCandidates, type FrontierNode } from "../picker";
import type { PlayerRow } from "../players";
import { mapGreetingContext, mapProgressFor, type MapProgress } from "../progress";
import { parseQuizJson, quizState } from "../quiz";
import { rungFor, rungsFor, verifiedImagesFor, verifiedReadingsFor } from "../rungs";
import { childFinds, nodeOrigin } from "../seeds";
import { imageCredit, renderRungForAgent } from "./render";
import { normalizeTitle, resolveMap, resolveNode, type NodeRow } from "./resolve";
import { voiceSheet, type VoiceSheet } from "./voice";

export type AgentCtx = {
  db: DB;
  /** The request's character; null = the shared read-only view (no fog, no progress). */
  player: PlayerRow | null;
  now: Date;
  /** Where deep links point (SPROUT_BASE_URL). */
  baseUrl: string;
};

export const PROVENANCE =
  "Prose is model-drafted for this atlas; every reading and image was machine-verified before it was stored.";

/** How the levels read in a sentence ("read the deep dive of …"). */
export const LEVEL_NAMES: Record<AtlasRungLevel, string> = {
  eli10: "like-I'm-10 version",
  onepager: "one-pager",
  deepdive: "deep dive",
};

const RUMORS = 3;
const DOORS = 3;
const FOUND_POOL = 8;

// --- small helpers -------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");
/** Local calendar day, the key a greeting or found object holds for. */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const trimBase = (base: string) => base.replace(/\/+$/, "");
const mapUrl = (ctx: AgentCtx, mapId: number) => `${trimBase(ctx.baseUrl)}/atlas/${mapId}`;
export const nodeUrl = (ctx: AgentCtx, mapId: number, nodeId: number, level?: AtlasRungLevel) =>
  `${mapUrl(ctx, mapId)}/${nodeId}${level && level !== "onepager" ? `?rung=${level}` : ""}`;

/** Verbs that put the player on a node's page (the same ones that mark a tier seen). */
export const PRESENCE_VERBS = new Set(["open_node", "read_rung", "pass_quiz"]);

/** First and last time this player was on each node, from their own log. */
const presence = (events: readonly EventRow[]): Map<number, { first: Date; last: Date }> => {
  const out = new Map<number, { first: Date; last: Date }>();
  for (const e of events) {
    if (e.nodeId == null || !PRESENCE_VERBS.has(e.verb)) continue;
    const p = out.get(e.nodeId);
    if (!p) out.set(e.nodeId, { first: e.createdAt, last: e.createdAt });
    else if (e.createdAt > p.last) p.last = e.createdAt;
  }
  return out;
};

/**
 * The picker's input, re-based on one player's memory. The node columns are
 * the household's shared memory (the weekly note reads them); an agent talks
 * to one person, so "visited" and "where you left off" are theirs.
 */
const frontierNodes = (nodes: readonly NodeRow[], events: readonly EventRow[] | null): FrontierNode[] => {
  const mine = events ? presence(events) : null;
  return nodes.map((n) => ({
    id: n.id,
    parentId: n.parentId,
    position: n.position,
    skipped: n.skipped,
    seedId: n.seedId,
    visitedAt: mine ? (mine.get(n.id)?.first ?? null) : n.visitedAt,
    lastOpenedAt: mine ? (mine.get(n.id)?.last ?? null) : n.lastOpenedAt,
  }));
};

const mapNodesOf = (db: DB, mapId: number): NodeRow[] =>
  db
    .select()
    .from(atlasNodes)
    .where(eq(atlasNodes.mapId, mapId))
    .orderBy(asc(atlasNodes.position), asc(atlasNodes.id))
    .all();

export const tierLabel = (t: NodeTier): string =>
  t.mastered
    ? "mastered ★"
    : t.deepdive
      ? "read the deep dive"
      : t.onepager
        ? "read the one-pager"
        : t.eli10
          ? "read the like-I'm-10"
          : t.seen
            ? "visited"
            : "unexplored";

/** Ready one-pager hooks by node — the one-line teaser shown above each page. */
const hooksFor = (db: DB, nodeIds: number[]): Map<number, string> => {
  if (nodeIds.length === 0) return new Map();
  const rows = db
    .select({ nodeId: atlasRungs.nodeId, hook: atlasRungs.hook })
    .from(atlasRungs)
    .where(
      and(
        inArray(atlasRungs.nodeId, nodeIds),
        eq(atlasRungs.level, "onepager"),
        eq(atlasRungs.status, "ready"),
      ),
    )
    .all();
  return new Map(rows.filter((r) => r.hook).map((r) => [r.nodeId, r.hook!]));
};

/** One player's standing on one map: tiers and fog. Null player = everything revealed. */
type Standing = { progress: MapProgress | null; revealed: Set<number>; tier: (id: number) => NodeTier };

const standingOn = (ctx: AgentCtx, mapId: number, nodes: readonly NodeRow[]): Standing => {
  if (!ctx.player) {
    const blank = { seen: false, eli10: false, onepager: false, deepdive: false, mastered: false };
    return { progress: null, revealed: new Set(nodes.map((n) => n.id)), tier: () => blank };
  }
  const progress = mapProgressFor(ctx.db, ctx.player.id, mapId);
  return {
    progress,
    revealed: new Set(progress.revealed),
    tier: (id) => progress.tiers[id] ?? { seen: false, eli10: false, onepager: false, deepdive: false, mastered: false },
  };
};

/** A fogged node as the agent may speak of it: its live question, never its title. */
const rumorOf = (ctx: AgentCtx, n: NodeRow, branchTitle: string | null) => ({
  question: n.blurb,
  branch: branchTitle,
  url: nodeUrl(ctx, n.mapId, n.id),
});

const greetingFor = (ctx: AgentCtx, map: typeof atlasMaps.$inferSelect): string | null => {
  if (!ctx.player) return null;
  // Same seed as the map page, so the web and the agent say the same line today.
  const seed = `${map.id}:${ctx.now.toISOString().slice(0, 10)}`;
  return personaLine(
    ctx.player.persona,
    "map_greeting",
    {
      name: ctx.player.name,
      mapTitle: map.title,
      ...mapGreetingContext(ctx.db, ctx.player.id, map.id, seed),
      topicLines: greetingsFor(map.greetings, ctx.player.persona),
    },
    seed,
  );
};

/** The map the conversation is about: where this player was last, else the household's active map. */
const homeMapId = (ctx: AgentCtx, events: readonly EventRow[] | null): number | null => {
  const ready = new Set(
    ctx.db
      .select({ id: atlasMaps.id })
      .from(atlasMaps)
      .where(eq(atlasMaps.status, "ready"))
      .all()
      .map((m) => m.id),
  );
  if (events) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const mapId = events[i]!.mapId;
      if (mapId != null && ready.has(mapId)) return mapId;
    }
  }
  return activeMapId(ctx.db);
};

// --- atlas_briefing ---------------------------------------------------------------------

/**
 * The "where was I?" moment: one call grounds a whole conversation.
 */
export const atlasBriefing = (ctx: AgentCtx) => {
  const { db, player } = ctx;
  const events = player ? eventsForPlayer(db, player.id) : null;
  const voice: VoiceSheet = voiceSheet(player?.persona ?? "cartographer", player?.name);
  const mapId = homeMapId(ctx, events);
  const map = mapId === null ? null : db.select().from(atlasMaps).where(eq(atlasMaps.id, mapId)).get();

  const base = {
    player: player
      ? {
          name: player.name,
          persona: player.persona,
          class: currentClass(db, player.id)?.title ?? null,
        }
      : null,
    ...(player
      ? {}
      : {
          note: "This account has no Atlas character, so nothing is tracked and the map has no fog. Create a character on the web to play.",
        }),
    voice,
    kidToday: kidToday(ctx),
  };
  if (!map) {
    return { ...base, map: null, message: "No ready maps yet. Start one on the web at /atlas." };
  }

  const nodes = mapNodesOf(db, map.id);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const branchTitle = (n: NodeRow) => (n.parentId === null ? null : (byId.get(n.parentId)?.title ?? null));
  const standing = standingOn(ctx, map.id, nodes);
  const fnodes = frontierNodes(nodes, events);
  const anchorId = anchorNodeId(fnodes);
  const anchor = anchorId === null ? null : (byId.get(anchorId) ?? null);
  const candidates = frontierCandidates(fnodes, anchorId);
  const hooks = hooksFor(
    db,
    candidates.slice(0, DOORS).map((c) => c.nodeId),
  );

  const doors = candidates.slice(0, DOORS).map((c) => {
    const n = byId.get(c.nodeId)!;
    return standing.revealed.has(n.id)
      ? { title: n.title, hook: hooks.get(n.id) ?? n.blurb, reason: c.reason, url: nodeUrl(ctx, n.mapId, n.id) }
      : { rumor: rumorOf(ctx, n, branchTitle(n)), reason: c.reason };
  });

  const rumors = player
    ? candidates
        .map((c) => byId.get(c.nodeId)!)
        .filter((n) => n.parentId !== null && !standing.revealed.has(n.id))
        .slice(0, RUMORS)
        .map((n) => rumorOf(ctx, n, branchTitle(n)))
    : [];

  const pick = deliverablePickView(db, weekStartOf(ctx.now));
  const pending = player ? pendingFor(db, player.id) : null;
  const progress = standing.progress;

  return {
    ...base,
    greeting: greetingFor(ctx, map),
    map: {
      id: map.id,
      title: map.title,
      url: mapUrl(ctx, map.id),
      ...(progress
        ? {
            field: progress.field,
            totalLevel: progress.totalLevel,
            nextClassOfferAtLevel: nextGateFor(progress.totalLevel)?.at ?? null,
          }
        : {}),
    },
    thisWeek: pick
      ? {
          title: pick.node.title,
          branch: pick.node.branchTitle,
          hook: pick.node.hook,
          opened: pick.opened,
          deepDiveReady: pick.ready.deepdive,
          url: nodeUrl(ctx, pick.node.mapId, pick.node.id),
        }
      : null,
    lastPlace: anchor
      ? {
          title: anchor.title,
          branch: branchTitle(anchor),
          tier: tierLabel(standing.tier(anchor.id)),
          url: nodeUrl(ctx, anchor.mapId, anchor.id),
        }
      : null,
    nextDoors: doors,
    rumors,
    foundObject: foundObject(ctx, nodes, candidates.map((c) => c.nodeId), standing),
    waitingOnTheWeb: pending
      ? {
          chests: pending.achievements.length,
          classOffer: pending.offer !== null,
          levelUp: pending.levelUp !== null,
          note: "Tease these; they open on the web map, never here.",
        }
      : null,
  };
};

/**
 * One verified image a day from a node the player hasn't been to — nearby
 * nodes first. The answer (node title, caption) is withheld: the agent asks
 * "what is this?" and the link opens the node that explains it.
 */
const foundObject = (
  ctx: AgentCtx,
  nodes: readonly NodeRow[],
  nearbyIds: readonly number[],
  standing: Standing,
) => {
  const unvisited = (id: number) =>
    ctx.player ? !standing.tier(id).seen : !nodes.find((n) => n.id === id)?.visitedAt;
  const nearby = nearbyIds.filter(unvisited).slice(0, FOUND_POOL);
  const rest = nodes.map((n) => n.id).filter((id) => unvisited(id) && !nearby.includes(id));
  for (const pool of [nearby, rest]) {
    const withImages = pool
      .map((id) => ({ id, images: verifiedImagesFor(ctx.db, id) }))
      .filter((p) => p.images.length > 0);
    if (withImages.length === 0) continue;
    const h = hashSeed(`found:${ctx.player?.id ?? 0}:${dayKey(ctx.now)}`);
    const choice = withImages[h % withImages.length]!;
    const img = choice.images[Math.floor(h / withImages.length) % choice.images.length]!;
    const node = nodes.find((n) => n.id === choice.id)!;
    return {
      prompt: "What is this?",
      image: img.thumbUrl ?? img.url,
      credit: imageCredit(img),
      creditUrl: img.descUrl,
      answerAt: nodeUrl(ctx, node.mapId, node.id),
      note: "Let the player guess before opening the link. Don't read the URLs aloud; file names can give it away.",
    };
  }
  return null;
};

// --- atlas_map ----------------------------------------------------------------------------

export const atlasMap = (ctx: AgentCtx, args: { map?: string | number; branch?: string }) => {
  const { db } = ctx;
  if (args.map === undefined || args.map === "") {
    const maps = db.select().from(atlasMaps).orderBy(asc(atlasMaps.id)).all();
    return {
      maps: maps.map((m) => {
        const nodes = mapNodesOf(db, m.id);
        const progress = ctx.player && m.status === "ready" ? mapProgressFor(db, ctx.player.id, m.id) : null;
        return {
          id: m.id,
          title: m.title,
          blurb: m.blurb,
          status: m.status,
          nodes: nodes.length,
          ...(progress
            ? {
                field: progress.field,
                explored: Object.values(progress.tiers).filter((t) => t.seen).length,
                mastered: Object.values(progress.tiers).filter((t) => t.mastered).length,
              }
            : {}),
          url: mapUrl(ctx, m.id),
        };
      }),
    };
  }

  const resolved = resolveMap(db, args.map);
  if (!resolved.ok) return resolved;
  const map = resolved.row;
  const nodes = mapNodesOf(db, map.id);
  const standing = standingOn(ctx, map.id, nodes);
  const levels = new Map((standing.progress?.branches ?? []).map((b) => [b.nodeId, b.level]));
  let branches = nodes.filter((n) => n.parentId === null);
  if (args.branch) {
    const q = normalizeTitle(args.branch);
    const match = branches.filter((b) => normalizeTitle(b.title).includes(q));
    if (match.length === 0) {
      return {
        ok: false,
        error: "not_found",
        message: `No branch like "${args.branch}" on ${map.title}.`,
        candidates: branches.map((b) => ({ id: b.id, title: b.title, where: map.title })),
      };
    }
    branches = match;
  }

  return {
    map: {
      id: map.id,
      title: map.title,
      blurb: map.blurb,
      status: map.status,
      url: mapUrl(ctx, map.id),
      ...(standing.progress ? { field: standing.progress.field } : {}),
    },
    branches: branches.map((b) => {
      const kids = nodes.filter((n) => n.parentId === b.id);
      const shown = kids.filter((k) => standing.revealed.has(k.id));
      const fogged = kids.filter((k) => !standing.revealed.has(k.id));
      return {
        id: b.id,
        title: b.title,
        question: b.blurb,
        tier: tierLabel(standing.tier(b.id)),
        ...(levels.has(b.id) ? { level: levels.get(b.id) } : {}),
        skipped: b.skipped,
        url: nodeUrl(ctx, map.id, b.id),
        nodes: shown.map((k) => ({
          id: k.id,
          title: k.title,
          kind: k.kind,
          question: k.blurb,
          tier: tierLabel(standing.tier(k.id)),
          ...(k.rare ? { rare: true } : {}),
          ...(k.skipped ? { skipped: true } : {}),
          url: nodeUrl(ctx, map.id, k.id),
        })),
        uncharted: fogged.map((k) => rumorOf(ctx, k, b.title)),
      };
    }),
  };
};

// --- atlas_read ---------------------------------------------------------------------------

export const atlasRead = (ctx: AgentCtx, args: { node: string | number; level?: AtlasRungLevel }) => {
  const { db } = ctx;
  const level = args.level ?? "onepager";
  const resolved = resolveNode(db, args.node);
  if (!resolved.ok) return resolved;
  const node = resolved.row;
  const map = db.select().from(atlasMaps).where(eq(atlasMaps.id, node.mapId)).get();
  const nodes = mapNodesOf(db, node.mapId);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parent = node.parentId === null ? null : (byId.get(node.parentId) ?? null);
  const rungs = rungsFor(db, node.id);
  const levels = Object.fromEntries(
    atlasRungLevels.map((l) => [l, rungs.find((r) => r.level === l)?.status ?? "missing"]),
  );
  // A discovery (PR-M2) is named for whoever charted it, and a child's find
  // (PR-M3) for the child who noticed it.
  const origin = nodeOrigin(db, node);
  const chartedBy = origin?.chartedBy ?? null;
  const head = {
    node: {
      id: node.id,
      title: node.title,
      kind: node.kind,
      question: node.blurb,
      map: map?.title ?? null,
      branch: parent?.title ?? null,
      ...(chartedBy ? { chartedBy } : {}),
      ...(origin?.noticedBy ? { noticedBy: origin.noticedBy } : {}),
    },
    level,
    levels,
    url: nodeUrl(ctx, node.mapId, node.id, level),
  };

  const rung = rungFor(db, node.id, level);
  if (!rung || rung.status !== "ready" || !rung.bodyMd) {
    return {
      ...head,
      status: rung?.status === "drafting" ? "drafting" : (rung?.status ?? "missing"),
      message:
        rung?.status === "drafting"
          ? `The ${LEVEL_NAMES[level]} is being written right now (about a minute). Try again shortly.`
          : `The ${LEVEL_NAMES[level]} isn't written yet. Opening the link on the web writes it.`,
    };
  }

  const events = ctx.player ? eventsForPlayer(db, ctx.player.id) : null;
  const standing = standingOn(ctx, node.mapId, nodes);
  const onepager = rungs.find((r) => r.level === "onepager");
  const hasQuiz = onepager?.status === "ready" && !!parseQuizJson(onepager.quizJson);
  const quiz = events ? quizState(events, node.id) : null;
  const neighbors = frontierCandidates(frontierNodes(nodes, events), node.id)
    .slice(0, DOORS)
    .map((c) => {
      const n = byId.get(c.nodeId)!;
      return standing.revealed.has(n.id)
        ? { title: n.title, reason: c.reason, url: nodeUrl(ctx, n.mapId, n.id) }
        : { rumor: rumorOf(ctx, n, n.parentId === null ? null : (byId.get(n.parentId)?.title ?? null)), reason: c.reason };
    });

  return {
    ...head,
    status: "ready",
    provenance: PROVENANCE,
    hook: rung.hook,
    body: renderRungForAgent(rung.bodyMd, rung.visualsJson, verifiedImagesFor(db, node.id)),
    wordCount: rung.wordCount,
    readings: verifiedReadingsFor(db, node.id).map((r) => ({
      title: r.title,
      author: r.author,
      kind: r.kind,
      why: r.why,
      url: r.url,
      verifiedVia: r.verifiedVia,
    })),
    tier: ctx.player ? tierLabel(standing.tier(node.id)) : null,
    quiz: hasQuiz
      ? {
          available: true,
          passed: !!quiz?.passedAt,
          attempts: quiz?.attempts ?? 0,
          note: "Take it here one question at a time with atlas_quiz, or on the web page; answers never leave the server.",
        }
      : { available: false },
    nextDoors: neighbors,
  };
};

// --- atlas_find ---------------------------------------------------------------------------

const STOP = new Set(["the", "a", "an", "of", "and", "or", "in", "on", "to", "is", "what", "who", "how", "why"]);

export const atlasFind = (ctx: AgentCtx, args: { query: string }) => {
  const { db } = ctx;
  const q = normalizeTitle(args.query);
  const tokens = q.split(" ").filter((t) => t.length >= 2 && !STOP.has(t));
  if (!q) return { query: args.query, onMap: false, matches: [], message: "Ask about something." };

  const nodes = db.select().from(atlasNodes).orderBy(asc(atlasNodes.id)).all();
  const maps = new Map(db.select().from(atlasMaps).all().map((m) => [m.id, m]));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const hooks = hooksFor(
    db,
    nodes.map((n) => n.id),
  );
  const scored = nodes
    .map((n) => {
      const title = normalizeTitle(n.title);
      const blurb = normalizeTitle(n.blurb);
      const hook = normalizeTitle(hooks.get(n.id) ?? "");
      let score = 0;
      if (title === q) score += 100;
      else if (title.includes(q)) score += 40;
      for (const t of tokens) {
        if (title.split(" ").includes(t)) score += 10;
        else if (title.includes(t)) score += 5;
        if (blurb.includes(t)) score += 3;
        if (hook.includes(t)) score += 2;
      }
      return { n, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.n.id - b.n.id)
    .slice(0, 8);

  if (scored.length === 0) {
    return {
      query: args.query,
      onMap: false,
      matches: [],
      message:
        "Not on the atlas yet: uncharted territory. Answer it yourself, then ask the player whether to chart it as a discovery (atlas_chart).",
    };
  }

  const standings = new Map<number, Standing>();
  const standingFor = (mapId: number) => {
    if (!standings.has(mapId)) {
      standings.set(
        mapId,
        standingOn(
          ctx,
          mapId,
          nodes.filter((n) => n.mapId === mapId),
        ),
      );
    }
    return standings.get(mapId)!;
  };
  return {
    query: args.query,
    onMap: true,
    matches: scored.map(({ n }) => {
      const parent = n.parentId === null ? null : byId.get(n.parentId);
      const standing = standingFor(n.mapId);
      return {
        id: n.id,
        title: n.title,
        where: [maps.get(n.mapId)?.title, parent?.title].filter(Boolean).join(" › "),
        question: n.blurb,
        hook: hooks.get(n.id) ?? null,
        tier: ctx.player ? tierLabel(standing.tier(n.id)) : null,
        ...(ctx.player && !standing.revealed.has(n.id) ? { uncharted: true } : {}),
        url: nodeUrl(ctx, n.mapId, n.id),
      };
    }),
  };
};

// --- atlas_journal ------------------------------------------------------------------------

const MAX_DAYS = 90;

export const atlasJournal = (ctx: AgentCtx, args: { days?: number }) => {
  const { db, player } = ctx;
  if (!player) {
    return { days: [], message: "No Atlas character on this account, so there is no journal yet." };
  }
  const days = Math.min(Math.max(Math.round(args.days ?? 7), 1), MAX_DAYS);
  const since = new Date(ctx.now.getTime() - days * 86_400_000);
  const events = eventsForPlayer(db, player.id).filter((e) => e.createdAt >= since);
  const titles = new Map(
    db
      .select({ id: atlasNodes.id, title: atlasNodes.title })
      .from(atlasNodes)
      .all()
      .map((n) => [n.id, n.title]),
  );
  const title = (e: EventRow) => (e.nodeId != null ? (titles.get(e.nodeId) ?? "a page since removed") : "");

  const line = (e: EventRow): string | null => {
    const data = eventData(e);
    switch (e.verb) {
      case "open_node":
        return `opened ${title(e)}`;
      case "read_rung": {
        const level = data.level as AtlasRungLevel | undefined;
        return level && LEVEL_NAMES[level] ? `read the ${LEVEL_NAMES[level]} of ${title(e)}` : null;
      }
      case "pass_quiz":
        return `passed the quiz on ${title(e)} ★`;
      case "fail_quiz":
        return `had a go at the quiz on ${title(e)}`;
      case "save_for_child":
        return `saved ${title(e)} for the kid`;
      case "add_seed":
        return data.via === "agent" && e.nodeId != null
          ? `charted a discovery off ${title(e)}`
          : "added a seed to the atlas";
      case "takeaway":
        return typeof data.text === "string" ? `took away from ${title(e)}: "${data.text}"` : null;
      case "eureka":
        return typeof data.text === "string" ? `eureka on ${title(e)}: "${data.text}"` : null;
      case "skip_branch":
        return `skipped ${title(e)}`;
      case "accept_class":
        return typeof data.title === "string" ? `became a ${data.title}` : "chose a class";
      default:
        // Rewards are listed from the achievements table below (revealed ones
        // only); engine bookkeeping and unknown verbs are not journal lines.
        return null;
    }
  };

  const byDay = new Map<string, string[]>();
  const push = (day: string, text: string) => {
    const list = byDay.get(day) ?? [];
    if (!list.includes(text)) list.push(text);
    byDay.set(day, list);
  };
  for (const e of events) {
    const text = line(e);
    if (text) push(dayKey(e.createdAt), text);
  }
  const earned = db
    .select()
    .from(atlasAchievements)
    .where(
      and(
        eq(atlasAchievements.playerId, player.id),
        isNotNull(atlasAchievements.revealedAt),
        gte(atlasAchievements.grantedAt, since),
      ),
    )
    .orderBy(asc(atlasAchievements.grantedAt))
    .all();
  for (const a of earned) push(dayKey(a.grantedAt), `earned "${a.title}": ${a.flavor}`);

  const count = (verb: string) => new Set(events.filter((e) => e.verb === verb).map((e) => e.nodeId)).size;
  return {
    player: player.name,
    windowDays: days,
    totals: {
      nodesOpened: count("open_node"),
      pagesRead: events.filter((e) => e.verb === "read_rung").length,
      quizzesPassed: count("pass_quiz"),
      achievements: earned.length,
    },
    days: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, lines]) => ({ day, lines })),
  };
};

// --- atlas_kid_corner ---------------------------------------------------------------------

const firstChild = (db: DB) => db.select().from(children).orderBy(asc(children.id)).get() ?? null;

const kidToday = (ctx: AgentCtx) => {
  const child = firstChild(ctx.db);
  if (!child) return null;
  const latest = listBookmarkViews(ctx.db).find((b) => b.kidStatus === "ready" && b.kidToday);
  return latest ? { child: child.name, from: latest.nodeTitle, today: latest.kidToday } : null;
};

/** How far back tonight's fallback looks for a kid version (PR-M3). */
export const TONIGHT_FALLBACK_DAYS = 7;

/**
 * Tonight (PR-M3), chosen without an LLM: the page this player read today
 * that has a ready kid version; else a page read today that isn't saved yet
 * (so the agent offers the save); else the newest ready kid version from the
 * last week. Never a page the player didn't read, never an invented version.
 */
export const tonightFor = (ctx: AgentCtx, bookmarks: readonly BookmarkView[]) => {
  const { db, player, now } = ctx;
  const bookOf = (b: BookmarkView) =>
    b.storyId != null ? { book: { url: `${trimBase(ctx.baseUrl)}/stories/${b.storyId}`, state: "ready" as const } } : b.storyState === "writing" ? { book: { state: "writing" as const } } : {};
  const say = (b: BookmarkView, why: "read_today" | "this_week") => ({
    from: b.nodeTitle,
    why,
    sayAloud: b.kidMd,
    tryToday: b.kidToday,
    url: nodeUrl(ctx, b.mapId, b.nodeId),
    ...bookOf(b),
  });
  const ready = bookmarks.filter((b) => b.kidStatus === "ready" && b.kidMd);

  if (player) {
    const today = dayKey(now);
    // Pages read today, most recent first, each once.
    const readToday: number[] = [];
    for (const e of [...eventsForPlayer(db, player.id)].reverse()) {
      if (e.verb !== "read_rung" || e.nodeId == null || dayKey(e.createdAt) !== today) continue;
      if (!readToday.includes(e.nodeId)) readToday.push(e.nodeId);
    }
    const hit = readToday.map((id) => ready.find((b) => b.nodeId === id)).find((b) => b);
    if (hit) return say(hit, "read_today");
    const unsaved = readToday.find((id) => !bookmarks.some((b) => b.nodeId === id));
    if (unsaved !== undefined) {
      const node = db.select().from(atlasNodes).where(eq(atlasNodes.id, unsaved)).get();
      if (node) {
        return {
          from: node.title,
          why: "read_today" as const,
          suggest: "save_for_child" as const,
          message: "Read today but not saved for the child yet. Offer atlas_save_for_child; never make up a kid version.",
          url: nodeUrl(ctx, node.mapId, node.id),
        };
      }
    }
  }
  const since = now.getTime() - TONIGHT_FALLBACK_DAYS * 24 * 60 * 60 * 1000;
  const recent = ready.find((b) => new Date(b.createdAt).getTime() >= since);
  return recent ? say(recent, "this_week") : null;
};

export const atlasKidCorner = (ctx: AgentCtx) => {
  const { db } = ctx;
  const child = firstChild(db);
  if (!child) {
    return { child: null, bookmarks: [], message: "No child profile yet; add one in Sprout first." };
  }
  const months = ageInMonths(child.dob, ctx.now);
  const views = listBookmarkViews(db);
  const bookmarks = views.map((b) => {
    const due = b.targetAgeYears != null && months >= b.targetAgeYears * 12;
    return {
      node: b.nodeTitle,
      map: b.mapTitle,
      note: b.note,
      kidVersion: b.kidStatus === "ready" ? b.kidMd : null,
      today: b.kidStatus === "ready" ? b.kidToday : null,
      status: b.kidStatus,
      ...(b.targetAgeYears != null ? { timeCapsuleAge: b.targetAgeYears, timeCapsuleDue: due } : {}),
      book: b.storyState,
      ...(b.storyId != null ? { bookUrl: `${trimBase(ctx.baseUrl)}/stories/${b.storyId}` } : {}),
      url: nodeUrl(ctx, b.mapId, b.nodeId),
    };
  });
  return {
    child: { name: child.name, age: formatAge(months), ageMonths: months },
    tonight: tonightFor(ctx, views),
    finds: childFinds(db, child.id).map((f) => ({
      node: f.title,
      question: f.question,
      map: f.mapTitle,
      url: nodeUrl(ctx, f.mapId, f.nodeId),
    })),
    timeCapsulesDue: bookmarks.filter((b) => b.timeCapsuleDue).map((b) => b.node),
    bookmarks,
    allBookmarksUrl: `${trimBase(ctx.baseUrl)}/atlas/bookmarks`,
  };
};
