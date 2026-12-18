import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { getAuthenticatedEmail } from "@/lib/auth";
import { requestStory } from "@/lib/atlas/actions";
import { playerForEmail } from "@/lib/atlas/players";

/**
 * "Make it a story" (PR-M3): commission a nonfiction book from a saved node.
 * Household data like the bookmark itself, so it works without a character
 * (the request_story event needs one). 409 while a book is being written or
 * once it exists; the bookmark in the body says which.
 */
export const POST = async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const bookmarkId = Number(id);
  if (!Number.isInteger(bookmarkId)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const result = requestStory(db, {
    bookmarkId,
    player: playerForEmail(db, getAuthenticatedEmail(req)),
  });
  if (result.status === "not_found") return NextResponse.json({ error: "not found" }, { status: 404 });
  if (result.status === "busy") {
    return NextResponse.json(
      {
        error:
          result.bookmark.storyState === "ready"
            ? "This one is already a book."
            : "Already writing this book — it takes a few minutes.",
        bookmark: result.bookmark,
      },
      { status: 409 },
    );
  }
  return NextResponse.json({ bookmark: result.bookmark }, { status: 202 });
};
