import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { getAuthenticatedEmail } from "@/lib/auth";
import { caseById, caseView, publicFiling } from "@/lib/atlas/cases";
import { playerForEmail } from "@/lib/atlas/players";

/**
 * One case (M4b): the artifact, question and clues (unread ones as rumors),
 * the filing question with its choices (never the answer), and the solution
 * only after this player's correct filing.
 */
export const GET = async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const row = caseById(db, Number(id));
  const player = playerForEmail(db, getAuthenticatedEmail(req));
  const view = row ? caseView(db, row, player?.id ?? null) : null;
  const filing = row ? publicFiling(row) : null;
  if (!view || !filing) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ case: view, filing, canFile: player !== null });
};
