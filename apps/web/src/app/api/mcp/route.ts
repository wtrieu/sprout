import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { getAuthenticatedEmail } from "@/lib/auth";
import { handleMcpRequest } from "@/lib/atlas/agent/server";
import { playerForEmail } from "@/lib/atlas/players";

// Atlas for agents (docs/atlas-agents.md): a stateless, read-only MCP server
// over Streamable HTTP. Cloudflare Access authenticates the client and names
// the person (middleware.ts already 401s anything it didn't admit), so the
// player is the same character the web app shows them.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = async (req: NextRequest) =>
  handleMcpRequest(req, {
    db,
    player: playerForEmail(db, getAuthenticatedEmail(req)),
    now: new Date(),
    baseUrl: process.env.SPROUT_BASE_URL ?? "http://localhost:3100",
  });

// Stateless: no server-initiated stream to open, no session to end.
const notAllowed = () =>
  NextResponse.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null },
    { status: 405, headers: { Allow: "POST" } },
  );
export const GET = notAllowed;
export const DELETE = notAllowed;
