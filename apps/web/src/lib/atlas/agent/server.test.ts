import { describe, expect, it } from "vitest";
import type { DB } from "../../../db/client";
import { makeDb, makePlayer, open, seedWorld } from "../game/testkit";
import type { PlayerRow } from "../players";
import { ATLAS_TOOL_NAMES, handleMcpRequest } from "./server";

const call = async (db: DB, player: PlayerRow | null, body: unknown) => {
  const res = await handleMcpRequest(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(body),
    }),
    { db, player, now: new Date("2026-12-10T15:00:00"), baseUrl: "https://sprout.example" },
  );
  return { status: res.status, json: (await res.json()) as Record<string, any> };
};

describe("MCP server", () => {
  it("initializes with instructions", async () => {
    const db = makeDb();
    const { status, json } = await call(db, null, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    expect(status).toBe(200);
    expect(json.result.serverInfo.name).toBe("sprout-atlas");
    expect(json.result.instructions).toMatch(/game master/);
  });

  it("lists the six read-only tools", async () => {
    const db = makeDb();
    const { json } = await call(db, null, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = json.result.tools as Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
    expect(tools.map((t) => t.name).sort()).toEqual([...ATLAS_TOOL_NAMES].sort());
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  });

  it("answers a tool call as the request's player", async () => {
    const db = makeDb();
    const w = seedWorld(db, 2, 2);
    const p = makePlayer(db);
    open(db, p.id, w.all[0]!);
    const { json } = await call(db, p, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "atlas_briefing", arguments: {} },
    });
    const payload = JSON.parse(json.result.content[0].text);
    expect(payload.player.name).toBe("Way");
    expect(payload.lastPlace.title).toBe("Node 1.1");
  });

  it("validates tool arguments", async () => {
    const db = makeDb();
    const { json } = await call(db, null, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "atlas_read", arguments: { level: "chapter" } },
    });
    expect(json.result?.isError ?? json.error).toBeTruthy();
  });
});
