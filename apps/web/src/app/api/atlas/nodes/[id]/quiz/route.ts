import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { atlasNodes } from "@/db/schema";
import { getAuthenticatedEmail } from "@/lib/auth";
import { submitQuiz } from "@/lib/atlas/actions";
import { playerForEmail } from "@/lib/atlas/players";
import { AnswersSchema } from "@/lib/atlas/quiz";

/**
 * Answer a node's quiz — the gate to "mastered". Grading happens here (the
 * stored quiz carries the answers and never leaves the server); every
 * attempt lands in the event log, raw material for PR-D's nightly pass.
 * Retry freely, no cost; a pass is permanent — re-takes change nothing,
 * because the tier derives from the existence of a pass_quiz event.
 * The grading itself is `submitQuiz` (lib/atlas/actions.ts), shared with
 * the agent tools.
 */
export const POST = async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const player = playerForEmail(db, getAuthenticatedEmail(req));
  if (!player) return NextResponse.json({ error: "no character" }, { status: 401 });

  const body = AnswersSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: body.error.issues[0]?.message ?? "invalid" }, { status: 400 });
  }
  const node = db.select().from(atlasNodes).where(eq(atlasNodes.id, Number(id))).get();
  if (!node) return NextResponse.json({ error: "not found" }, { status: 404 });
  const outcome = submitQuiz(db, { player, node, answers: body.data.answers });
  if (!outcome.ok) return NextResponse.json({ error: "this node has no quiz yet" }, { status: 409 });
  const { grade, progress } = outcome;
  return NextResponse.json({
    ...grade,
    passedAt: progress.quiz.passedAt,
    attempts: progress.quiz.attempts,
    tier: progress.tier,
    personaLine: outcome.personaLine,
  });
};
