import fs from "node:fs";
import { NextResponse } from "next/server";
import { db, dbPath } from "@/db/client";
import { isStaging } from "@/lib/staging/env";
import { defaultFixturePath, resetFromFixture } from "@/lib/staging/reset";

/**
 * Staging only (docs/muse-tester.md §4.3): restore the staging DB to the
 * fixture, in place. Everywhere else this route does not exist (404), and
 * resetFromFixture also refuses any DB outside a `staging` directory.
 */
export const dynamic = "force-dynamic";

export const GET = () => {
  if (!isStaging()) return NextResponse.json({ error: "not found" }, { status: 404 });
  const fixture = defaultFixturePath();
  const built = fs.existsSync(fixture) ? fs.statSync(fixture).mtime : null;
  return NextResponse.json({ fixtureBuiltAt: built });
};

export const POST = () => {
  if (!isStaging()) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    const res = resetFromFixture(db.$client, { dbPath });
    console.log(`[staging] reset from ${res.fixture}: ${res.tables} tables, ${res.rows} rows`);
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[staging] reset failed: ${message}`);
    return NextResponse.json({ error: message }, { status: 500 });
  }
};
