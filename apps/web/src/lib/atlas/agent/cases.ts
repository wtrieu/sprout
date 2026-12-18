/**
 * Cases for agents (M4b): `atlas_case` (read) and `atlas_file_case` (write).
 * Both go through the web's own code (`caseView`, `fileCase`), so a case
 * filed in conversation counts the same as one filed on the web.
 *
 * Invariants (tested in cases.test.ts beside this file):
 *  - the filing's answer, its `why` and the reveal never appear in any output
 *    before this player's correct filing, and never on a miss;
 *  - an unread clue is a rumor: its question, never its title;
 *  - no LLM call, no spawned job.
 */
import { asc, eq } from "drizzle-orm";
import { atlasCases, atlasMaps } from "../../../db/schema";
import { fileCase } from "../actions";
import { caseById, caseView, publicFiling, readyCasesFor, type CaseView } from "../cases";
import { normalizeTitle } from "./resolve";
import { nodeUrl, type AgentCtx } from "./tools";
import { NO_CHARACTER, teaser } from "./write";

const trimBase = (base: string) => base.replace(/\/+$/, "");
export const caseUrl = (ctx: AgentCtx, mapId: number, caseId: number) =>
  `${trimBase(ctx.baseUrl)}/atlas/${mapId}/cases/${caseId}`;

const NOT_FOUND = {
  ok: false as const,
  error: "not_found" as const,
  message: "No open case by that name or number. Call atlas_case with no case to list them.",
};

/** A ready case by id or title (case and spacing ignored). */
const resolveCase = (ctx: AgentCtx, ref: string | number) => {
  if (typeof ref === "number" || /^\d+$/.test(String(ref).trim())) {
    const row = caseById(ctx.db, Number(ref));
    return row?.status === "ready" ? row : null;
  }
  const want = normalizeTitle(String(ref));
  return (
    ctx.db
      .select()
      .from(atlasCases)
      .where(eq(atlasCases.status, "ready"))
      .all()
      .find((c) => normalizeTitle(c.title ?? "") === want) ?? null
  );
};

const clueLines = (ctx: AgentCtx, view: CaseView) =>
  view.clues.map((c) =>
    c.found
      ? { found: true, title: c.title, url: nodeUrl(ctx, view.mapId, c.nodeId) }
      : { found: false, rumor: c.question, url: nodeUrl(ctx, view.mapId, c.nodeId) },
  );

const caseHead = (ctx: AgentCtx, view: CaseView) => ({
  id: view.id,
  title: view.title,
  question: view.question,
  filed: view.filed,
  cluesFound: `${view.cluesFound} of ${view.clues.length}`,
  url: caseUrl(ctx, view.mapId, view.id),
});

/**
 * With no case: every ready case with filed state and clues found. With a
 * case: the artifact, the question and the clues (unread ones as rumors),
 * plus the reveal only once this player has filed it correctly.
 */
export const atlasCase = (ctx: AgentCtx, args: { case?: string | number }) => {
  const playerId = ctx.player?.id ?? null;
  if (args.case === undefined) {
    const maps = ctx.db.select({ id: atlasMaps.id, title: atlasMaps.title }).from(atlasMaps).orderBy(asc(atlasMaps.id)).all();
    const cases = maps.flatMap((m) =>
      readyCasesFor(ctx.db, m.id).flatMap((row) => {
        const view = caseView(ctx.db, row, playerId);
        return view ? [{ map: m.title, ...caseHead(ctx, view) }] : [];
      }),
    );
    return {
      ok: true as const,
      cases,
      note: cases.length
        ? "Pick one to open: present the artifact first, then let the player investigate."
        : "No cases are open yet. One arrives with the weekly note.",
    };
  }
  const row = resolveCase(ctx, args.case);
  const view = row ? caseView(ctx.db, row, playerId) : null;
  if (!view) return NOT_FOUND;
  return {
    ok: true as const,
    ...caseHead(ctx, view),
    artifact: {
      thumbUrl: view.artifact.thumbUrl,
      caption: view.artifact.caption,
      attribution: [view.artifact.author, view.artifact.license].filter(Boolean).join(" · ") || null,
      source: view.artifact.descUrl,
    },
    clues: clueLines(ctx, view),
    ...(view.solution
      ? { solution: view.solution, note: "Solved. You may talk through the reveal with them." }
      : {
          note: "Present the artifact first. Let them read the clues (atlas_read, then atlas_mark_read) and file with atlas_file_case. Never solve it for them or hint at the answer.",
        }),
  };
};

/**
 * Stateless like the quiz: without `choice` it returns the filing question
 * and four choices; with `choice` it grades and logs `file_case`. A miss
 * says only "not quite".
 */
export const atlasFileCase = (ctx: AgentCtx, args: { case: string | number; choice?: number }) => {
  if (!ctx.player) return NO_CHARACTER;
  const player = ctx.player;
  const row = resolveCase(ctx, args.case);
  const filing = row ? publicFiling(row) : null;
  if (!row || !filing) return NOT_FOUND;
  const url = caseUrl(ctx, row.mapId, row.id);

  if (args.choice === undefined) {
    return {
      ok: true as const,
      case: { id: row.id, title: row.title, url },
      question: filing.question,
      choices: filing.choices.map((text, pick) => ({ pick, text })),
      next: "Ask the player, then call atlas_file_case again with their pick. Don't say which is right.",
    };
  }
  const outcome = fileCase(ctx.db, { caseId: row.id, player, choice: args.choice, via: "agent", now: ctx.now });
  if (!outcome.ok) return NOT_FOUND;
  if (!outcome.correct) {
    return {
      ok: true as const,
      case: { id: row.id, title: row.title, url },
      correct: false,
      attempts: outcome.attempts,
      message: "Not quite. Filing again costs nothing. Don't say which choice is right or which clue they missed.",
    };
  }
  return {
    ok: true as const,
    case: { id: row.id, title: row.title, url },
    correct: true,
    attempts: outcome.attempts,
    solution: outcome.case.solution,
    waitingOnTheWeb: teaser({ ...ctx, player }),
  };
};
