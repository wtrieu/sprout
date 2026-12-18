/**
 * PR-M4c: which thinkers are historical figures. `atlas_meet` lets the agent
 * speak as a thinker, and only for someone who has died (`living = false`):
 * no words put in a living person's mouth. Unknown or unsure is null and
 * refuses, so every mistake fails safe.
 *
 * Tags come from the draft calls (map children, seed placement) for new
 * nodes, and from `job:atlas living` (one call per map over its thinker
 * titles) for nodes drafted before the column existed.
 */
import { z } from "zod";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { DB } from "../../db/client";
import { atlasMaps, atlasNodes, type AtlasNodeKind } from "../../db/schema";
import { atlasModels, cliLlm, type AtlasLlm } from "./llm";
import { normalizeTitle } from "./verify";

export const livingVerdicts = ["living", "dead", "unsure"] as const;
export type LivingVerdict = (typeof livingVerdicts)[number];
export const LivingVerdictSchema = z.enum(livingVerdicts);

/** The column value: only a thinker is tagged, and only a clear verdict sets it. */
export const livingColumn = (kind: AtlasNodeKind, verdict: LivingVerdict | null | undefined): boolean | null => {
  if (kind !== "thinker") return null;
  if (verdict === "dead") return false;
  if (verdict === "living") return true;
  return null;
};

/** One line for a draft prompt that returns a `living` field per child. */
export const LIVING_DRAFT_RULE =
  'For a thinker, "living" is "living" if the person is alive today, "dead" if they have died, "unsure" if you are not certain; for any other kind it is "unsure".';

export const LivingClassifySchema = z.object({
  people: z.array(z.object({ title: z.string().trim().min(1), status: LivingVerdictSchema })),
});

export const buildLivingPrompt = (input: { mapTitle: string; titles: readonly string[] }): string =>
  `You are tagging the people on a map in a personal atlas of ideas (${input.mapTitle}).

For each title below, say whether that person is alive today.
- "dead": they have died, and you are certain of it.
- "living": they are alive today.
- "unsure": you are not certain, the title is not one specific person (a group, a school, a pseudonym of several people), or you do not recognize them.
When in doubt, say "unsure": an unsure person is simply left out.

TITLES:
${input.titles.map((t) => `- ${t}`).join("\n")}

Return JSON only, one entry per title, titles copied exactly:
{ "people": [ { "title": "Immanuel Kant", "status": "dead" } ] }`;

export type LivingDeps = {
  llm?: AtlasLlm;
  log?: (msg: string) => void;
  /** Re-ask thinkers that already have a tag. */
  force?: boolean;
};

export type LivingResult = { asked: number; living: number; dead: number; unsure: number };

/**
 * One classifier call over the map's untagged thinkers (all thinkers with
 * `force`). A title the model leaves out or garbles stays null. No thinkers
 * to ask → no call.
 */
export const classifyLiving = (db: DB, mapId: number, deps: LivingDeps = {}): LivingResult => {
  const llm = deps.llm ?? cliLlm;
  const log = deps.log ?? console.log;
  const result: LivingResult = { asked: 0, living: 0, dead: 0, unsure: 0 };
  const map = db.select().from(atlasMaps).where(eq(atlasMaps.id, mapId)).get();
  if (!map) throw new Error(`map #${mapId} not found`);

  const thinkers = db
    .select()
    .from(atlasNodes)
    .where(
      and(
        eq(atlasNodes.mapId, mapId),
        eq(atlasNodes.kind, "thinker"),
        ...(deps.force ? [] : [isNull(atlasNodes.living)]),
      ),
    )
    .orderBy(asc(atlasNodes.id))
    .all();
  if (thinkers.length === 0) return result;
  result.asked = thinkers.length;

  const out = llm(
    buildLivingPrompt({ mapTitle: map.title, titles: thinkers.map((n) => n.title) }),
    LivingClassifySchema,
    { model: atlasModels().onepager, label: `living ${map.title}` },
  );
  const verdicts = new Map(out.people.map((p) => [normalizeTitle(p.title), p.status]));

  db.transaction((tx) => {
    for (const n of thinkers) {
      const verdict = verdicts.get(normalizeTitle(n.title)) ?? "unsure";
      const living = livingColumn("thinker", verdict);
      if (living === true) result.living += 1;
      else if (living === false) result.dead += 1;
      else result.unsure += 1;
      tx.update(atlasNodes).set({ living }).where(eq(atlasNodes.id, n.id)).run();
    }
  });
  log(`living "${map.title}": ${result.dead} dead, ${result.living} living, ${result.unsure} unsure`);
  return result;
};
