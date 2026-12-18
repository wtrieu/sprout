import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { atlasNodes } from "@/db/schema";
import { getAuthenticatedEmail } from "@/lib/auth";
import { nodeNotes, saveTakeaway } from "@/lib/atlas/actions";
import { playerForEmail } from "@/lib/atlas/players";

/** The web's takeaway box holds a line, shorter than the agent's 500. */
const TAKEAWAY_MAX = 280;

const BodySchema = z.object({ text: z.string().trim().min(3).max(TAKEAWAY_MAX) });

/**
 * Save a takeaway on a node (PR-M3): the same `takeaway` event the agent
 * writes, with the same rule (the same words on the same node are saved
 * once). Per-player, so it needs a character.
 */
export const POST = async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const player = playerForEmail(db, getAuthenticatedEmail(req));
  if (!player) return NextResponse.json({ error: "no character" }, { status: 401 });
  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json(
      { error: `A takeaway is 3–${TAKEAWAY_MAX} characters.` },
      { status: 400 },
    );
  }
  const node = db.select().from(atlasNodes).where(eq(atlasNodes.id, Number(id))).get();
  if (!node) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { saved } = saveTakeaway(db, { player, node, text: body.data.text });
  return NextResponse.json({ saved, notes: nodeNotes(db, player.id, node.id) }, { status: saved ? 201 : 200 });
};
