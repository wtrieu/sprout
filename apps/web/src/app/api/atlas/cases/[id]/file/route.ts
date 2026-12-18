import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db/client";
import { getAuthenticatedEmail } from "@/lib/auth";
import { fileCase } from "@/lib/atlas/actions";
import { playerForEmail } from "@/lib/atlas/players";

const BodySchema = z.object({ choice: z.number().int().min(0).max(3) });

/**
 * File a case (M4b). Graded here; a miss returns only `correct: false`
 * (no right answer, no hint), a hit returns the case with its solution.
 * Retry freely. Shared with the agent through `fileCase`.
 */
export const POST = async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const player = playerForEmail(db, getAuthenticatedEmail(req));
  if (!player) return NextResponse.json({ error: "no character" }, { status: 401 });
  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "expected { choice: 0-3 }" }, { status: 400 });
  const outcome = fileCase(db, { caseId: Number(id), player, choice: body.data.choice });
  if (!outcome.ok) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(
    outcome.correct
      ? { correct: true, attempts: outcome.attempts, case: outcome.case }
      : { correct: false, attempts: outcome.attempts },
  );
};
