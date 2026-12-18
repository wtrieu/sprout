/**
 * Preload — every one-pager (with its quiz) and every eli10 drafted as soon as
 * a map exists, so from then on every node opens instantly at both of its
 * cheap levels. A shard drafts its one-pagers first (the default rung lands
 * fastest), then its eli10s (written from the one-pager, on the fast model,
 * never judged). Running preload again over a map whose rungs are already
 * ready is the backfill: ensureRung no-ops on ready rows, so only the missing
 * eli10s get drafted. The deep dive stays on demand.
 *
 * callClaude is spawnSync, so one process is serial; the web process spawns
 * ATLAS_PRELOAD_WORKERS detached shards (runner.spawnPreloadShards) and each
 * shard runs preloadMap over the nodes with `id % shards === shard`. Branch
 * nodes are nodes like any other — they keep their one-pagers.
 *
 * The "map is ready" email is sent exactly once: the shard that finds every
 * node's one-pager and eli10 ready-or-failed (and nothing still drafting) atomically
 * claims `atlas_maps.notified_at` — the UPDATE that returns a row sends, so
 * two shards finishing together cannot send twice. A send that throws or
 * does not go out (dry-run, no key) releases the claim again.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "../../db/client";
import { atlasImages, atlasMaps, atlasNodes, atlasRungs } from "../../db/schema";
import { sendEmail } from "../email";
import { renderMapReadyEmail, type MapReadyStart } from "./email";
import { atlasModels, cliLlm, type AtlasLlm } from "./llm";
import {
  QuizSchema,
  buildQuizPrompt,
  contextBlock,
  ensureRung,
  loadNodeContext,
  rungFor,
  validateQuiz,
  verifiedImagesFor,
  verifyAndStoreImages,
} from "./rungs";
import { RUNG_STALE_MS, isStale } from "./runner";
import type { FetchLike } from "./verify";
import type { VerifyImageOptions } from "./verifyImages";
import {
  ImagesBackfillSchema,
  VisualsBackfillSchema,
  bodyMarkers,
  buildImagesPrompt,
  buildVisualsPrompt,
  insertMarkers,
  validateVisuals,
} from "./visuals";

export type SendEmailFn = (input: {
  subject: string;
  html: string;
}) => Promise<{ sent: boolean; id: string | null }>;

export type PreloadDeps = {
  /** This worker's shard (0-based) and the total shard count. */
  shard?: number;
  shards?: number;
  llm?: AtlasLlm;
  fetchImpl?: FetchLike;
  send?: SendEmailFn;
  log?: (msg: string) => void;
  now?: Date;
};

export type PreloadResult = {
  drafted: number;
  skipped: number;
  failed: number;
  quizzes: number;
  visuals: number;
  notified: boolean;
};

type NodeRow = typeof atlasNodes.$inferSelect;

/** First unvisited child of the first three branches, each with its hook. */
export const suggestedStarts = (
  nodes: NodeRow[],
  hookFor: (nodeId: number) => string | null,
): MapReadyStart[] => {
  const byPosition = (a: NodeRow, b: NodeRow) => a.position - b.position || a.id - b.id;
  const branches = nodes.filter((n) => n.parentId === null).sort(byPosition);
  const starts: MapReadyStart[] = [];
  for (const b of branches) {
    if (starts.length >= 3) break;
    const child = nodes
      .filter((n) => n.parentId === b.id && !n.visitedAt)
      .sort(byPosition)[0];
    if (child) starts.push({ nodeId: child.id, title: child.title, hook: hookFor(child.id) });
  }
  return starts;
};

/**
 * If the whole map is done — no live drafting row, every node's one-pager AND
 * eli10 ready-or-failed (a node whose one-pager failed counts as settled: no
 * eli10 can be written from it) — atomically claim the notification:
 * `update atlas_maps set notified_at = now where id = ? and notified_at is
 * null`. The caller whose UPDATE returns a row sends the email, so any two
 * runs finishing together cannot send twice. If that send throws or reports
 * `sent: false`, the claim is rolled back (notified_at = null, only if it is
 * still our stamp) so the next finishing run can deliver it; the result is
 * true only when an email actually went out.
 *
 * Every run that can be the last to finish a rung of the map calls this at
 * its end: preload shards, the likely-next prefetch, and the single-rung
 * click job — otherwise a map whose final rung landed outside preload would
 * never get its email. A stale `drafting` row is a dead run (the reaper's
 * rule), not work in flight, so it does not hold the email back.
 */
export const maybeNotifyMapReady = async (
  db: DB,
  mapId: number,
  deps: { send?: SendEmailFn; log?: (msg: string) => void; now?: Date } = {},
): Promise<boolean> => {
  const log = deps.log ?? console.log;
  const map = db.select().from(atlasMaps).where(eq(atlasMaps.id, mapId)).get();
  if (!map) return false;
  const nodes = db
    .select()
    .from(atlasNodes)
    .where(eq(atlasNodes.mapId, mapId))
    .orderBy(asc(atlasNodes.id))
    .all();
  const nodeIds = nodes.map((n) => n.id);
  const rungRows = nodeIds.length
    ? db.select().from(atlasRungs).where(inArray(atlasRungs.nodeId, nodeIds)).all()
    : [];
  const anyDrafting = rungRows.some(
    (r) => r.status === "drafting" && !isStale(r.startedAt, RUNG_STALE_MS, deps.now),
  );
  const onepagers = new Map(rungRows.filter((r) => r.level === "onepager").map((r) => [r.nodeId, r]));
  const eli10s = new Map(rungRows.filter((r) => r.level === "eli10").map((r) => [r.nodeId, r]));
  const settled = (status: string | undefined) => status === "ready" || status === "failed";
  const complete =
    nodes.length > 0 &&
    !anyDrafting &&
    nodes.every((n) => {
      const op = onepagers.get(n.id)?.status;
      if (!settled(op)) return false;
      return op === "failed" || settled(eli10s.get(n.id)?.status);
    });
  if (!complete) return false;

  // Claim before sending: the claim is what stops two finishing runs from
  // both mailing. The stamp is also our token for releasing it below.
  const stamp = deps.now ?? new Date();
  const claimed = db
    .update(atlasMaps)
    .set({ notifiedAt: stamp })
    .where(and(eq(atlasMaps.id, mapId), isNull(atlasMaps.notifiedAt)))
    .returning({ notifiedAt: atlasMaps.notifiedAt })
    .get();
  if (!claimed) return false;
  // Give the claim back when nothing went out (a thrown send, or a dry-run /
  // no-key `sent: false`), so a later run can still deliver the email.
  // Conditional on our own stamp: a release never clears someone else's claim.
  const release = (why: string): false => {
    db.update(atlasMaps)
      .set({ notifiedAt: null })
      .where(and(eq(atlasMaps.id, mapId), eq(atlasMaps.notifiedAt, claimed.notifiedAt!)))
      .run();
    log(`map #${mapId} fully preloaded — email not sent (${why}); notification claim released`);
    return false;
  };

  let sent: Awaited<ReturnType<SendEmailFn>>;
  try {
    const readyCount = nodes.filter((n) => onepagers.get(n.id)?.status === "ready").length;
    const email = renderMapReadyEmail({
      map: { id: map.id, title: map.title, blurb: map.blurb },
      branchCount: nodes.filter((n) => n.parentId === null).length,
      nodeCount: nodes.length,
      readyCount,
      failedCount: nodes.length - readyCount,
      starts: suggestedStarts(nodes, (id) => onepagers.get(id)?.hook ?? null),
      baseUrl: process.env.SPROUT_BASE_URL ?? "http://localhost:3100",
    });
    sent = await (deps.send ?? sendEmail)(email);
  } catch (err) {
    // A failed email is a log line, never a failed preload or rung job.
    return release(err instanceof Error ? err.message : String(err));
  }
  if (!sent.sent) return release("dry-run or no key");
  log(`map #${mapId} fully preloaded — notification sent`);
  return true;
};

export const preloadMap = async (
  db: DB,
  mapId: number,
  deps: PreloadDeps = {},
): Promise<PreloadResult> => {
  const log = deps.log ?? console.log;
  const shards = deps.shards ?? 1;
  const shard = deps.shard ?? 0;
  if (!Number.isInteger(shards) || shards < 1 || !Number.isInteger(shard) || shard < 0 || shard >= shards) {
    throw new Error(`bad shard arithmetic: shard ${shard} of ${shards}`);
  }
  const llm = deps.llm ?? cliLlm;
  const map = db.select().from(atlasMaps).where(eq(atlasMaps.id, mapId)).get();
  if (!map) throw new Error(`map #${mapId} not found`);

  const nodes = db
    .select()
    .from(atlasNodes)
    .where(eq(atlasNodes.mapId, mapId))
    .orderBy(asc(atlasNodes.id))
    .all();
  const mine = nodes.filter((n) => n.id % shards === shard);
  log(`preload map #${mapId} shard ${shard}/${shards}: ${mine.length} of ${nodes.length} nodes`);

  let drafted = 0;
  let skipped = 0;
  let failed = 0;

  for (const node of mine) {
    const existing = rungFor(db, node.id, "onepager");
    if (existing?.status === "drafting" && !isStale(existing.startedAt, RUNG_STALE_MS, deps.now)) {
      log(`node #${node.id} "${node.title}": already drafting — skipped`);
      skipped += 1;
      continue;
    }
    const res = await ensureRung(db, node.id, "onepager", {
      llm: deps.llm,
      fetchImpl: deps.fetchImpl,
      log,
    });
    if (!res.ok) failed += 1;
    else if (res.fresh) drafted += 1;
    else skipped += 1;
  }

  // Eli10s, after every one-pager of this shard. Same shape as the loop above:
  // a fresh drafting row is someone else's claim, a ready row is a no-op (the
  // backfill for maps preloaded before eli10s were drafted at creation). An
  // eli10 is written from its one-pager, so a node whose one-pager is not
  // ready here (it just failed, or another run holds the drafting claim) is
  // skipped rather than letting ensureRung redraft the one-pager out from
  // under that claim or burn a second attempt on a failure.
  for (const node of mine) {
    const onepager = rungFor(db, node.id, "onepager");
    if (onepager?.status !== "ready") {
      log(`node #${node.id} "${node.title}": eli10 skipped — one-pager is ${onepager?.status ?? "missing"}`);
      skipped += 1;
      continue;
    }
    const existing = rungFor(db, node.id, "eli10");
    if (existing?.status === "drafting" && !isStale(existing.startedAt, RUNG_STALE_MS, deps.now)) {
      log(`node #${node.id} "${node.title}": eli10 already drafting — skipped`);
      skipped += 1;
      continue;
    }
    const res = await ensureRung(db, node.id, "eli10", {
      llm: deps.llm,
      fetchImpl: deps.fetchImpl,
      log,
    });
    if (!res.ok) failed += 1;
    else if (res.fresh) drafted += 1;
    else skipped += 1;
  }

  // Quiz backfill for maps drafted before PR-A: one quiz-only call per ready
  // one-pager whose quiz_json is still null. A failure here never fails the
  // rung — the row stays null and the next preload run retries it.
  let quizzes = 0;
  const models = atlasModels();
  for (const node of mine) {
    const rung = rungFor(db, node.id, "onepager");
    if (rung?.status !== "ready" || rung.quizJson !== null || !rung.bodyMd) continue;
    const ctx = loadNodeContext(db, node.id);
    if (!ctx) continue;
    try {
      const { quiz } = llm(
        buildQuizPrompt({ context: contextBlock(ctx), onepagerMd: rung.bodyMd }),
        QuizSchema,
        { model: models.onepager, label: "quiz backfill" },
      );
      const problems = validateQuiz(quiz);
      if (problems.length > 0) throw new Error(problems.join("; "));
      db.update(atlasRungs)
        .set({ quizJson: JSON.stringify(quiz) })
        .where(eq(atlasRungs.id, rung.id))
        .run();
      quizzes += 1;
    } catch (err) {
      log(
        `quiz backfill for node #${node.id} failed (${err instanceof Error ? err.message : err}) — left null`,
      );
    }
  }

  // Visuals backfill for rungs written before PR-B: one visuals-only call per
  // ready one-pager whose visuals_json is still null. The model anchors each
  // visual to a "###" heading and code inserts the marker — the prose itself
  // is never rewritten. A failure leaves the row null for the next run;
  // success stores at least "[]" so a page that wants no visuals is never
  // asked again.
  let visualsBackfilled = 0;
  const fetchImpl: FetchLike = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  for (const node of mine) {
    const rung = rungFor(db, node.id, "onepager");
    if (rung?.status !== "ready" || rung.visualsJson !== null || !rung.bodyMd) continue;
    const ctx = loadNodeContext(db, node.id);
    if (!ctx) continue;
    try {
      const out = llm(
        buildVisualsPrompt({ context: contextBlock(ctx), bodyMd: rung.bodyMd, level: "onepager" }),
        VisualsBackfillSchema,
        { model: models.onepager, label: "visuals backfill" },
      );
      const visuals = out.visuals ?? [];
      const images = out.images ?? [];
      let bodyMd = rung.bodyMd;
      if (visuals.length > 0 || images.length > 0) {
        bodyMd = insertMarkers(bodyMd, [
          ...visuals.map((v) => ({
            type: "visual" as const,
            slug: v.slug,
            afterHeading: v.after_heading ?? null,
          })),
          ...images.map((p) => ({
            type: "image" as const,
            slug: p.slug,
            afterHeading: p.after_heading ?? null,
          })),
        ]);
        const problems = validateVisuals("onepager", bodyMd, visuals, images);
        if (problems.length > 0) throw new Error(problems.join("; "));
      }
      if (images.length > 0) {
        await verifyAndStoreImages(db, node.id, "backfill", images, fetchImpl);
      }
      db.update(atlasRungs)
        .set({ bodyMd, visualsJson: JSON.stringify(visuals) })
        .where(eq(atlasRungs.id, rung.id))
        .run();
      visualsBackfilled += 1;
    } catch (err) {
      log(
        `visuals backfill for node #${node.id} failed (${err instanceof Error ? err.message : err}) — left null`,
      );
    }
  }

  // This shard is done. If the whole map is done, claim the notification.
  const notified = await maybeNotifyMapReady(db, mapId, {
    send: deps.send,
    log,
    now: deps.now,
  });

  log(
    `preload shard ${shard}/${shards} done: ${drafted} drafted, ${skipped} skipped, ${failed} failed, ${quizzes} quizzes backfilled, ${visualsBackfilled} visuals backfilled${notified ? ", email sent" : ""}`,
  );
  return { drafted, skipped, failed, quizzes, visuals: visualsBackfilled, notified };
};

export type ImageCoverage = { ready: number; withImage: number };

/** Of this map's ready one-pagers, how many nodes have a verified image. */
export const imageCoverage = (db: DB, mapId: number): ImageCoverage => {
  const ready = db
    .select({ nodeId: atlasRungs.nodeId })
    .from(atlasRungs)
    .innerJoin(atlasNodes, eq(atlasNodes.id, atlasRungs.nodeId))
    .where(and(eq(atlasNodes.mapId, mapId), eq(atlasRungs.level, "onepager"), eq(atlasRungs.status, "ready")))
    .all()
    .map((r) => r.nodeId);
  const withImage = ready.length
    ? new Set(
        db
          .select({ nodeId: atlasImages.nodeId })
          .from(atlasImages)
          .where(and(inArray(atlasImages.nodeId, ready), eq(atlasImages.status, "verified")))
          .all()
          .map((r) => r.nodeId),
      ).size
    : 0;
  return { ready: ready.length, withImage };
};

export type ImageBackfillDeps = Pick<PreloadDeps, "shard" | "shards" | "llm" | "fetchImpl" | "log"> & {
  /** Re-ask nodes whose earlier backfill proposal was rejected. */
  force?: boolean;
  verifyImageOptions?: VerifyImageOptions;
};

export type ImageBackfillResult = {
  asked: number;
  verified: number;
  rejected: number;
  skipped: number;
  failed: number;
};

/**
 * M4a: one images-only call per ready one-pager whose node has no verified
 * image, verified against Commons like every other image. A verified image
 * gets its [[image:slug]] marker inserted under the heading the model chose;
 * a rejected one leaves the body alone. visuals_json is never read or
 * written: "[]" there means "no visuals wanted", not "no image".
 *
 * A node with a rejected `backfill` proposal is skipped unless `force`, so a
 * subject Commons can't match isn't asked about forever.
 */
export const backfillImages = async (
  db: DB,
  mapId: number,
  deps: ImageBackfillDeps = {},
): Promise<ImageBackfillResult> => {
  const log = deps.log ?? console.log;
  const shards = deps.shards ?? 1;
  const shard = deps.shard ?? 0;
  if (!Number.isInteger(shards) || shards < 1 || !Number.isInteger(shard) || shard < 0 || shard >= shards) {
    throw new Error(`bad shard arithmetic: shard ${shard} of ${shards}`);
  }
  const llm = deps.llm ?? cliLlm;
  const fetchImpl: FetchLike = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  const model = atlasModels().onepager;
  const nodes = db
    .select()
    .from(atlasNodes)
    .where(eq(atlasNodes.mapId, mapId))
    .orderBy(asc(atlasNodes.id))
    .all()
    .filter((n) => n.id % shards === shard);

  const result: ImageBackfillResult = { asked: 0, verified: 0, rejected: 0, skipped: 0, failed: 0 };
  for (const node of nodes) {
    const rung = rungFor(db, node.id, "onepager");
    if (rung?.status !== "ready" || !rung.bodyMd) continue;
    if (verifiedImagesFor(db, node.id).length > 0) continue;
    const triedBefore = db
      .select({ id: atlasImages.id })
      .from(atlasImages)
      .where(
        and(
          eq(atlasImages.nodeId, node.id),
          eq(atlasImages.status, "rejected"),
          eq(atlasImages.proposedBy, "backfill"),
        ),
      )
      .get();
    if (triedBefore && !deps.force) {
      result.skipped += 1;
      continue;
    }
    const ctx = loadNodeContext(db, node.id);
    if (!ctx) continue;
    result.asked += 1;
    try {
      const { images } = llm(
        buildImagesPrompt({ context: contextBlock(ctx), bodyMd: rung.bodyMd }),
        ImagesBackfillSchema,
        { model, label: "images backfill" },
      );
      const counts = await verifyAndStoreImages(db, node.id, "backfill", images, fetchImpl, deps.verifyImageOptions);
      result.verified += counts.verified;
      result.rejected += counts.rejected;
      const verifiedSlugs = new Set(verifiedImagesFor(db, node.id).map((i) => i.slug));
      const placed = new Set(bodyMarkers(rung.bodyMd).filter((m) => m.type === "image").map((m) => m.slug));
      const placements = images
        .filter((p) => verifiedSlugs.has(p.slug) && !placed.has(p.slug))
        .map((p) => ({ type: "image" as const, slug: p.slug, afterHeading: p.after_heading ?? null }));
      if (placements.length > 0) {
        db.update(atlasRungs)
          .set({ bodyMd: insertMarkers(rung.bodyMd, placements) })
          .where(eq(atlasRungs.id, rung.id))
          .run();
      }
      log(`node #${node.id} "${node.title}": ${counts.verified} verified, ${counts.rejected} rejected`);
    } catch (err) {
      result.failed += 1;
      log(`images backfill for node #${node.id} failed (${err instanceof Error ? err.message : err})`);
    }
  }
  return result;
};
