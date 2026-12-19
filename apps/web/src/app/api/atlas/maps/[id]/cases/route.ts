import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { atlasMaps } from "@/db/schema";
import { getAuthenticatedEmail } from "@/lib/auth";
import { caseView, readyCasesFor } from "@/lib/atlas/cases";
import { playerForEmail } from "@/lib/atlas/players";

/**
 * A map's ready cases as this player sees them (M4b): open and filed, with
 * clues found. The filing's answer and the reveal stay on the server until
 * a correct filing (`caseView`).
 */
export const GET = async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const map = db.select().from(atlasMaps).where(eq(atlasMaps.id, Number(id))).get();
  if (!map) return NextResponse.json({ error: "not found" }, { status: 404 });
  const player = playerForEmail(db, getAuthenticatedEmail(req));
  const cases = readyCasesFor(db, map.id).flatMap((row) => {
    const view = caseView(db, row, player?.id ?? null);
    return view ? [view] : [];
  });
  return NextResponse.json({ map: { id: map.id, title: map.title }, cases });
};
