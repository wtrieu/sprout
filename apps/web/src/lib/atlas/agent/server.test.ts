import { describe, expect, it } from "vitest";
import type { DB } from "../../../db/client";
import { atlasRungs } from "../../../db/schema";
import { makeDb, makePlayer, open, seedWorld } from "../game/testkit";
import type { PlayerRow } from "../players";
import { ATLAS_READ_TOOLS, ATLAS_TOOL_NAMES, ATLAS_WRITE_TOOLS, handleMcpRequest, SERVER_INSTRUCTIONS } from "./server";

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

  it("lists seven read tools and nine write tools, annotated", async () => {
    const db = makeDb();
    const { json } = await call(db, null, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    type Hints = { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
    const tools = json.result.tools as Array<{ name: string; annotations?: Hints }>;
    expect(tools).toHaveLength(16);
    expect(tools.map((t) => t.name).sort()).toEqual([...ATLAS_TOOL_NAMES].sort());
    const byName = new Map(tools.map((t) => [t.name, t.annotations ?? {}]));
    for (const name of ATLAS_READ_TOOLS) {
      expect(byName.get(name)).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    for (const [name, { idempotent }] of Object.entries(ATLAS_WRITE_TOOLS)) {
      expect(byName.get(name), name).toEqual(
        expect.objectContaining({ readOnlyHint: false, destructiveHint: false, idempotentHint: idempotent }),
      );
    }
  });

  it("tells the game master when to log, and to ask before charting", () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/atlas_mark_read: after the player has actually read/);
    expect(SERVER_INSTRUCTIONS).toMatch(/Never log a page they didn't read/);
    expect(SERVER_INSTRUCTIONS).toMatch(/Chart only after they say yes/);
    expect(SERVER_INSTRUCTIONS).toMatch(/never hint at or reveal the right answer/);
  });

  it("tells the game master how to host a meet and when to offer debate", () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/atlas_meet:/);
    expect(SERVER_INSTRUCTIONS).toMatch(/the page doesn't say/);
    expect(SERVER_INSTRUCTIONS).toMatch(/Offer it first when atlas_meet says the player is a Skeptic/);
  });

  it("runs a write tool end to end: the quiz question, then the graded attempt", async () => {
    const db = makeDb();
    const w = seedWorld(db, 1, 1);
    const node = w.all[0]!;
    db.insert(atlasRungs)
      .values({
        nodeId: node,
        level: "onepager",
        status: "ready",
        bodyMd: "### x\ny",
        quizJson: JSON.stringify(
          [0, 1, 2].map((i) => ({ question: `Question ${i}?`, choices: ["a", "b", "c", "d"], answer: i, why: `SECRET-${i}` })),
        ),
      })
      .run();
    const p = makePlayer(db);
    const ask = async (answers: number[]) => {
      const { json } = await call(db, p, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "atlas_quiz", arguments: { node: "Node 1.1", answers } },
      });
      expect(json.result.content[0].text).not.toMatch(/SECRET/);
      return JSON.parse(json.result.content[0].text);
    };
    expect(await ask([])).toMatchObject({ step: "1 of 3", question: "Question 0?" });
    expect(await ask([0, 1, 2])).toMatchObject({ passed: true, tier: "mastered ★" });
  });

  it("refuses a write without a character", async () => {
    const db = makeDb();
    const w = seedWorld(db, 1, 1);
    const { json } = await call(db, null, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "atlas_takeaway", arguments: { node: w.all[0], text: "Mine" } },
    });
    expect(JSON.parse(json.result.content[0].text)).toMatchObject({ ok: false, error: "no_character" });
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
