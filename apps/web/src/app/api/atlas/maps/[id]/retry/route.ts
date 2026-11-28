import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { atlasMaps } from "@/db/schema";
import { retryMapDraft } from "@/lib/atlas/runner";

/** Re-draft a failed map in place (same title and brief). */
export const POST = async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const mapId = Number(id);
  const map = retryMapDraft(db, mapId);
  if (map) return NextResponse.json({ map }, { status: 202 });
  const exists = db.select({ id: atlasMaps.id }).from(atlasMaps).where(eq(atlasMaps.id, mapId)).get();
  return exists
    ? NextResponse.json({ error: "Only a failed map can be retried." }, { status: 409 })
    : NextResponse.json({ error: "not found" }, { status: 404 });
};
