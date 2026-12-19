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
 * spawns nothing. PR-M3's exceptions are a save's kid version and a story
 * request's book: each is the action's own product, not a side effect, so
 * both surfaces spawn it through the same function.
 */
import { asc, eq } from "drizzle-orm";
import type { DB } from "../../db/client";
import { atlasBookmarks, atlasNodes, atlasRungs, children, type AtlasRungLevel } from "../../db/schema";
import { normalizeTitle } from "./agent/resolve";
import { eventData, eventsForPlayer, logEvent, type EventVia } from "./events";
import { onEventsLogged } from "./game/hooks";
import { personaLine } from "./persona";
import type { PlayerRow } from "./players";
import { nodeProgressFor, type NodeProgress } from "./progress";
import {
  claimStory,
  listBookmarkViews,
  spawnKidJob,
  storyTopicForBookmark,
  type BookmarkRow,
  type BookmarkView,
} from "./kid";
import { FILE_CASE_VERB, caseById, caseView, parseFiling, type CaseView } from "./cases";
import { gradeQuiz, parseQuizJson, type GradeResult } from "./quiz";
import { rungFor } from "./rungs";
import { spawnExpressStory } from "./runner";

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

// --- takeaways and the node's notes (PR-M2 verbs, PR-M3 web surface) ---------------

export const TAKEAWAY_VERB = "takeaway";
export const EUREKA_VERB = "eureka";

/** The same words, ignoring case, spacing and punctuation. */
export const sameWords = (a: unknown, b: string): boolean =>
  typeof a === "string" && normalizeTitle(a) === normalizeTitle(b);

export type TakeawayInput = {
  player: PlayerRow;
  node: NodeRow;
  text: string;
  via?: EventVia;
  now?: Date;
};

/**
 * A takeaway in the player's own words, on a node: raw material for the
 * Annual. The same words on the same node are saved once. No XP.
 */
export const saveTakeaway = (db: DB, input: TakeawayInput): { saved: boolean } => {
  const text = input.text.trim();
  const dupe = eventsForPlayer(db, input.player.id).some(
    (e) => e.verb === TAKEAWAY_VERB && e.nodeId === input.node.id && sameWords(eventData(e).text, text),
  );
  if (dupe) return { saved: false };
  logEvent(db, {
    playerId: input.player.id,
    verb: TAKEAWAY_VERB,
    mapId: input.node.mapId,
    nodeId: input.node.id,
    data: tagged({ text }, input.via),
    at: input.now,
  });
  onEventsLogged(db, input.player.id);
  return { saved: true };
};

export type NodeNote = {
  id: number;
  kind: "takeaway" | "eureka";
  text: string;
  at: Date;
  /** Said in a conversation with an agent rather than typed on the web. */
  fromConversation: boolean;
};

/**
 * One player's takeaways and eurekas on a node, newest first. Private to
 * that player: nothing reads another player's notes.
 */
export const nodeNotes = (db: DB, playerId: number, nodeId: number): NodeNote[] =>
  eventsForPlayer(db, playerId)
    .filter((e) => e.nodeId === nodeId && (e.verb === TAKEAWAY_VERB || e.verb === EUREKA_VERB))
    .flatMap((e) => {
      const d = eventData(e);
      return typeof d.text === "string"
        ? [
            {
              id: e.id,
              kind: e.verb as NodeNote["kind"],
              text: d.text,
              at: e.createdAt,
              fromConversation: d.via === "agent",
            },
          ]
        : [];
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime() || b.id - a.id);

// --- save for the child (PR3, shared by PR-M3) --------------------------------------

export type SaveForChildInput = {
  /** Null = no character: the bookmark is household data and is still saved, with no event. */
  player: PlayerRow | null;
  node: NodeRow;
  note?: string | null;
  targetAgeYears?: number | null;
  via?: EventVia;
  now?: Date;
  /** Injected in tests; defaults to the detached kid job. */
  spawnKid?: (bookmarkId: number, stamp: Date) => void;
};

export type SaveForChildResult =
  | { status: "created"; bookmark: BookmarkView }
  | { status: "exists"; bookmark: BookmarkView }
  | { status: "no_child" };

const viewOf = (db: DB, id: number): BookmarkView => listBookmarkViews(db, { id })[0];

/**
 * Save a node for the child: the bookmark lands `drafting` and the kid
 * version is written by a detached job, which both surfaces spawn (the
 * version is the save's own product). One bookmark per node: a second save
 * returns the first.
 */
export const saveForChild = (db: DB, input: SaveForChildInput): SaveForChildResult => {
  const { node } = input;
  const existing = db.select().from(atlasBookmarks).where(eq(atlasBookmarks.nodeId, node.id)).get();
  if (existing) return { status: "exists", bookmark: viewOf(db, existing.id) };
  const child = db.select().from(children).orderBy(asc(children.id)).limit(1).get();
  if (!child) return { status: "no_child" };

  let bookmark: BookmarkRow;
  try {
    bookmark = db
      .insert(atlasBookmarks)
      .values({
        nodeId: node.id,
        childId: child.id,
        note: input.note?.trim() || null,
        targetAgeYears: input.targetAgeYears ?? null,
        // Lands `drafting` (the column default); the stamp is the reaper's clock.
        kidStartedAt: input.now ?? new Date(),
      })
      .returning()
      .get();
  } catch {
    // The unique index won a race with the check above.
    const row = db.select().from(atlasBookmarks).where(eq(atlasBookmarks.nodeId, node.id)).get();
    if (!row) throw new Error(`bookmark insert for node #${node.id} failed`);
    return { status: "exists", bookmark: viewOf(db, row.id) };
  }

  if (input.player) {
    logEvent(db, {
      playerId: input.player.id,
      verb: "save_for_child",
      mapId: node.mapId,
      nodeId: node.id,
      data: tagged({ bookmarkId: bookmark.id }, input.via),
      at: input.now,
    });
    onEventsLogged(db, input.player.id);
  }
  // The stamp as stored (RETURNING), so the job can check it still owns the row.
  (input.spawnKid ?? spawnKidJob)(bookmark.id, bookmark.kidStartedAt!);
  return { status: "created", bookmark: viewOf(db, bookmark.id) };
};

// --- "Make it a story" (PR-M3) -----------------------------------------------------

export type StoryRequestInput = {
  bookmarkId: number;
  player: PlayerRow | null;
  via?: EventVia;
  now?: Date;
  /** Injected in tests; defaults to the detached express job. */
  spawn?: (args: string[]) => void;
};

export type StoryRequestResult =
  | { status: "started"; bookmark: BookmarkView }
  /** A request is already writing (fresh claim) or the book exists. */
  | { status: "busy"; bookmark: BookmarkView }
  | { status: "not_found" };

/** The express job's arguments for a bookmark's book. */
export const storyJobArgs = (topic: string, bookmarkId: number): string[] => [
  "--topic",
  topic,
  "--nonfiction",
  "--bookmark",
  String(bookmarkId),
];

/**
 * Commission a nonfiction book from a saved node. Only the request that wins
 * the claim spawns the express job; the job writes the bookmark's story_id
 * once the book exists. A failed run leaves story_id null and the claim goes
 * stale (STORY_CLAIM_MS), which re-opens the button.
 */
export const requestStory = (db: DB, input: StoryRequestInput): StoryRequestResult => {
  const row = db.select().from(atlasBookmarks).where(eq(atlasBookmarks.id, input.bookmarkId)).get();
  if (!row) return { status: "not_found" };
  const claimed = claimStory(db, row.id, input.now);
  if (!claimed) return { status: "busy", bookmark: viewOf(db, row.id) };

  const node = db.select().from(atlasNodes).where(eq(atlasNodes.id, claimed.nodeId)).get();
  if (!node) return { status: "not_found" };
  (input.spawn ?? spawnExpressStory)(storyJobArgs(storyTopicForBookmark(node, claimed), claimed.id));
  if (input.player) {
    logEvent(db, {
      playerId: input.player.id,
      verb: "request_story",
      mapId: node.mapId,
      nodeId: node.id,
      data: tagged({ bookmarkId: claimed.id }, input.via),
      at: input.now,
    });
    onEventsLogged(db, input.player.id);
  }
  return { status: "started", bookmark: viewOf(db, claimed.id) };
};

// --- cases (PR-M4b) ----------------------------------------------------------------

export type FileCaseInput = {
  caseId: number;
  player: PlayerRow;
  /** The index (0–3) of the chosen filing answer. */
  choice: number;
  via?: EventVia;
  now?: Date;
};

export type FileCaseResult =
  | { ok: false; error: "not_found" }
  | { ok: true; correct: false; attempts: number }
  | { ok: true; correct: true; attempts: number; case: CaseView };

/**
 * File a case. Every attempt is a `file_case` event; a wrong filing costs
 * nothing and says only that it missed (no right answer, no hint at which
 * clue was missed). A correct one returns the case with its solution. No XP.
 */
export const fileCase = (db: DB, input: FileCaseInput): FileCaseResult => {
  const row = caseById(db, input.caseId);
  const filing = row?.status === "ready" ? parseFiling(row.filingJson) : null;
  if (!row || !filing) return { ok: false, error: "not_found" };
  const correct = input.choice === filing.answer;
  logEvent(db, {
    playerId: input.player.id,
    verb: FILE_CASE_VERB,
    mapId: row.mapId,
    data: tagged({ caseId: row.id, correct }, input.via),
    at: input.now,
  });
  onEventsLogged(db, input.player.id);
  const view = caseView(db, row, input.player.id);
  if (!view) return { ok: false, error: "not_found" };
  return correct ? { ok: true, correct: true, attempts: view.attempts, case: view } : { ok: true, correct: false, attempts: view.attempts };
};
