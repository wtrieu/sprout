import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { atlasBookmarks, atlasNodes, children } from "@/db/schema";
import { getAuthenticatedEmail } from "@/lib/auth";
import { saveForChild } from "@/lib/atlas/actions";
import { listBookmarkViews } from "@/lib/atlas/kid";
import { playerForEmail } from "@/lib/atlas/players";
import { reapStaleKids } from "@/lib/atlas/runner";
import { childFinds } from "@/lib/atlas/seeds";

/** Newest first; `?nodeId=N` narrows to one node's bookmark. */
export const GET = (req: NextRequest) => {
  // The read both kid-version pollers use, so a draft that died silently
  // turns `failed` here (like reapStaleRungs on the node GET).
  reapStaleKids(db);
  const raw = req.nextUrl.searchParams.get("nodeId");
  const nodeId = raw === null ? undefined : Number(raw);
  if (nodeId !== undefined && !Number.isInteger(nodeId)) {
    return NextResponse.json({ error: "nodeId must be an integer" }, { status: 400 });
  }
  const bookmarks = listBookmarkViews(db, { nodeId });
  // The bookmark's own child when there is one, else the household's first.
  const childId = bookmarks.length
    ? db
        .select({ childId: atlasBookmarks.childId })
        .from(atlasBookmarks)
        .where(eq(atlasBookmarks.id, bookmarks[0].id))
        .get()?.childId
    : undefined;
  const child =
    (childId === undefined
      ? undefined
      : db.select().from(children).where(eq(children.id, childId)).get()) ??
    db.select().from(children).orderBy(asc(children.id)).limit(1).get();
  // PR-M3: "<child>'s finds" — nodes placed from things the child noticed.
  const finds = child ? childFinds(db, child.id) : [];
  return NextResponse.json({ childName: child?.name ?? null, bookmarks, finds });
};

const CreateSchema = z.object({
  nodeId: z.number().int(),
  note: z.string().trim().max(600).optional(),
  targetAgeYears: z.number().int().min(1).max(25).nullable().optional(),
});

/**
 * Save a node for the child. The row lands as `drafting` and the kid version
 * is written by a detached job; the bookmarks page polls the row. Household
 * data, so it works without a character; the event is logged only when the
 * request belongs to one. The save itself is `saveForChild`
 * (lib/atlas/actions.ts), shared with the agent tools.
 */
export const POST = async (req: NextRequest) => {
  const body = CreateSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: body.error.issues[0]?.message ?? "invalid" }, { status: 400 });
  }
  const node = db.select().from(atlasNodes).where(eq(atlasNodes.id, body.data.nodeId)).get();
  if (!node) return NextResponse.json({ error: "node not found" }, { status: 404 });
  const result = saveForChild(db, {
    player: playerForEmail(db, getAuthenticatedEmail(req)),
    node,
    note: body.data.note,
    targetAgeYears: body.data.targetAgeYears,
  });
  if (result.status === "no_child") {
    return NextResponse.json(
      { error: "Add a child profile first — a saved idea needs a child to be re-told for." },
      { status: 400 },
    );
  }
  if (result.status === "exists") {
    return NextResponse.json({ error: "already saved for the child", bookmark: result.bookmark }, { status: 409 });
  }
  return NextResponse.json({ bookmark: result.bookmark }, { status: 201 });
};
