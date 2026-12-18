/**
 * Capture: the "Add to Atlas" box. A seed is something the owner brought — a
 * title, a link, a half-formed idea — and the next draft (the weekly note, or
 * a fresh map's draft) places it: one model call per seed, shown the map's
 * outline, answering attach / new_map / dismiss.
 *
 * Select, don't generate: an attach must name one of the offered branch ids;
 * anything else is an invalid placement and the seed stays pending for the
 * next run. A link seed also proposes a `web` reading, which goes through the
 * same machine verification as every other reading.
 */
import { and, asc, eq, isNotNull, max } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../../db/client";
import {
  atlasEvents,
  atlasMaps,
  children,
  atlasNodes,
  atlasSeeds,
  type AtlasNodeKind,
  type AtlasSeedKind,
} from "../../db/schema";
import { ageInMonths, formatAge } from "../age";
import { eventData, logEvent, type EventVia } from "./events";
import { onEventsLogged } from "./game/hooks";
import type { PlayerRow } from "./players";
import { atlasModels, cliLlm, type AtlasLlm } from "./llm";
import { LIVING_DRAFT_RULE, LivingVerdictSchema, livingColumn } from "./living";
import { storeReadings } from "./rungs";
import { normalizeTitle, verifyReadings, type FetchLike } from "./verify";

export type SeedRow = typeof atlasSeeds.$inferSelect;

// --- kind detection ------------------------------------------------------------

const HTTP_URL_RE = /https?:\/\/[^\s<>"']+/i;
const BARE_DOMAIN_RE = /^(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:[/?#]\S*)?$/i;

/** The absolute URL a seed carries, or null. A bare domain path gets https://. */
export const extractSeedUrl = (text: string): string | null => {
  const t = text.trim();
  const found = HTTP_URL_RE.exec(t);
  if (found) {
    const candidate = found[0].replace(/[.,;:!?)\]]+$/, "");
    try {
      const u = new URL(candidate);
      if (u.protocol === "http:" || u.protocol === "https:") return candidate;
    } catch {
      // not a URL after all — fall through to the other readings
    }
  }
  if (!/\s/.test(t) && BARE_DOMAIN_RE.test(t)) {
    try {
      return new URL(`https://${t}`).toString();
    } catch {
      return null;
    }
  }
  return null;
};

// Words a title may leave lowercase ("Thinking, Fast and Slow by Daniel Kahneman").
const TITLE_SMALL_WORDS = new Set([
  "a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "of", "on", "or", "the", "to", "vs", "with",
]);
const QUOTE_PAIRS = /^(["'“‘«])(.+)(["'”’»])$/s;

export const detectSeedKind = (text: string): AtlasSeedKind => {
  const t = text.trim();
  if (extractSeedUrl(t)) return "url";
  const quoted = QUOTE_PAIRS.exec(t);
  const words = (quoted ? quoted[2] : t).trim().split(/\s+/).filter(Boolean);
  if (quoted && words.length <= 12) return "title";
  if (words.length === 0 || words.length > 10 || /[?!.]$/.test(t)) return "idea";
  const titleish = words.every((w, i) => {
    const bare = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!bare) return true;
    if (i > 0 && TITLE_SMALL_WORDS.has(bare.toLowerCase())) return true;
    return /^[\p{Lu}\p{N}]/u.test(bare);
  });
  return titleish ? "title" : "idea";
};

// --- capture -------------------------------------------------------------------

export type CaptureInput = {
  text: string;
  /** Null = household data with no character: the seed is stored, no event. */
  player: PlayerRow | null;
  via?: EventVia;
  /**
   * Where the player was when they wondered (PR-M2 discoveries). The seed's
   * map_id is set to the anchor's map while it's pending, so placement puts
   * it there, next to the anchor when the branch fits.
   */
  anchor?: { nodeId: number; mapId: number } | null;
  /**
   * PR-M3: something the child noticed, charted by the parent. The seed is
   * named for the parent and marked for the child (`forChildId`), and the
   * placer is told the child's age.
   */
  forChild?: { id: number } | null;
  now?: Date;
};

/**
 * Store a seed as pending and log `add_seed` for the player. No model call:
 * placement is the job's (`placePendingSeeds`). An agent capture names the
 * discoverer (`chartedBy`), which is how a placed node is "charted by" them.
 */
export const captureSeed = (db: DB, input: CaptureInput): SeedRow => {
  const text = input.text.trim();
  const kind = detectSeedKind(text);
  const seed = db
    .insert(atlasSeeds)
    .values({
      text,
      kind,
      url: kind === "url" ? extractSeedUrl(text) : null,
      mapId: input.anchor?.mapId ?? null,
      ...(input.now ? { createdAt: input.now } : {}),
    })
    .returning()
    .get();
  if (input.player) {
    logEvent(db, {
      playerId: input.player.id,
      verb: "add_seed",
      mapId: input.anchor?.mapId ?? null,
      nodeId: input.anchor?.nodeId ?? null,
      data: {
        seedId: seed.id,
        kind,
        ...(input.via ? { via: input.via } : {}),
        ...(input.via || input.forChild
          ? { chartedBy: input.player.name, fromNodeId: input.anchor?.nodeId ?? null }
          : {}),
        ...(input.forChild ? { forChildId: input.forChild.id } : {}),
      },
      at: input.now,
    });
    onEventsLogged(db, input.player.id);
  }
  return seed;
};

export type SeedOrigin = {
  chartedBy: string | null;
  fromNodeId: number | null;
  /** PR-M3: the child who noticed it, when it was charted for them. */
  forChildId: number | null;
  /** When it was charted (the add_seed event's time). */
  at: Date;
};

/** Who charted each seed, from its add_seed event, by seed id. */
export const seedOrigins = (db: DB): Map<number, SeedOrigin> => {
  const out = new Map<number, SeedOrigin>();
  const rows = db.select().from(atlasEvents).where(eq(atlasEvents.verb, "add_seed")).all();
  for (const e of rows) {
    const d = eventData(e);
    if (typeof d.seedId !== "number" || out.has(d.seedId)) continue;
    out.set(d.seedId, {
      chartedBy: typeof d.chartedBy === "string" ? d.chartedBy : null,
      fromNodeId: typeof d.fromNodeId === "number" ? d.fromNodeId : null,
      forChildId: typeof d.forChildId === "number" ? d.forChildId : null,
      at: e.createdAt,
    });
  }
  return out;
};

export type NodeOrigin = {
  chartedBy: string;
  chartedAt: Date;
  /** The child's name when the child noticed it (from `children`, never hardcoded). */
  noticedBy: string | null;
};

const childName = (db: DB, id: number | null): string | null =>
  id == null ? null : (db.select({ name: children.name }).from(children).where(eq(children.id, id)).get()?.name ?? null);

/**
 * "Charted by <name>" for a node placed from a discovery, or null for a
 * drafted node (and for a plain web capture, which names no one).
 */
export const nodeOrigin = (
  db: DB,
  node: { seedId: number | null },
  origins: Map<number, SeedOrigin> = seedOrigins(db),
): NodeOrigin | null => {
  const o = node.seedId == null ? undefined : origins.get(node.seedId);
  if (!o?.chartedBy) return null;
  return { chartedBy: o.chartedBy, chartedAt: o.at, noticedBy: childName(db, o.forChildId) };
};

export type ChildFind = {
  nodeId: number;
  mapId: number;
  title: string;
  question: string;
  mapTitle: string;
  chartedBy: string | null;
  chartedAt: Date;
};

/**
 * "<child>'s finds" (PR-M3): every node placed from a seed charted for this
 * child, across maps, oldest first. Over a year it becomes the list of
 * questions the child asked, without forcing a branch into any one map.
 */
export const childFinds = (db: DB, childId: number): ChildFind[] => {
  const origins = seedOrigins(db);
  const rows = db
    .select({ seed: atlasSeeds, node: atlasNodes, map: atlasMaps })
    .from(atlasSeeds)
    .innerJoin(atlasNodes, eq(atlasNodes.id, atlasSeeds.nodeId))
    .innerJoin(atlasMaps, eq(atlasMaps.id, atlasNodes.mapId))
    .where(eq(atlasSeeds.status, "attached"))
    .all();
  return rows
    .flatMap(({ seed, node, map }) => {
      const o = origins.get(seed.id);
      if (o?.forChildId !== childId) return [];
      return [
        {
          nodeId: node.id,
          mapId: node.mapId,
          title: node.title,
          question: node.blurb,
          mapTitle: map.title,
          chartedBy: o.chartedBy,
          chartedAt: o.at,
        },
      ];
    })
    .sort((a, b) => a.chartedAt.getTime() - b.chartedAt.getTime() || a.nodeId - b.nodeId);
};

/** Maps that have anchored seeds waiting (the nightly engine job places these). */
export const mapsWithAnchoredSeeds = (db: DB): number[] => [
  ...new Set(
    db
      .select({ mapId: atlasSeeds.mapId })
      .from(atlasSeeds)
      .where(and(eq(atlasSeeds.status, "pending"), isNotNull(atlasSeeds.mapId)))
      .all()
      .map((r) => r.mapId!),
  ),
];

// --- placement -----------------------------------------------------------------

const PlacementSchema = z.object({
  action: z.enum(["attach", "new_map", "dismiss"]),
  parentId: z.number().int().nullish(),
  title: z.string().trim().min(1).max(120).nullish(),
  blurb: z.string().trim().min(1).max(300).nullish(),
  kind: z.enum(["school", "thinker", "concept", "text"]).nullish(),
  living: LivingVerdictSchema.nullish(),
  reason: z.string().trim().min(1).max(500),
});
type Placement = z.infer<typeof PlacementSchema>;

type NodeRow = typeof atlasNodes.$inferSelect;

const outlineFor = (nodes: readonly NodeRow[]): string => {
  const branches = nodes.filter((n) => n.parentId === null).sort((a, b) => a.position - b.position || a.id - b.id);
  return branches
    .map((b) => {
      const kids = nodes
        .filter((n) => n.parentId === b.id)
        .sort((x, y) => x.position - y.position || x.id - y.id)
        .map((c) => `    - ${c.title}`)
        .join("\n");
      return `[${b.id}] ${b.title} — ${b.blurb}${kids ? `\n${kids}` : ""}`;
    })
    .join("\n");
};

export const buildPlacementPrompt = (input: {
  mapTitle: string;
  mapBlurb: string | null;
  outline: string;
  seed: Pick<SeedRow, "text" | "kind" | "url">;
  /** Where the owner was reading when they wondered this (a discovery's anchor). */
  anchor?: { title: string; branchId: number; branchTitle: string } | null;
  /** PR-M3: the child noticed this, at this age. */
  forChild?: { name: string; ageText: string } | null;
}): string => `You are placing one item the map's owner added to their personal curiosity atlas.

THE MAP: ${input.mapTitle}${input.mapBlurb ? ` — ${input.mapBlurb}` : ""}
Its branches, as [id] title — question, with the nodes already under each:
${input.outline}

THE ITEM (${input.seed.kind}): ${input.seed.text}
${input.forChild ? `This is something ${input.forChild.name} (${input.forChild.ageText}) noticed, charted by a parent. Treat it as a question asked at that age: prefer a node a parent can show or point at (an object, an animal, a place, something that happens) over an abstraction, and title it in plain words.\n` : ""}${input.anchor ? `They wondered this while reading "${input.anchor.title}" in branch [${input.anchor.branchId}] ${input.anchor.branchTitle}. Prefer that branch when it fits; it is a side passage off where they were.\n` : ""}${input.seed.kind === "url" ? "It is a link; you cannot open it, so judge from the address and any words the owner wrote.\n" : ""}
Choose exactly one action:
- "attach": it belongs under one branch above. Set parentId to that branch's id (a number from the list, never a new one), and write title (the node's name, 2-6 words, plain text), blurb (one line: the live question it answers), kind (one of school, thinker, concept, text) and living. ${LIVING_DRAFT_RULE}
- "new_map": it is a different field from this map. Set title to a name for a map that would hold it.
- "dismiss": it is not a learnable topic, or it is already on the map. Say which.
Always give a one-sentence reason.

Return JSON only, no prose: { "action": "attach", "parentId": 12, "title": "...", "blurb": "...", "kind": "concept", "living": "unsure", "reason": "..." }`;

export type SeedDeps = {
  llm?: AtlasLlm;
  fetchImpl?: FetchLike;
  log?: (msg: string) => void;
};

export type PlaceResult = {
  /** Seeds attached this run, with the node each created; `forChild` marks a child's find (PR-M3). */
  attached: Array<{ seedId: number; nodeId: number; forChild: boolean }>;
  newMap: number;
  dismissed: number;
  /** Left pending: an invalid placement or a failed call. */
  pending: number;
};

/** The seed text minus its link ("Radiolab on Stoicism https://…"), or null when nothing is left. */
const proposalTitle = (seed: SeedRow): string | null => {
  const rest = seed.text.replace(HTTP_URL_RE, "").replace(/\s+/g, " ").trim();
  return rest.length >= 2 && !BARE_DOMAIN_RE.test(rest) ? rest : null;
};

/** The anchor node and its branch, when the anchor is on this map. */
const anchorFor = (nodes: readonly NodeRow[], nodeId: number | null) => {
  const node = nodeId == null ? undefined : nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const branch = node.parentId === null ? node : nodes.find((n) => n.id === node.parentId);
  return branch ? { title: node.title, branchId: branch.id, branchTitle: branch.title } : null;
};

/** The child a seed was charted for, with their age today, for the placer. */
const forChildOf = (db: DB, childId: number | null) => {
  if (childId == null) return null;
  const child = db.select().from(children).where(eq(children.id, childId)).get();
  return child ? { name: child.name, ageText: formatAge(ageInMonths(child.dob)) } : null;
};

export const placePendingSeeds = async (
  db: DB,
  mapId: number,
  deps: SeedDeps = {},
): Promise<PlaceResult> => {
  const llm = deps.llm ?? cliLlm;
  const fetchImpl = deps.fetchImpl ?? (fetch as FetchLike);
  const log = deps.log ?? console.log;
  const result: PlaceResult = { attached: [], newMap: 0, dismissed: 0, pending: 0 };

  // An anchored seed (a discovery charted from a node, PR-M2) belongs to its
  // anchor's map; any other map's run leaves it for that map.
  const pending = db
    .select()
    .from(atlasSeeds)
    .where(eq(atlasSeeds.status, "pending"))
    .orderBy(asc(atlasSeeds.id))
    .all()
    .filter((s) => s.mapId == null || s.mapId === mapId);
  if (pending.length === 0) return result;
  const origins = seedOrigins(db);

  const map = db.select().from(atlasMaps).where(eq(atlasMaps.id, mapId)).get();
  if (!map) {
    log(`seeds: map #${mapId} not found — ${pending.length} seed(s) stay pending`);
    result.pending = pending.length;
    return result;
  }
  const model = atlasModels().writer;

  for (const seed of pending) {
    // Re-read each time: an earlier seed's node is part of the outline now.
    const nodes = db.select().from(atlasNodes).where(eq(atlasNodes.mapId, mapId)).all();
    const branchIds = new Set(nodes.filter((n) => n.parentId === null).map((n) => n.id));
    let placement: Placement;
    try {
      placement = llm(
        buildPlacementPrompt({
          mapTitle: map.title,
          mapBlurb: map.blurb,
          outline: outlineFor(nodes),
          seed,
          anchor: anchorFor(nodes, origins.get(seed.id)?.fromNodeId ?? null),
          forChild: forChildOf(db, origins.get(seed.id)?.forChildId ?? null),
        }),
        PlacementSchema,
        { model, label: `place seed #${seed.id}` },
      );
    } catch (err) {
      log(`seed #${seed.id}: placement call failed (${err instanceof Error ? err.message : err}) — stays pending`);
      result.pending += 1;
      continue;
    }

    // Every resolution is conditional on the seed still being pending: the
    // model call above is slow (spawnSync), and a concurrent note/draft-map
    // run may have resolved this seed in the meantime. A write that lands on
    // 0 rows lost the race — skip, never double-resolve.
    const resolvedAt = new Date();
    const stillPending = and(eq(atlasSeeds.id, seed.id), eq(atlasSeeds.status, "pending"));
    if (placement.action === "dismiss") {
      const r = db
        .update(atlasSeeds)
        .set({ status: "dismissed", resolution: placement.reason, resolvedAt })
        .where(stillPending)
        .run();
      if (r.changes === 0) {
        log(`seed #${seed.id}: already resolved by another run — skipped`);
        continue;
      }
      result.dismissed += 1;
      log(`seed #${seed.id}: dismissed — ${placement.reason}`);
      continue;
    }

    if (placement.action === "new_map") {
      const r = db
        .update(atlasSeeds)
        .set({ status: "new_map", resolution: placement.title ?? placement.reason, resolvedAt })
        .where(stillPending)
        .run();
      if (r.changes === 0) {
        log(`seed #${seed.id}: already resolved by another run — skipped`);
        continue;
      }
      result.newMap += 1;
      log(`seed #${seed.id}: suggests a new map "${placement.title ?? placement.reason}"`);
      continue;
    }

    // attach — select, don't generate: the parent must be a branch we offered
    const { parentId, title, blurb } = placement;
    if (parentId == null || !branchIds.has(parentId) || !title || !blurb) {
      log(
        `seed #${seed.id}: invalid placement (parentId ${String(parentId)} is not an offered branch, or title/blurb missing) — stays pending`,
      );
      result.pending += 1;
      continue;
    }
    const dupe = nodes.find((n) => normalizeTitle(n.title) === normalizeTitle(title));
    if (dupe) {
      const reason = `Already on the map as "${dupe.title}".`;
      const r = db
        .update(atlasSeeds)
        .set({ status: "dismissed", resolution: reason, resolvedAt })
        .where(stillPending)
        .run();
      if (r.changes === 0) {
        log(`seed #${seed.id}: already resolved by another run — skipped`);
        continue;
      }
      result.dismissed += 1;
      log(`seed #${seed.id}: dismissed — ${reason}`);
      continue;
    }

    // A link seed's reading is verified before anything is written, so the
    // node, its readings and the seed's resolution land in one transaction.
    const url = seed.kind === "url" ? (seed.url ?? extractSeedUrl(seed.text)) : null;
    const outcome = url
      ? await verifyReadings(
          [{ kind: "web", url, title: proposalTitle(seed) ?? title, why: "The link you added." }],
          fetchImpl,
          { gapMs: 0 },
        )
      : { verified: [], rejected: [] };

    const nodeId = db.transaction((tx) => {
      const t = tx as unknown as DB;
      // Claim the seed first: if it is no longer pending another run attached
      // (or dismissed) it while our model call ran, and inserting the node
      // would duplicate it. 0 changes = lost the race, insert nothing.
      const claim = t
        .update(atlasSeeds)
        .set({
          status: "attached",
          mapId,
          resolution: placement.reason,
          resolvedAt,
          url: seed.url ?? url,
        })
        .where(stillPending)
        .run();
      if (claim.changes === 0) return null;
      const top = t
        .select({ p: max(atlasNodes.position) })
        .from(atlasNodes)
        .where(and(eq(atlasNodes.mapId, mapId), eq(atlasNodes.parentId, parentId)))
        .get();
      const node = t
        .insert(atlasNodes)
        .values({
          mapId,
          parentId,
          position: (top?.p ?? -1) + 1,
          title,
          blurb,
          kind: (placement.kind ?? "concept") satisfies AtlasNodeKind,
          discipline: null,
          living: livingColumn(placement.kind ?? "concept", placement.living),
          seedId: seed.id,
        })
        .returning()
        .get();
      storeReadings(t, node.id, "seed", outcome.verified, outcome.rejected, 0);
      t.update(atlasSeeds).set({ nodeId: node.id }).where(eq(atlasSeeds.id, seed.id)).run();
      return node.id;
    });
    if (nodeId == null) {
      log(`seed #${seed.id}: already resolved by another run — skipped`);
      continue;
    }
    result.attached.push({ seedId: seed.id, nodeId, forChild: origins.get(seed.id)?.forChildId != null });
    log(
      `seed #${seed.id}: attached as node #${nodeId} "${title}"${url ? ` (${outcome.verified.length} verified, ${outcome.rejected.length} rejected link reading)` : ""}`,
    );
  }
  return result;
};
