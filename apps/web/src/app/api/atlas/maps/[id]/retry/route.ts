import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { atlasMaps } from "@/db/schema";
import { retryMapDraft } from "@/lib/atlas/runner";
import { JOBS_DISABLED_MESSAGE, jobsDisabled } from "@/lib/staging/env";

/** Re-draft a failed map in place (same title and brief). */
export const POST = async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  if (jobsDisabled()) return NextResponse.json({ error: JOBS_DISABLED_MESSAGE }, { status: 503 });
  const { id } = await params;
  const mapId = Number(id);
  const map = retryMapDraft(db, mapId);
  if (map) return NextResponse.json({ map }, { status: 202 });
  const exists = db.select({ id: atlasMaps.id }).from(atlasMaps).where(eq(atlasMaps.id, mapId)).get();
  return exists
    ? NextResponse.json({ error: "Only a failed map can be retried." }, { status: 409 })
    : NextResponse.json({ error: "not found" }, { status: 404 });
};
