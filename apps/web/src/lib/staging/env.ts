/**
 * Staging switches (docs/muse-tester.md). Read at call time, never at module
 * load: the staging server runs prod's build with its own env.
 *
 * Kept free of Next imports: scripts/atlas.ts reaches this through runner.ts.
 */
import path from "node:path";

/** The staging web server (com.sprout.web-staging) sets SPROUT_ENV=staging. */
export const isStaging = (): boolean => process.env.SPROUT_ENV === "staging";

/**
 * Background generation (map drafts, rungs, preload, kid versions, story and
 * crawl jobs) is off when SPROUT_SPAWN_JOBS=off. Staging sets it so the tester
 * never starts LLM work on the owner's subscription.
 */
export const jobsDisabled = (): boolean => process.env.SPROUT_SPAWN_JOBS === "off";

export const JOBS_DISABLED_MESSAGE =
  "Background generation is turned off on staging. Everything already drafted still works.";

/**
 * A staging DB lives in a directory named `staging` (data/staging/sprout.db).
 * Reset refuses any other path, so a mis-set SPROUT_ENV can never wipe prod.
 */
export const isStagingDbPath = (dbPath: string): boolean =>
  path.basename(path.dirname(path.resolve(dbPath))) === "staging";
