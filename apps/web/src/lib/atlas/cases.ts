/**
 * Cases (M4b): one real artifact (a verified image), one question about it,
 * 2–4 clue pages already on the map, and a filing. The evidence is real and
 * the clues are stored one-pagers; the model only selects clues and writes
 * the question, filing and reveal from text it was handed, and a judge
 * checks that every claim is supported before a case goes `ready`.
 *
 * Drafting is three steps: a pick call chooses clue ids from the candidates
 * ({ id, title, blurb }, checked in code), the writer gets the chosen
 * one-pagers verbatim, and the judge reads the same pages. One revision,
 * then `failed`.
 *
 * Secrecy: `filing_json` carries the answer and `reveal_md` the solution.
 * Neither leaves the server except through `caseView` after a correct
 * filing, and `fileCase` (actions.ts) says only "not quite" on a miss.
 *
 * Spec: docs/atlas.md "PR-M4", M4b.
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../../db/client";
import { atlasCases, atlasEvents, atlasImages, atlasMaps, atlasNodes, atlasPlayers, atlasRungs } from "../../db/schema";
import { eventData } from "./events";
import { atlasModels, cliLlm, type AtlasLlm } from "./llm";
import { RungJudgeSchema, wordCount, type ImageRow } from "./rungs";
import { stripVisualMarkers } from "./visuals";

export const FILE_CASE_VERB = "file_case";
export const MAX_CLUE_CANDIDATES = 12;
export const MIN_CLUES = 2;
export const MAX_CLUES = 4;
/** A clue read at least this long ago is retrieval practice. */
export const RETRIEVAL_DAYS = 30;
export const REVEAL_MAX_WORDS = 200;
/** The weekly job drafts only while a map has fewer unfiled ready cases than this. */
export const OPEN_CASES_CAP = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

export type CaseRow = typeof atlasCases.$inferSelect;
type NodeRow = typeof atlasNodes.$inferSelect;

// --- schemas ---------------------------------------------------------------------

export const CaseFilingSchema = z.object({
  question: z.string().trim().min(8).max(300),
  choices: z.array(z.string().trim().min(1).max(160)).length(4),
  answer: z.number().int().min(0).max(3),
  why: z.string().trim().min(1).max(300),
});
export type CaseFiling = z.infer<typeof CaseFilingSchema>;

export const CluePickSchema = z.object({
  clue_node_ids: z.array(z.number().int()).min(MIN_CLUES).max(MAX_CLUES),
});

export const CaseDraftSchema = z.object({
  title: z.string().trim().min(3).max(80),
  question: z.string().trim().min(8).max(200),
  filing: CaseFilingSchema,
  reveal_md: z.string().trim().min(40),
});
export type CaseDraft = z.infer<typeof CaseDraftSchema>;

/** Parse filing_json; malformed or absent is "no filing", never a crash. */
export const parseFiling = (json: string | null | undefined): CaseFiling | null => {
  if (!json) return null;
  try {
    const parsed = CaseFilingSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export const parseClueIds = (json: string | null | undefined): number[] => {
  if (!json) return [];
  try {
    const parsed = z.array(z.number().int()).safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
};

// --- players and reading ------------------------------------------------------------

/** The player with the newest event; the first player when nobody has one yet. */
export const activePlayerId = (db: DB): number | null => {
  const latest = db
    .select({ playerId: atlasEvents.playerId })
    .from(atlasEvents)
    .orderBy(desc(atlasEvents.id))
    .limit(1)
    .get();
  if (latest) return latest.playerId;
  return db.select({ id: atlasPlayers.id }).from(atlasPlayers).orderBy(asc(atlasPlayers.id)).limit(1).get()?.id ?? null;
};

/** Node id → the player's latest `read_rung` on it. A clue is "found" when it has one. */
export const readHistory = (db: DB, playerId: number | null): Map<number, Date> => {
  const out = new Map<number, Date>();
  if (playerId === null) return out;
  const rows = db
    .select({ nodeId: atlasEvents.nodeId, createdAt: atlasEvents.createdAt })
    .from(atlasEvents)
    .where(and(eq(atlasEvents.playerId, playerId), eq(atlasEvents.verb, "read_rung")))
    .all();
  for (const r of rows) {
    if (r.nodeId === null) continue;
    const prev = out.get(r.nodeId);
    if (!prev || r.createdAt > prev) out.set(r.nodeId, r.createdAt);
  }
  return out;
};

/** Case ids this player has filed correctly. */
export const solvedCaseIds = (db: DB, playerId: number): Set<number> => {
  const rows = db
    .select()
    .from(atlasEvents)
    .where(and(eq(atlasEvents.playerId, playerId), eq(atlasEvents.verb, FILE_CASE_VERB)))
    .all();
  const out = new Set<number>();
  for (const e of rows) {
    const d = eventData(e);
    if (d.correct === true && typeof d.caseId === "number") out.add(d.caseId);
  }
  return out;
};

/** Filing attempts on one case by one player. */
export const filingAttempts = (db: DB, playerId: number, caseId: number): number =>
  db
    .select()
    .from(atlasEvents)
    .where(and(eq(atlasEvents.playerId, playerId), eq(atlasEvents.verb, FILE_CASE_VERB)))
    .all()
    .filter((e) => eventData(e).caseId === caseId).length;

// --- candidates ----------------------------------------------------------------------

/** Nodes on the map whose one-pager is ready, with the body. */
const readyOnepagers = (db: DB, mapId: number): Map<number, string> =>
  new Map(
    db
      .select({ nodeId: atlasRungs.nodeId, bodyMd: atlasRungs.bodyMd })
      .from(atlasRungs)
      .innerJoin(atlasNodes, eq(atlasNodes.id, atlasRungs.nodeId))
      .where(and(eq(atlasNodes.mapId, mapId), eq(atlasRungs.level, "onepager"), eq(atlasRungs.status, "ready")))
      .all()
      .filter((r): r is { nodeId: number; bodyMd: string } => !!r.bodyMd)
      .map((r) => [r.nodeId, r.bodyMd]),
  );

const branchRootOf = (node: NodeRow, byId: Map<number, NodeRow>): number => {
  let cur = node;
  for (let hops = 0; cur.parentId !== null && hops < 50; hops += 1) {
    const up = byId.get(cur.parentId);
    if (!up) break;
    cur = up;
  }
  return cur.id;
};

/**
 * The clue candidates for an artifact's node: its siblings, then its
 * children, then the rest of its branch, each with a ready one-pager; at most
 * MAX_CLUE_CANDIDATES, the node itself never.
 */
export const candidateClues = (nodes: readonly NodeRow[], ready: ReadonlySet<number>, node: NodeRow): NodeRow[] => {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const root = branchRootOf(node, byId);
  const byPosition = (a: NodeRow, b: NodeRow) => a.position - b.position || a.id - b.id;
  const ok = (n: NodeRow) => n.id !== node.id && ready.has(n.id);
  const siblings = nodes.filter((n) => ok(n) && n.parentId === node.parentId && node.parentId !== null);
  const children = nodes.filter((n) => ok(n) && n.parentId === node.id);
  const branch = nodes.filter((n) => ok(n) && branchRootOf(n, byId) === root);
  const seen = new Set<number>();
  const out: NodeRow[] = [];
  for (const n of [...siblings.sort(byPosition), ...children.sort(byPosition), ...branch.sort(byPosition)]) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
    if (out.length >= MAX_CLUE_CANDIDATES) break;
  }
  return out;
};

export type Artifact = { image: ImageRow; node: NodeRow; candidates: NodeRow[] };

/**
 * A verified image on a node with a ready one-pager, unused by any case
 * (a failed case keeps its image, so a bad artifact isn't retried forever),
 * whose candidates include at least two pages and one the player hasn't
 * read. Images on nodes the player has read come first: the case calls back.
 */
export const pickArtifact = (
  db: DB,
  mapId: number,
  reads: ReadonlyMap<number, Date>,
  nodeId?: number,
): Artifact | null => {
  const nodes = db.select().from(atlasNodes).where(eq(atlasNodes.mapId, mapId)).all();
  const ready = new Set(readyOnepagers(db, mapId).keys());
  const used = new Set(
    db
      .select({ imageId: atlasCases.imageId })
      .from(atlasCases)
      .where(eq(atlasCases.mapId, mapId))
      .all()
      .map((r) => r.imageId),
  );
  const eligibleNodes = nodes.filter((n) => ready.has(n.id) && (nodeId === undefined || n.id === nodeId));
  if (eligibleNodes.length === 0) return null;
  const images = db
    .select()
    .from(atlasImages)
    .where(
      and(
        inArray(
          atlasImages.nodeId,
          eligibleNodes.map((n) => n.id),
        ),
        eq(atlasImages.status, "verified"),
      ),
    )
    .orderBy(asc(atlasImages.id))
    .all()
    .filter((i) => !used.has(i.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const options = images.flatMap((image) => {
    const node = byId.get(image.nodeId)!;
    const candidates = candidateClues(nodes, ready, node);
    if (candidates.length < MIN_CLUES || !candidates.some((c) => !reads.has(c.id))) return [];
    return [{ image, node, candidates }];
  });
  options.sort((a, b) => Number(reads.has(b.node.id)) - Number(reads.has(a.node.id)));
  return options[0] ?? null;
};

// --- checks ------------------------------------------------------------------------

/** What's wrong with a clue pick; empty when it may be used. */
export const checkCluePick = (
  ids: readonly number[],
  candidates: readonly NodeRow[],
  reads: ReadonlyMap<number, Date>,
  now: Date,
): string[] => {
  const problems: string[] = [];
  const allowed = new Set(candidates.map((c) => c.id));
  if (new Set(ids).size !== ids.length) problems.push("each clue id may appear once");
  if (ids.length < MIN_CLUES || ids.length > MAX_CLUES) problems.push(`pick ${MIN_CLUES}–${MAX_CLUES} clues`);
  const strangers = ids.filter((id) => !allowed.has(id));
  if (strangers.length) problems.push(`only ids from the list may be picked (not ${strangers.join(", ")})`);
  if (!ids.some((id) => allowed.has(id) && !reads.has(id))) {
    problems.push("at least one clue must be a page the player has NOT read (marked unread)");
  }
  const old = (id: number) => {
    const at = reads.get(id);
    return !!at && now.getTime() - at.getTime() >= RETRIEVAL_DAYS * DAY_MS;
  };
  if (candidates.some((c) => old(c.id)) && !ids.some(old)) {
    problems.push(`at least one clue must be a page read ${RETRIEVAL_DAYS}+ days ago (marked "read long ago")`);
  }
  return problems;
};

/** Mechanical checks on a written case; empty when it may go to the judge. */
export const checkCaseDraft = (draft: CaseDraft): string[] => {
  const problems: string[] = [];
  const words = wordCount(draft.reveal_md);
  if (words > REVEAL_MAX_WORDS) problems.push(`reveal_md is ${words} words; keep it to ${REVEAL_MAX_WORDS}`);
  const allText = [draft.reveal_md, draft.question, draft.title, draft.filing.question, ...draft.filing.choices].join("\n");
  if (/\]\(|https?:\/\/|www\./i.test(allText)) problems.push("no links or URLs anywhere");
  if (/^#{1,6}\s/m.test(draft.reveal_md)) problems.push("reveal_md has no headings: plain paragraphs, bold and lists only");
  if (new Set(draft.filing.choices.map((c) => c.trim().toLowerCase())).size !== 4) {
    problems.push("the 4 filing choices must all be distinct");
  }
  return problems;
};

// --- prompts -------------------------------------------------------------------------

const artifactBlock = (image: ImageRow) =>
  `THE ARTIFACT (a real, verified image from Wikimedia Commons):
- File: ${image.fileTitle ?? "(unknown)"}
- Caption: ${image.caption ?? "(none)"}
- Author: ${image.author ?? "unknown"} · License: ${image.license ?? "unknown"}`;

export const buildCluePickPrompt = (input: {
  mapTitle: string;
  image: ImageRow;
  node: NodeRow;
  candidates: readonly NodeRow[];
  reads: ReadonlyMap<number, Date>;
  now: Date;
}): string => {
  const mark = (id: number) => {
    const at = input.reads.get(id);
    if (!at) return "unread";
    return input.now.getTime() - at.getTime() >= RETRIEVAL_DAYS * DAY_MS ? "read long ago" : "read recently";
  };
  return `You are setting a small detective case in a personal atlas of ideas (${input.mapTitle}). The player studies one real artifact and solves a question about it by reading 2–4 pages already on their map.

${artifactBlock(input.image)}
- It sits on the page: ${input.node.title}: ${input.node.blurb}

CANDIDATE CLUE PAGES (id · title · question · whether the player has read it):
${input.candidates.map((c) => `- ${c.id} · ${c.title} · ${c.blurb} · ${mark(c.id)}`).join("\n")}

Pick ${MIN_CLUES}–${MAX_CLUES} pages that together could explain something surprising about the artifact. Rules:
- Only ids from the list above. Never invent one.
- At least one must be marked "unread", so the case leads somewhere new.
- If any is marked "read long ago", include at least one of those.

Return JSON only: { "clue_node_ids": [numbers] }`;
};

const pagesBlock = (pages: ReadonlyArray<{ title: string; bodyMd: string }>) =>
  pages.map((p, i) => `--- CLUE PAGE ${i + 1}: ${p.title} ---\n${stripVisualMarkers(p.bodyMd).trim()}`).join("\n\n");

export const buildCaseWriterPrompt = (input: {
  mapTitle: string;
  image: ImageRow;
  pages: ReadonlyArray<{ title: string; bodyMd: string }>;
}): string => `You are writing a small detective case for a personal atlas of ideas (${input.mapTitle}), kept by one curious adult. They study one real artifact and solve a question about it by reading the clue pages below. Play, not study: a hook worth chasing, not homework.

${artifactBlock(input.image)}

THE CLUE PAGES (the ONLY source of facts you may use):
${pagesBlock(input.pages)}

Write:
- "title": a short case name, 2–6 words.
- "question": the hook about the artifact, one sentence ("Why did this drawing get its author put on trial?"). Don't name the clue pages: the player finds them.
- "filing": the multiple-choice question that closes the case: { "question", "choices": exactly 4 distinct strings, "answer": the index 0–3 of the right one, "why": one sentence }. The right choice must need at least TWO clue pages together; no single page may give it away. The wrong choices must be plausible.
- "reveal_md": what really happened, ≤ ${REVEAL_MAX_WORDS} words, plain paragraphs (bold and "- " lists allowed, no headings, no links, no URLs). Every claim must come from the clue pages or the artifact's caption. Never add outside facts.

Return JSON only: { "title": string, "question": string, "filing": { ... }, "reveal_md": string }`;

export const buildCaseJudgePrompt = (input: {
  image: ImageRow;
  pages: ReadonlyArray<{ title: string; bodyMd: string }>;
  draft: CaseDraft;
}): string => `You are an exacting editor checking a detective case in a personal atlas of ideas before a player sees it. The case must be built only from the artifact's caption and the clue pages.

${artifactBlock(input.image)}

THE CLUE PAGES:
${pagesBlock(input.pages)}

THE CASE:
${JSON.stringify(input.draft, null, 2)}

Check two things:
1. Is every claim in "reveal_md" and in the filing's "why" supported by the clue pages or the caption? Any outside fact, misattribution or overstatement is a problem.
2. Is the filing answerable from the pages, with exactly one defensible right choice (the "answer" index), and does it need at least two pages together?

Return JSON only: { "verdict": "approve" | "revise", "problems": [string], "fixes": [string] }
- "revise" when either check fails; put each concrete fix in "fixes".
- Otherwise "approve" with empty lists.`;

const withFixes = (prompt: string, previous: unknown, fixes: readonly string[]) => `${prompt}

You already wrote the draft below. Fix exactly these problems, keeping everything else that works:
${fixes.map((f) => `- ${f}`).join("\n")}

YOUR PREVIOUS DRAFT:
${JSON.stringify(previous)}

Return the corrected JSON object only, same shape.`;

// --- drafting ------------------------------------------------------------------------

export type DraftCaseDeps = {
  llm?: AtlasLlm;
  /** Whose reading decides "unread" and "read long ago"; default the active player. */
  playerId?: number | null;
  /** Build the case around an image on this node. */
  nodeId?: number;
  now?: Date;
  log?: (msg: string) => void;
};

export type DraftCaseResult =
  | { status: "no-artifact" }
  | { status: "ready"; case: CaseRow }
  | { status: "failed"; case: CaseRow; error: string };

/**
 * Draft one case on a map. Returns no-artifact (and writes nothing) when no
 * image qualifies; otherwise the row lands `ready` or `failed` with its error.
 */
export const draftCase = (db: DB, mapId: number, deps: DraftCaseDeps = {}): DraftCaseResult => {
  const log = deps.log ?? console.log;
  const llm = deps.llm ?? cliLlm;
  const now = deps.now ?? new Date();
  const models = atlasModels();
  const playerId = deps.playerId === undefined ? activePlayerId(db) : deps.playerId;
  const reads = readHistory(db, playerId);
  const artifact = pickArtifact(db, mapId, reads, deps.nodeId);
  if (!artifact) {
    log(`map #${mapId}: no image can anchor a case`);
    return { status: "no-artifact" };
  }
  const { image, node, candidates } = artifact;
  const mapTitle = db.select({ title: atlasMaps.title }).from(atlasMaps).where(eq(atlasMaps.id, mapId)).get()?.title ?? "";
  const row = db
    .insert(atlasCases)
    .values({ mapId, imageId: image.id, status: "drafting", model: models.writer, createdAt: now })
    .returning()
    .get();
  const fail = (error: string): DraftCaseResult => {
    const failed = db
      .update(atlasCases)
      .set({ status: "failed", error })
      .where(eq(atlasCases.id, row.id))
      .returning()
      .get();
    log(`case #${row.id} failed: ${error}`);
    return { status: "failed", case: failed, error };
  };

  try {
    // 1. the clues, picked by id and checked here
    const pickPrompt = buildCluePickPrompt({ mapTitle, image, node, candidates, reads, now });
    let pick = llm(pickPrompt, CluePickSchema, { model: models.onepager, label: "case clues" });
    let pickProblems = checkCluePick(pick.clue_node_ids, candidates, reads, now);
    if (pickProblems.length) {
      pick = llm(withFixes(pickPrompt, pick, pickProblems), CluePickSchema, {
        model: models.onepager,
        label: "case clues (repair)",
      });
      pickProblems = checkCluePick(pick.clue_node_ids, candidates, reads, now);
      if (pickProblems.length) return fail(`clue pick: ${pickProblems.join("; ")}`);
    }
    const bodies = readyOnepagers(db, mapId);
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const pages = pick.clue_node_ids.map((id) => ({ title: byId.get(id)!.title, bodyMd: bodies.get(id)! }));

    // 2. the writer, then the judge; one revision, then failed
    const writerPrompt = buildCaseWriterPrompt({ mapTitle, image, pages });
    let draft: CaseDraft | null = null;
    let fixes: string[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      draft = llm(draft ? withFixes(writerPrompt, draft, fixes) : writerPrompt, CaseDraftSchema, {
        model: models.writer,
        label: attempt === 0 ? "case" : "case (revision)",
      });
      fixes = checkCaseDraft(draft);
      if (fixes.length) continue;
      const verdict = llm(buildCaseJudgePrompt({ image, pages, draft }), RungJudgeSchema, {
        model: models.judge,
        label: "case judge",
      });
      if (verdict.verdict === "approve") {
        const ready = db
          .update(atlasCases)
          .set({
            status: "ready",
            title: draft.title,
            question: draft.question,
            clueNodeIds: JSON.stringify(pick.clue_node_ids),
            filingJson: JSON.stringify(draft.filing),
            revealMd: draft.reveal_md.trim(),
            error: null,
            readyAt: now,
          })
          .where(eq(atlasCases.id, row.id))
          .returning()
          .get();
        log(`case #${ready.id} ready: "${ready.title}" on node #${node.id}, clues ${pick.clue_node_ids.join(", ")}`);
        return { status: "ready", case: ready };
      }
      fixes = verdict.fixes.length ? verdict.fixes : verdict.problems;
      if (fixes.length === 0) fixes = ["the judge found a claim the pages don't support; remove anything not in them"];
    }
    return fail(`judge: ${fixes.join("; ")}`);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
};

/** Ready cases on a map that no player has filed correctly yet. */
export const unfiledReadyCases = (db: DB, mapId: number): CaseRow[] => {
  const ready = db
    .select()
    .from(atlasCases)
    .where(and(eq(atlasCases.mapId, mapId), eq(atlasCases.status, "ready")))
    .all();
  if (ready.length === 0) return [];
  const solved = new Set<number>();
  for (const e of db.select().from(atlasEvents).where(eq(atlasEvents.verb, FILE_CASE_VERB)).all()) {
    const d = eventData(e);
    if (d.correct === true && typeof d.caseId === "number") solved.add(d.caseId);
  }
  return ready.filter((c) => !solved.has(c.id));
};

/**
 * The weekly note's case: draft one when the map has fewer than
 * OPEN_CASES_CAP unfiled ready cases. Null when none was needed or none could
 * be drafted; never throws (a case must not sink the note).
 */
export const maybeDraftWeeklyCase = (db: DB, mapId: number, deps: DraftCaseDeps = {}): CaseRow | null => {
  const log = deps.log ?? console.log;
  const open = unfiledReadyCases(db, mapId).length;
  if (open >= OPEN_CASES_CAP) {
    log(`map #${mapId} has ${open} open cases — no new case this week`);
    return null;
  }
  try {
    const res = draftCase(db, mapId, deps);
    return res.status === "ready" ? res.case : null;
  } catch (err) {
    log(`weekly case failed (${err instanceof Error ? err.message : String(err)})`);
    return null;
  }
};

// --- what a player sees ----------------------------------------------------------------

export type CaseClueView = {
  nodeId: number;
  found: boolean;
  /** Withheld until found: an unread clue is a rumor (its question only). */
  title: string | null;
  question: string;
};

export type CaseView = {
  id: number;
  mapId: number;
  title: string;
  question: string;
  artifact: {
    nodeId: number;
    url: string | null;
    thumbUrl: string | null;
    descUrl: string | null;
    caption: string | null;
    author: string | null;
    license: string | null;
  };
  clues: CaseClueView[];
  cluesFound: number;
  filed: boolean;
  attempts: number;
  /** Present only after this player's correct filing. */
  solution: { revealMd: string; why: string } | null;
};

/** A ready case as one player sees it. Null for a case that isn't ready. */
export const caseView = (db: DB, row: CaseRow, playerId: number | null): CaseView | null => {
  if (row.status !== "ready") return null;
  const image = db.select().from(atlasImages).where(eq(atlasImages.id, row.imageId)).get();
  const filing = parseFiling(row.filingJson);
  if (!image || !filing) return null;
  const clueIds = parseClueIds(row.clueNodeIds);
  const clueNodes = clueIds.length
    ? new Map(db.select().from(atlasNodes).where(inArray(atlasNodes.id, clueIds)).all().map((n) => [n.id, n]))
    : new Map<number, NodeRow>();
  const reads = readHistory(db, playerId);
  const clues = clueIds.flatMap((id) => {
    const n = clueNodes.get(id);
    if (!n) return [];
    const found = reads.has(id);
    return [{ nodeId: id, found, title: found ? n.title : null, question: n.blurb }];
  });
  const filed = playerId !== null && solvedCaseIds(db, playerId).has(row.id);
  return {
    id: row.id,
    mapId: row.mapId,
    title: row.title ?? "",
    question: row.question ?? "",
    artifact: {
      nodeId: image.nodeId,
      url: image.url,
      thumbUrl: image.thumbUrl,
      descUrl: image.descUrl,
      caption: image.caption,
      author: image.author,
      license: image.license,
    },
    clues,
    cluesFound: clues.filter((c) => c.found).length,
    filed,
    attempts: playerId === null ? 0 : filingAttempts(db, playerId, row.id),
    solution: filed ? { revealMd: row.revealMd ?? "", why: filing.why } : null,
  };
};

/** The filing question with its four choices: never the answer or the why. */
export const publicFiling = (row: CaseRow): { question: string; choices: string[] } | null => {
  const filing = parseFiling(row.filingJson);
  return filing ? { question: filing.question, choices: [...filing.choices] } : null;
};

export const readyCasesFor = (db: DB, mapId: number): CaseRow[] =>
  db
    .select()
    .from(atlasCases)
    .where(and(eq(atlasCases.mapId, mapId), eq(atlasCases.status, "ready")))
    .orderBy(desc(atlasCases.id))
    .all();

export const caseById = (db: DB, id: number): CaseRow | null =>
  db.select().from(atlasCases).where(eq(atlasCases.id, id)).get() ?? null;
