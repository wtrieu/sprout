/**
 * Atlas for agents, PR-M2: the participation tools. A page read, a quiz
 * passed, a detour charted, a takeaway or a eureka in conversation counts the
 * same as on the web, because every write goes through the web's own code
 * (`recordVisit` / `submitQuiz` in actions.ts, `captureSeed` in seeds.ts, and
 * `logEvent` + `onEventsLogged` for the two new verbs). Spec:
 * docs/atlas.md "PR-M2".
 *
 * Invariants (tested in write.test.ts):
 *  - no character → a polite refusal and zero rows written;
 *  - every event an agent writes carries `via: "agent"`;
 *  - the quiz's answer index, `why` text and the player's own picks never
 *    appear in any output; grading happens here;
 *  - rewards are teased as counts only, and never while a quiz is under way;
 *  - mark read, chart, takeaway, eureka and save-for-the-child are
 *    idempotent (see each tool);
 *  - no LLM call in the request, and no spawned job except a save's kid
 *    version and a story request's book (PR-M3): each is that action's own
 *    product, spawned by the same function the web calls. A charted
 *    question is placed by the nightly engine job.
 */
import { asc, eq } from "drizzle-orm";
import { atlasBookmarks, atlasMaps, atlasNodes, atlasSeeds, children, type AtlasRungLevel } from "../../../db/schema";
import {
  quizFor,
  recordVisit,
  requestStory,
  sameWords,
  saveForChild,
  saveTakeaway,
  submitQuiz,
  type SaveForChildInput,
  type StoryRequestInput,
} from "../actions";
import { eventData, eventsForPlayer, logEvent, type EventRow, type EventVia } from "../events";
import { onEventsLogged } from "../game/hooks";
import { pendingFor } from "../game/pending";
import type { PlayerRow } from "../players";
import { nodeProgressFor } from "../progress";
import { QUIZ_QUESTIONS, rungFor } from "../rungs";
import { captureSeed } from "../seeds";
import { normalizeTitle, resolveNode, type NodeRow } from "./resolve";
import { LEVEL_NAMES, PRESENCE_VERBS, dayKey, nodeUrl, tierLabel, type AgentCtx } from "./tools";

const VIA: EventVia = "agent";

export const NO_CHARACTER = {
  ok: false as const,
  error: "no_character" as const,
  message:
    "This account has no Atlas character, so there's nowhere to record that and nothing was saved. The player can create one on the web at /atlas; until then, keep exploring together.",
};

type Ctx = AgentCtx & { player: PlayerRow };
const hasPlayer = (ctx: AgentCtx): ctx is Ctx => ctx.player !== null;

/**
 * What a write may have earned, as counts only. Null when nothing waits.
 * The titles, loot and offer stay unrevealed: they open on the web map.
 */
export const teaser = (ctx: Ctx) => {
  const p = pendingFor(ctx.db, ctx.player.id);
  const chests = p.achievements.length;
  if (chests === 0 && !p.offer && !p.levelUp) return null;
  return {
    chests,
    classOffer: p.offer !== null,
    levelUp: p.levelUp !== null,
    note: "Something's waiting on the web map. Tease it at a natural pause, never mid-lesson; it opens there, never here.",
  };
};

const nodeHead = (ctx: AgentCtx, node: NodeRow) => ({
  id: node.id,
  title: node.title,
  url: nodeUrl(ctx, node.mapId, node.id),
});

const sameText = sameWords;

// --- atlas_mark_read ---------------------------------------------------------------

/**
 * Log a page the player read in conversation: `open_node` the first time
 * they're on the node, then `read_rung` — through the visit route's own
 * `recordVisit`. Only a ready rung counts. A second call for the same node
 * and level on the same day writes nothing.
 */
export const atlasMarkRead = (ctx: AgentCtx, args: { node: string | number; level?: AtlasRungLevel }) => {
  if (!hasPlayer(ctx)) return NO_CHARACTER;
  const { db, player, now } = ctx;
  const level = args.level ?? "onepager";
  const resolved = resolveNode(db, args.node);
  if (!resolved.ok) return resolved;
  const node = resolved.row;

  const rung = rungFor(db, node.id, level);
  if (rung?.status !== "ready") {
    return {
      ok: false as const,
      error: "not_ready" as const,
      message: `The ${LEVEL_NAMES[level]} of ${node.title} isn't written yet, so there's nothing to mark as read. Nothing was logged.`,
    };
  }

  const events = eventsForPlayer(db, player.id).filter((e) => e.nodeId === node.id);
  const today = dayKey(now);
  const readToday = events.some(
    (e) => e.verb === "read_rung" && eventData(e).level === level && dayKey(e.createdAt) === today,
  );
  if (readToday) {
    return {
      ok: true as const,
      alreadyLogged: true,
      node: nodeHead(ctx, node),
      level,
      tier: tierLabel(nodeProgressFor(db, player.id, node.id).tier),
      message: "Already counted today; nothing new was logged.",
    };
  }

  const logged: string[] = [];
  if (!events.some((e) => e.verb === "open_node")) {
    recordVisit(db, { player, node, via: VIA, now });
    logged.push("open_node");
  }
  if (recordVisit(db, { player, node, rung: level, via: VIA, now }).read) logged.push("read_rung");

  return {
    ok: true as const,
    logged,
    node: nodeHead(ctx, node),
    level,
    tier: tierLabel(nodeProgressFor(db, player.id, node.id).tier),
    waitingOnTheWeb: teaser(ctx),
  };
};

// --- atlas_quiz --------------------------------------------------------------------

/**
 * The node's quiz, one question at a time. Stateless: the agent sends back
 * the player's picks so far. Fewer than three picks → the next question
 * (writes nothing, teases nothing). Three → graded by the web's `submitQuiz`:
 * all three right to pass, retry freely, a pass is permanent.
 */
export const atlasQuiz = (ctx: AgentCtx, args: { node: string | number; answers?: number[] }) => {
  if (!hasPlayer(ctx)) return NO_CHARACTER;
  const { db, player, now } = ctx;
  const resolved = resolveNode(db, args.node);
  if (!resolved.ok) return resolved;
  const node = resolved.row;
  const quiz = quizFor(db, node.id);
  if (!quiz) {
    return {
      ok: false as const,
      error: "no_quiz" as const,
      message: `${node.title} has no quiz yet. Nothing was logged.`,
    };
  }
  const answers = args.answers ?? [];
  if (answers.length > QUIZ_QUESTIONS || answers.some((a) => !Number.isInteger(a) || a < 0 || a > 3)) {
    return {
      ok: false as const,
      error: "invalid_answers" as const,
      message: `Send up to ${QUIZ_QUESTIONS} picks, each the number (0-3) of a choice. Nothing was logged.`,
    };
  }

  if (answers.length < QUIZ_QUESTIONS) {
    const q = quiz[answers.length]!;
    return {
      ok: true as const,
      node: nodeHead(ctx, node),
      step: `${answers.length + 1} of ${QUIZ_QUESTIONS}`,
      question: q.question,
      choices: q.choices.map((text, pick) => ({ pick, text })),
      next: `Ask the player, then call atlas_quiz again with answers set to all their picks so far plus this one (${answers.length + 1} numbers). Don't say which pick is right; the server grades all ${QUIZ_QUESTIONS} at the end.`,
    };
  }

  const outcome = submitQuiz(db, { player, node, answers, via: VIA, now });
  if (!outcome.ok) {
    return { ok: false as const, error: "no_quiz" as const, message: `${node.title} has no quiz yet.` };
  }
  const { grade, progress } = outcome;
  return {
    ok: true as const,
    node: nodeHead(ctx, node),
    passed: grade.passed,
    score: grade.score,
    of: QUIZ_QUESTIONS,
    ...(grade.passed
      ? {}
      : {
          missedQuestions: grade.correct.flatMap((ok, i) => (ok ? [] : [i + 1])),
          note: "Retry any time, no cost. Don't tell them the right answers; point them back to the page.",
        }),
    attempts: progress.quiz.attempts,
    tier: tierLabel(progress.tier),
    personaLine: outcome.personaLine,
    waitingOnTheWeb: teaser(ctx),
  };
};

// --- atlas_chart -------------------------------------------------------------------

/** The node the player was last on (their own log), or null. */
const lastPlace = (ctx: Ctx, events: readonly EventRow[]): NodeRow | null => {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i]!;
    if (e.nodeId == null || !PRESENCE_VERBS.has(e.verb)) continue;
    const node = ctx.db.select().from(atlasNodes).where(eq(atlasNodes.id, e.nodeId)).get();
    if (node) return node;
  }
  return null;
};

/**
 * Chart an off-map question as a discovery (pillar A): a pending seed,
 * anchored to `from` or to where the player was last, named for them. No
 * model call here; the nightly engine job places it. A question that's
 * already a node's title points there instead; the same question already
 * waiting writes nothing.
 */
export const atlasChart = (
  ctx: AgentCtx,
  args: { question: string; from?: string | number; forChild?: boolean },
) => {
  if (!hasPlayer(ctx)) return NO_CHARACTER;
  const { db, player, now } = ctx;
  const question = args.question.trim();
  const child = args.forChild
    ? (db.select().from(children).orderBy(asc(children.id)).limit(1).get() ?? null)
    : null;
  if (args.forChild && !child) {
    return { ok: false as const, error: "no_child", message: "No child profile yet, so there's no one to chart it for. Nothing was saved." };
  }

  const existing = db
    .select()
    .from(atlasNodes)
    .all()
    .find((n) => normalizeTitle(n.title) === normalizeTitle(question));
  if (existing) {
    return {
      ok: true as const,
      onMap: true,
      node: nodeHead(ctx, existing),
      message: "That's already on the atlas; nothing was charted. Read it with atlas_read.",
    };
  }

  let anchor: NodeRow | null;
  if (args.from !== undefined && args.from !== "") {
    const resolved = resolveNode(db, args.from);
    if (!resolved.ok) return resolved;
    anchor = resolved.row;
  } else {
    anchor = lastPlace(ctx, eventsForPlayer(db, player.id));
  }
  const map = anchor ? db.select().from(atlasMaps).where(eq(atlasMaps.id, anchor.mapId)).get() : null;

  const waiting = db
    .select()
    .from(atlasSeeds)
    .where(eq(atlasSeeds.status, "pending"))
    .all()
    .find((s) => sameText(s.text, question));
  if (waiting) {
    return {
      ok: true as const,
      alreadyCharted: true,
      question: waiting.text,
      message: "That question is already waiting to be placed; nothing new was charted.",
    };
  }

  captureSeed(db, {
    text: question,
    player,
    via: VIA,
    anchor: anchor ? { nodeId: anchor.id, mapId: anchor.mapId } : null,
    forChild: child ? { id: child.id } : null,
    now,
  });
  return {
    ok: true as const,
    charted: true,
    question,
    chartedBy: player.name,
    ...(child ? { noticedBy: child.name } : {}),
    near: anchor ? { title: anchor.title, map: map?.title ?? null } : null,
    message: anchor
      ? `Charted as a side passage off ${anchor.title}. It becomes land on the map overnight, named for ${player.name}.`
      : `Charted. It finds its place on the map with the next weekly note, named for ${player.name}.`,
    waitingOnTheWeb: teaser(ctx),
  };
};

// --- atlas_takeaway / atlas_eureka -------------------------------------------------

const TAKEAWAY = "takeaway";
const EUREKA = "eureka";

const logWords = (ctx: Ctx, verb: typeof TAKEAWAY | typeof EUREKA, node: NodeRow, text: string) => {
  logEvent(ctx.db, {
    playerId: ctx.player.id,
    verb,
    mapId: node.mapId,
    nodeId: node.id,
    data: { text, via: VIA },
    at: ctx.now,
  });
  onEventsLogged(ctx.db, ctx.player.id);
};

/**
 * A takeaway in the player's own words, saved on a node for the Annual.
 * The same words on the same node are saved once.
 */
export const atlasTakeaway = (ctx: AgentCtx, args: { node: string | number; text: string }) => {
  if (!hasPlayer(ctx)) return NO_CHARACTER;
  const resolved = resolveNode(ctx.db, args.node);
  if (!resolved.ok) return resolved;
  const node = resolved.row;
  const { saved } = saveTakeaway(ctx.db, { player: ctx.player, node, text: args.text, via: VIA, now: ctx.now });
  const dupe = !saved;
  return {
    ok: true as const,
    saved: !dupe,
    ...(dupe ? { alreadySaved: true } : {}),
    node: nodeHead(ctx, node),
    message: dupe
      ? "Those words are already in the field journal."
      : "Saved in the field journal, in their words, for the Atlas Annual.",
    waitingOnTheWeb: dupe ? null : teaser(ctx),
  };
};

/**
 * "I saw this in real life": a eureka on a node or a whole branch (a
 * branch is a node too). The same words on the same node the same day are
 * logged once.
 */
export const atlasEureka = (ctx: AgentCtx, args: { node: string | number; text: string }) => {
  if (!hasPlayer(ctx)) return NO_CHARACTER;
  const resolved = resolveNode(ctx.db, args.node);
  if (!resolved.ok) return resolved;
  const node = resolved.row;
  const text = args.text.trim();
  const today = dayKey(ctx.now);
  const dupe = eventsForPlayer(ctx.db, ctx.player.id).some(
    (e) =>
      e.verb === EUREKA &&
      e.nodeId === node.id &&
      dayKey(e.createdAt) === today &&
      sameText(eventData(e).text, text),
  );
  if (!dupe) logWords(ctx, EUREKA, node, text);
  return {
    ok: true as const,
    logged: !dupe,
    ...(dupe ? { alreadyLogged: true } : {}),
    on: node.parentId === null ? ("branch" as const) : ("node" as const),
    node: nodeHead(ctx, node),
    message: dupe ? "That eureka is already stamped today." : "Eureka stamped on the map: learning met life.",
    waitingOnTheWeb: dupe ? null : teaser(ctx),
  };
};

// --- PR-M3: the family loop -------------------------------------------------------

const bookmarkOut = (ctx: AgentCtx, b: { id: number; mapId: number; nodeId: number; nodeTitle: string; kidStatus: string; storyState: string; storyId: number | null }) => ({
  node: b.nodeTitle,
  kidVersion: b.kidStatus,
  book: b.storyState,
  ...(b.storyId != null ? { bookUrl: `${ctx.baseUrl.replace(/\/+$/, "")}/stories/${b.storyId}` } : {}),
  url: nodeUrl(ctx, b.mapId, b.nodeId),
});

/**
 * Save a node for the child from conversation: the web's own save, so the
 * kid version (re-told at the child's age, plus one thing to try today) is
 * drafted the same way. One bookmark per node: a repeat returns the first.
 */
export const atlasSaveForChild = (
  ctx: AgentCtx,
  args: { node: string | number; note?: string; targetAgeYears?: number },
  deps: Pick<SaveForChildInput, "spawnKid"> = {},
) => {
  if (!hasPlayer(ctx)) return NO_CHARACTER;
  const resolved = resolveNode(ctx.db, args.node);
  if (!resolved.ok) return resolved;
  const result = saveForChild(ctx.db, {
    player: ctx.player,
    node: resolved.row,
    note: args.note ?? null,
    targetAgeYears: args.targetAgeYears ?? null,
    via: VIA,
    now: ctx.now,
    ...deps,
  });
  if (result.status === "no_child") {
    return { ok: false as const, error: "no_child", message: "No child profile yet; add one in Sprout first. Nothing was saved." };
  }
  const created = result.status === "created";
  return {
    ok: true as const,
    saved: created,
    ...(created ? {} : { alreadySaved: true }),
    bookmark: bookmarkOut(ctx, result.bookmark),
    message: created
      ? "Saved for the child. Their version is being written now (about a minute); atlas_kid_corner has it when it's ready."
      : "Already saved for the child; nothing changed.",
    waitingOnTheWeb: created ? teaser(ctx) : null,
  };
};

/**
 * "Make it a story": commission a nonfiction book from a saved node. Never
 * waits for the book; atlas_kid_corner links it once it exists.
 */
export const atlasMakeStory = (
  ctx: AgentCtx,
  args: { node: string | number },
  deps: Pick<StoryRequestInput, "spawn"> = {},
) => {
  if (!hasPlayer(ctx)) return NO_CHARACTER;
  const resolved = resolveNode(ctx.db, args.node);
  if (!resolved.ok) return resolved;
  const node = resolved.row;
  const bookmark = ctx.db.select().from(atlasBookmarks).where(eq(atlasBookmarks.nodeId, node.id)).get();
  if (!bookmark) {
    return {
      ok: true as const,
      status: "not_saved" as const,
      node: nodeHead(ctx, node),
      message: "A book starts from a page saved for the child. Offer atlas_save_for_child first.",
    };
  }
  const result = requestStory(ctx.db, { bookmarkId: bookmark.id, player: ctx.player, via: VIA, now: ctx.now, ...deps });
  if (result.status === "not_found") return { ok: false as const, error: "not_found", message: "That saved page is gone." };
  if (result.status === "busy") {
    const ready = result.bookmark.storyState === "ready";
    return {
      ok: true as const,
      status: ready ? ("exists" as const) : ("writing" as const),
      bookmark: bookmarkOut(ctx, result.bookmark),
      message: ready ? "It's already a book; here's the link." : "That book is already being written; it takes a few minutes.",
    };
  }
  return {
    ok: true as const,
    status: "writing" as const,
    bookmark: bookmarkOut(ctx, result.bookmark),
    message: "A true picture book about this is being written now (a few minutes). It shows up in Stories and in atlas_kid_corner.",
    waitingOnTheWeb: teaser(ctx),
  };
};
