/**
 * The MCP shell around tools.ts: one stateless server per request, built for
 * the request's player (Cloudflare Access names them; lib/auth.ts). The
 * route (app/api/mcp) only resolves the player and calls handleMcpRequest.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { atlasRungLevels } from "../../../db/schema";
import {
  atlasBriefing,
  atlasFind,
  atlasJournal,
  atlasKidCorner,
  atlasMap,
  atlasRead,
  type AgentCtx,
} from "./tools";

export const SERVER_INSTRUCTIONS = `Sprout Atlas is a personal, persistent atlas of the fields this household is curious about. You are its game master: Atlas holds the world (maps, the player's progress and fog, verified sources, real artifacts, the persona's voice); you narrate it.

Start with atlas_briefing: it returns the persona's voice sheet and today's greeting. Speak in that voice, keep it playful rather than like studying, and follow the player's detours. Unexplored nodes are rumors: share the question, never the title. Offer the link after narrating, because progress counts when the player opens the page on the web. Chests and class offers open on the web map; tease them, never describe them as opened. If something isn't on the atlas, answer it yourself and say it's uncharted territory.`;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const asText = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

/** Every tool, by name: the six PR-M1 tools. */
export const ATLAS_TOOL_NAMES = [
  "atlas_briefing",
  "atlas_map",
  "atlas_read",
  "atlas_find",
  "atlas_journal",
  "atlas_kid_corner",
] as const;

export const createAtlasMcpServer = (ctx: AgentCtx): McpServer => {
  const server = new McpServer(
    { name: "sprout-atlas", version: "0.1.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "atlas_briefing",
    {
      title: "Where was I?",
      description:
        "Start here. The player, the persona's voice sheet and today's greeting (say it verbatim), this week's frontier page, where they left off and the doors next to it, rumors from the fog, a found object of the day to guess, what's waiting on the web map, and tonight's question for the kid.",
      annotations: READ_ONLY,
    },
    async () => asText(atlasBriefing(ctx)),
  );

  server.registerTool(
    "atlas_map",
    {
      title: "The map",
      description:
        "With no map: every map with progress. With a map (title or id): its branches, levels and the nodes this player has charted; fogged nodes come back as uncharted rumors (their question, no title). Optionally narrow to one branch.",
      inputSchema: {
        map: z.union([z.string(), z.number()]).optional().describe("Map title or id"),
        branch: z.string().optional().describe("Branch title, to narrow the outline"),
      },
      annotations: READ_ONLY,
    },
    async (args) => asText(atlasMap(ctx, args)),
  );

  server.registerTool(
    "atlas_read",
    {
      title: "Read a page",
      description:
        "One node's page at a level: eli10 (like I'm 10), onepager (default) or deepdive. Returns the hook, the body as markdown (visuals rendered as text tables and lists), verified readings, quiz availability and the next doors. Nothing is generated: a page that isn't written yet says so.",
      inputSchema: {
        node: z.union([z.string(), z.number()]).describe("Node title or id"),
        level: z.enum(atlasRungLevels).optional().describe("eli10 | onepager | deepdive"),
      },
      annotations: READ_ONLY,
    },
    async (args) => asText(atlasRead(ctx, args)),
  );

  server.registerTool(
    "atlas_find",
    {
      title: "Find on the atlas",
      description:
        "Search node titles, questions and hooks across every map. Returns matches with where they sit and the player's tier, or onMap: false for uncharted territory.",
      inputSchema: { query: z.string().min(1).max(200) },
      annotations: READ_ONLY,
    },
    async (args) => asText(atlasFind(ctx, args)),
  );

  server.registerTool(
    "atlas_journal",
    {
      title: "Journal",
      description:
        "The player's recent activity by day (opened, read, quizzes, saves, earned achievements), ready to narrate as a weekly letter from the persona.",
      inputSchema: { days: z.number().int().min(1).max(90).optional().describe("Window in days (default 7)") },
      annotations: READ_ONLY,
    },
    async (args) => asText(atlasJournal(ctx, args)),
  );

  server.registerTool(
    "atlas_kid_corner",
    {
      title: "Kid corner",
      description:
        "The child's name and age, pages the parents saved for them with kid versions, tonight's question or tiny activity, and time capsules whose target age has arrived.",
      annotations: READ_ONLY,
    },
    async () => asText(atlasKidCorner(ctx)),
  );

  return server;
};

/** One stateless Streamable HTTP exchange: JSON responses, no sessions. */
export const handleMcpRequest = async (req: Request, ctx: AgentCtx): Promise<Response> => {
  const server = createAtlasMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await server.close();
  }
};
