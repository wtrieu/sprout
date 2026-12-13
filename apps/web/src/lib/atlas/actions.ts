/**
 * The player actions that write progress, shared by the web routes and the
 * MCP agent tools (PR-M2): one code path, so a page read or a quiz passed in
 * conversation counts exactly as one on the web.
 *
 * Each action stamps the household's shared node/rung columns the way the
 * routes always have, appends the player's events, and then calls
 * `onEventsLogged` (earn what the log now earns; reveal nothing). Side
 * effects that belong to one surface stay with that surface: the visit route
 * spawns the likely-next prefetch and stamps the weekly note; the agent
 * spawns nothing.
 */
import { eq } from "drizzle-orm";
import type { DB } from "../../db/client";
import { atlasNodes, atlasRungs, type AtlasRungLevel } from "../../db/schema";
import { logEvent, type EventVia } from "./events";
import { onEventsLogged } from "./game/hooks";
import { personaLine } from "./persona";
import type { PlayerRow } from "./players";
import { nodeProgressFor, type NodeProgress } from "./progress";
import { gradeQuiz, parseQuizJson, type GradeResult } from "./quiz";
import { rungFor } from "./rungs";

type NodeRow = typeof atlasNodes.$inferSelect;

/** `{ ...data, via }` when the action came from somewhere other than the web. */
const tagged = (data: Record<string, unknown> | null, via?: EventVia): Record<string, unknown> | null =>
  via ? { ...(data ?? {}), via } : data;

export type VisitInput = {
  /** Null = a request with no character: the shared memory is stamped, no event is logged. */
  player: PlayerRow | null;
  node: NodeRow;
  /** Reading a rung (the beacon) rather than opening the node. */
  rung?: AtlasRungLevel;
  /** Arrived from the weekly note (web only). */
  from?: "note";
  via?: EventVia;
  now?: Date;
};

export type VisitResult = {
  /** An open_node event was logged. */
  opened: boolean;
  /** A read_rung event was logged (the rung was ready). */
  read: boolean;
};

/**
 * Opening a node marks it visited (first time) and most-recently-opened
 * (every time); reading a ready rung bumps its read count. The per-player
 * record is the open_node / read_rung event, written when there's a player.
 */
export const recordVisit = (db: DB, input: VisitInput): VisitResult => {
  const { player, rung: level, via } = input;
  const now = input.now ?? new Date();
  const node = db.select().from(atlasNodes).where(eq(atlasNodes.id, input.node.id)).get() ?? input.node;
  const result: VisitResult = { opened: false, read: false };

  db.update(atlasNodes)
    .set({ visitedAt: node.visitedAt ?? now, lastOpenedAt: now, visitCount: node.visitCount + 1 })
    .where(eq(atlasNodes.id, node.id))
    .run();
  if (player && !level) {
    logEvent(db, {
      playerId: player.id,
      verb: "open_node",
      mapId: node.mapId,
      nodeId: node.id,
      // The weekly note derives "opened" from this event.
      data: tagged(input.from === "note" ? { from: "note" } : null, via),
      at: now,
    });
    result.opened = true;
  }

  if (level) {
    const rung = rungFor(db, node.id, level);
    if (rung?.status === "ready") {
      db.update(atlasRungs)
        .set({ readAt: rung.readAt ?? now, readCount: rung.readCount + 1 })
        .where(eq(atlasRungs.id, rung.id))
        .run();
      if (player) {
        logEvent(db, {
          playerId: player.id,
          verb: "read_rung",
          mapId: node.mapId,
          nodeId: node.id,
          data: tagged({ level }, via),
          at: now,
        });
        result.read = true;
      }
    }
  }

  // After every event this action wrote: earn what the log now earns.
  if (player) onEventsLogged(db, player.id);
  return result;
};

export type QuizInput = {
  player: PlayerRow;
  node: NodeRow;
  answers: readonly number[];
  via?: EventVia;
  now?: Date;
};

export type QuizOutcome =
  | { ok: false; error: "no_quiz" }
  | { ok: true; grade: GradeResult; progress: NodeProgress; personaLine: string };

/** The node's quiz as stored, or null when the one-pager isn't ready or has none. */
export const quizFor = (db: DB, nodeId: number) => {
  const onepager = rungFor(db, nodeId, "onepager");
  return onepager?.status === "ready" ? parseQuizJson(onepager.quizJson) : null;
};

/**
 * Answer a node's quiz — the gate to "mastered". Grading happens here (the
 * stored quiz carries the answers and never leaves the server); every
 * attempt lands in the event log. All three right to pass; retry freely, no
 * cost, no cooldown; a pass is permanent, because the tier derives from the
 * existence of a pass_quiz event.
 */
export const submitQuiz = (db: DB, input: QuizInput): QuizOutcome => {
  const { player, node, answers, via } = input;
  const quiz = quizFor(db, node.id);
  if (!quiz) return { ok: false, error: "no_quiz" };

  const grade = gradeQuiz(quiz, answers);
  logEvent(db, {
    playerId: player.id,
    verb: grade.passed ? "pass_quiz" : "fail_quiz",
    mapId: node.mapId,
    nodeId: node.id,
    data: tagged({ score: grade.score, answers: [...answers] }, via),
    at: input.now,
  });
  onEventsLogged(db, player.id);
  const progress = nodeProgressFor(db, player.id, node.id);
  return {
    ok: true,
    grade,
    progress,
    personaLine: personaLine(
      player.persona,
      grade.passed ? "quiz_pass" : "quiz_fail",
      { name: player.name, nodeTitle: node.title },
      `${node.id}:${progress.quiz.attempts}`,
    ),
  };
};
