/**
 * Agents speak in titles, not ids: "read me Stoicism". These resolvers take
 * either and never guess — an ambiguous title returns its candidates so the
 * agent can ask, and a miss returns the closest partial matches.
 */
import { asc, eq } from "drizzle-orm";
import type { DB } from "../../../db/client";
import { atlasMaps, atlasNodes } from "../../../db/schema";

export type NodeRow = typeof atlasNodes.$inferSelect;
export type MapRow = typeof atlasMaps.$inferSelect;

export type Candidate = { id: number; title: string; where: string };

export type Resolved<T> =
  | { ok: true; row: T }
  | { ok: false; error: "not_found" | "ambiguous"; message: string; candidates: Candidate[] };

const MAX_CANDIDATES = 6;

/** Lowercase, accents off, punctuation to spaces: "Épicurus's Garden" → "epicurus s garden". */
export const normalizeTitle = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const asId = (ref: string | number): number | null => {
  if (typeof ref === "number") return Number.isInteger(ref) ? ref : null;
  return /^\s*#?\d+\s*$/.test(ref) ? Number(ref.replace(/[#\s]/g, "")) : null;
};

const pick = <T extends { id: number; title: string }>(
  rows: T[],
  ref: string,
  noun: string,
  where: (row: T) => string,
): Resolved<T> => {
  const q = normalizeTitle(ref);
  const toCandidates = (list: T[]) =>
    list.slice(0, MAX_CANDIDATES).map((r) => ({ id: r.id, title: r.title, where: where(r) }));
  if (!q) return { ok: false, error: "not_found", message: `Give a ${noun} title or id.`, candidates: [] };

  const exact = rows.filter((r) => normalizeTitle(r.title) === q);
  if (exact.length === 1) return { ok: true, row: exact[0]! };
  if (exact.length > 1) {
    return {
      ok: false,
      error: "ambiguous",
      message: `More than one ${noun} is called "${ref}". Ask which one, then call again with its id.`,
      candidates: toCandidates(exact),
    };
  }
  const partial = rows.filter((r) => {
    const t = normalizeTitle(r.title);
    return t.includes(q) || q.includes(t);
  });
  if (partial.length === 1) return { ok: true, row: partial[0]! };
  if (partial.length > 1) {
    return {
      ok: false,
      error: "ambiguous",
      message: `"${ref}" matches several ${noun}s. Ask which one, then call again with its id.`,
      candidates: toCandidates(partial),
    };
  }
  return {
    ok: false,
    error: "not_found",
    message: `No ${noun} called "${ref}" on the atlas. Try atlas_find.`,
    candidates: [],
  };
};

export const resolveMap = (db: DB, ref: string | number): Resolved<MapRow> => {
  const id = asId(ref);
  if (id !== null) {
    const row = db.select().from(atlasMaps).where(eq(atlasMaps.id, id)).get();
    return row
      ? { ok: true, row }
      : { ok: false, error: "not_found", message: `No map #${id}.`, candidates: [] };
  }
  const rows = db.select().from(atlasMaps).orderBy(asc(atlasMaps.id)).all();
  return pick(rows, String(ref), "map", () => "map");
};

/** A node anywhere in the atlas, optionally narrowed to one map. */
export const resolveNode = (db: DB, ref: string | number, mapId?: number): Resolved<NodeRow> => {
  const id = asId(ref);
  if (id !== null) {
    const row = db.select().from(atlasNodes).where(eq(atlasNodes.id, id)).get();
    return row
      ? { ok: true, row }
      : { ok: false, error: "not_found", message: `No node #${id}.`, candidates: [] };
  }
  const rows = db
    .select()
    .from(atlasNodes)
    .orderBy(asc(atlasNodes.mapId), asc(atlasNodes.position), asc(atlasNodes.id))
    .all()
    .filter((n) => mapId === undefined || n.mapId === mapId);
  const maps = new Map(db.select().from(atlasMaps).all().map((m) => [m.id, m.title]));
  const byId = new Map(rows.map((n) => [n.id, n]));
  return pick(rows, String(ref), "node", (n) => {
    const parent = n.parentId === null ? null : byId.get(n.parentId);
    return [maps.get(n.mapId) ?? "?", parent?.title].filter(Boolean).join(" › ");
  });
};
