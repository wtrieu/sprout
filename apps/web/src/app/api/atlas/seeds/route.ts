import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { asc, desc } from "drizzle-orm";
import { db } from "@/db/client";
import { atlasSeeds, children } from "@/db/schema";
import { getAuthenticatedEmail } from "@/lib/auth";
import { playerForEmail } from "@/lib/atlas/players";
import { captureSeed } from "@/lib/atlas/seeds";

const view = (s: typeof atlasSeeds.$inferSelect) => ({
  id: s.id,
  text: s.text,
  kind: s.kind,
  url: s.url,
  status: s.status,
  resolution: s.resolution,
  nodeId: s.nodeId,
  mapId: s.mapId,
  createdAt: s.createdAt,
});

export const GET = () => {
  const seeds = db.select().from(atlasSeeds).orderBy(desc(atlasSeeds.createdAt), desc(atlasSeeds.id)).all();
  return NextResponse.json({
    seeds: seeds.map(view),
    pendingCount: seeds.filter((s) => s.status === "pending").length,
  });
};

const CreateSchema = z.object({
  text: z.string().trim().min(2).max(500),
  /** PR-M3: the child noticed this; it's charted for them by this player. */
  forChild: z.boolean().optional(),
});

/**
 * "Add to Atlas": store the seed as pending; the next draft (the weekly note,
 * or a new map's draft) places it. Household data — logged as an event only
 * when the request belongs to a character. "Noticed by the child" lives in
 * that event, so it needs a character too: without one the seed is stored
 * as a plain capture.
 */
export const POST = async (req: NextRequest) => {
  const body = CreateSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: body.error.issues[0]?.message ?? "invalid" }, { status: 400 });
  }
  const player = playerForEmail(db, getAuthenticatedEmail(req));
  const child = body.data.forChild
    ? db.select({ id: children.id }).from(children).orderBy(asc(children.id)).limit(1).get()
    : undefined;
  const seed = captureSeed(db, { text: body.data.text, player, forChild: child ?? null });
  return NextResponse.json({ seed: view(seed) }, { status: 201 });
};
