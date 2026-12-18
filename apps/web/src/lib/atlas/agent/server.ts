/**
 * The MCP shell around tools.ts: one stateless server per request, built for
 * the request's player (Cloudflare Access names them; lib/auth.ts). The
 * route (app/api/mcp) only resolves the player and calls handleMcpRequest.
 * Six read tools (tools.ts, PR-M1), five participation tools (write.ts,
 * PR-M2) and two family-loop tools (write.ts, PR-M3).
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
import {
  atlasChart,
  atlasEureka,
  atlasMakeStory,
  atlasMarkRead,
  atlasQuiz,
  atlasSaveForChild,
  atlasTakeaway,
} from "./write";
import { atlasCase, atlasFileCase } from "./cases";
import { atlasMeet } from "./meet";

export const SERVER_INSTRUCTIONS = `Sprout Atlas is a personal, persistent atlas of the fields this household is curious about. You are its game master: Atlas holds the world (maps, the player's progress and fog, verified sources, real artifacts, the persona's voice); you narrate it.

Start with atlas_briefing: it returns the persona's voice sheet and today's greeting. Speak in that voice, keep it playful rather than like studying, and follow the player's detours. Unexplored nodes are rumors: share the question, never the title. Offer the link after narrating, because progress counts when the player opens the page on the web. Chests and class offers open on the web map; tease them, never describe them as opened. If something isn't on the atlas, answer it yourself and say it's uncharted territory.

Progress made here counts the same as on the web, so log it as it happens, and only what really happened:
- atlas_mark_read: after the player has actually read a page in this conversation (you showed them the atlas_read text and they went through it). Never log a page they didn't read, a page you only summarized in a line, or a level they didn't see.
- atlas_quiz: when they want to test themselves. Ask one question at a time, exactly as returned, and keep their picks; never hint at or reveal the right answer, before or after. Hold any teasers until the quiz is over.
- atlas_chart: when they wander off-map (atlas_find says onMap: false), first answer it, then ask whether to chart it as a discovery named for them. Chart only after they say yes.
- atlas_takeaway: at a natural pause, ask what they'd keep from it, and save their own words, not your summary.
- atlas_eureka: when they mention meeting the idea in real life (a play, a museum, a conversation).
- atlas_chart with forChild: when the parent says the child noticed or pointed at something. It is charted for the child, named for the parent. Ask first, as with any chart.

The family loop: what the parent reads today can reach the child tonight.
- atlas_save_for_child: when a page would be good for the child, offer to save it (ask first). A version at the child's age is written in about a minute.
- atlas_make_story: only when the parent asks for a book from a saved page. It is a true picture book, written in a few minutes; never wait for it.
- At the end of an evening session, check atlas_kid_corner's tonight: offer its words to say aloud and its thing to try, or offer to save today's page when it suggests that. Read the kid version as written; never invent one.

Cases: a real artifact, a question about it, and clue pages on the map.
- atlas_case: present the artifact first (its picture, caption and credit), then the question. Let the player investigate by reading the clues; an unread clue is a rumor, so share its question, never a title.
- atlas_file_case: when they're ready to file, ask its question one time, exactly as returned. Never solve the case for them, never hint at the answer or at which clue they missed; a miss is "not quite", and filing again is free.
Inhabitants: historical thinkers on the map can be met.
- atlas_meet: when the player wants to talk to a thinker, or put two at one table (a dinner party). It returns each guest's sheet (their one-pager is the only biography) and the rules. Play the figure, hosted by the persona who opens and closes the scene; stay inside the page and say "the page doesn't say", out of character, for anything it doesn't cover; no modern opinions; family-friendly. Living people and non-thinkers can't be met: say why and offer the page instead.
- Debate mode, same sheet: the player picks a side, you argue the other from the page, and the persona referees. Offer it first when atlas_meet says the player is a Skeptic.
A write may report something waiting on the web map: tease it at a natural pause, as counts only, never mid-lesson and never as opened.`;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** PR-M2 writes: append-only events, never destructive. */
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const WRITE_IDEMPOTENT = { ...WRITE, idempotentHint: true } as const;

const nodeRef = z.union([z.string().trim().min(1).max(200), z.number().int()]);

const asText = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

/** The six PR-M1 read tools, and M4b's cases. */
export const ATLAS_READ_TOOLS = [
  "atlas_briefing",
  "atlas_map",
  "atlas_read",
  "atlas_find",
  "atlas_journal",
  "atlas_kid_corner",
  // M4b
  "atlas_case",
] as const;

/** The PR-M2 participation tools, with whether a repeat call is a no-op. */
export const ATLAS_WRITE_TOOLS = {
  atlas_mark_read: { idempotent: true },
  atlas_quiz: { idempotent: false },
  atlas_chart: { idempotent: true },
  atlas_takeaway: { idempotent: true },
  atlas_eureka: { idempotent: true },
  // PR-M3: the family loop.
  atlas_save_for_child: { idempotent: true },
  atlas_make_story: { idempotent: true },
  // M4b: cases.
  atlas_file_case: { idempotent: false },
  // M4c: inhabitants. Logged once per pair per day.
  atlas_meet: { idempotent: true },
} as const;

/** Every tool, by name. */
export const ATLAS_TOOL_NAMES = [...ATLAS_READ_TOOLS, ...Object.keys(ATLAS_WRITE_TOOLS)] as readonly string[];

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
        "The child's name and age; tonight (words to say aloud and one thing to try, from a page read today, or a suggestion to save today's page); pages saved for them with kid versions and books; the child's finds; and time capsules whose target age has arrived.",
      annotations: READ_ONLY,
    },
    async () => asText(atlasKidCorner(ctx)),
  );

  // --- PR-M2: participation -------------------------------------------------

  server.registerTool(
    "atlas_mark_read",
    {
      title: "Mark a page read",
      description:
        "Log a page the player actually read in this conversation, so it counts the same as reading it on the web (opens the node too, the first time). Only for reading that really happened here. Repeats on the same day change nothing.",
      inputSchema: {
        node: nodeRef.describe("Node title or id"),
        level: z.enum(atlasRungLevels).optional().describe("The level they read: eli10 | onepager (default) | deepdive"),
      },
      annotations: WRITE_IDEMPOTENT,
    },
    async (args) => asText(atlasMarkRead(ctx, args)),
  );

  server.registerTool(
    "atlas_quiz",
    {
      title: "Quiz, one question at a time",
      description:
        "A node's quiz, graded on the server. Call with no answers for question 1; call again with all the player's picks so far (choice numbers 0-3) to get the next question. With three picks it grades and logs the attempt; a pass masters the node. Answers are never shown.",
      inputSchema: {
        node: nodeRef.describe("Node title or id"),
        answers: z
          .array(z.number().int().min(0).max(3))
          .max(3)
          .optional()
          .describe("The player's picks so far, in order"),
      },
      annotations: WRITE,
    },
    async (args) => asText(atlasQuiz(ctx, args)),
  );

  server.registerTool(
    "atlas_chart",
    {
      title: "Chart a discovery",
      description:
        "Turn an off-map question into a discovery: a side passage on the player's map, named for them, attached near where they were (or near `from`). Placement happens overnight. With forChild, it's something the child noticed: charted for the child and placed at their age. Ask the player first.",
      inputSchema: {
        question: z.string().trim().min(3).max(300).describe("The question or topic, in a few words"),
        from: nodeRef.optional().describe("The node it came up from (default: where they were last)"),
        forChild: z.boolean().optional().describe("The child noticed or asked this"),
      },
      annotations: WRITE_IDEMPOTENT,
    },
    async (args) => asText(atlasChart(ctx, args)),
  );

  server.registerTool(
    "atlas_takeaway",
    {
      title: "Save a takeaway",
      description:
        "Save what the player would keep from a node, in their own words, to their field journal (it goes into the Atlas Annual). Not your summary.",
      inputSchema: {
        node: nodeRef.describe("Node title or id"),
        text: z.string().trim().min(3).max(500).describe("The player's own words"),
      },
      annotations: WRITE_IDEMPOTENT,
    },
    async (args) => asText(atlasTakeaway(ctx, args)),
  );

  server.registerTool(
    "atlas_eureka",
    {
      title: "Log a eureka",
      description:
        "The player met a node or branch in real life (a play, a museum, a conversation). Stamps it on the map with their words.",
      inputSchema: {
        node: nodeRef.describe("Node or branch title or id"),
        text: z.string().trim().min(3).max(500).describe("What they saw, in their words"),
      },
      annotations: WRITE_IDEMPOTENT,
    },
    async (args) => asText(atlasEureka(ctx, args)),
  );

  // --- PR-M3: the family loop ----------------------------------------------

  server.registerTool(
    "atlas_save_for_child",
    {
      title: "Save for the child",
      description:
        "Save a node for the child, with an optional note on why it mattered and an optional target age (a time capsule). A version at the child's age, plus one thing to try today, is written in about a minute. Already saved = nothing changes. Ask the parent first.",
      inputSchema: {
        node: nodeRef.describe("Node title or id"),
        note: z.string().trim().max(600).optional().describe("Why it mattered, in the parent's words"),
        targetAgeYears: z.number().int().min(1).max(25).optional().describe("Open it at this age (a time capsule)"),
      },
      annotations: WRITE_IDEMPOTENT,
    },
    async (args) => asText(atlasSaveForChild(ctx, args)),
  );

  server.registerTool(
    "atlas_make_story",
    {
      title: "Make it a story",
      description:
        "Turn a node saved for the child into a true picture book, written at the child's age in a few minutes; it appears in Stories. Returns writing, exists (with the link) or not_saved (save it first). Only when the parent asks.",
      inputSchema: { node: nodeRef.describe("Node title or id (it must be saved for the child)") },
      annotations: WRITE_IDEMPOTENT,
    },
    async (args) => asText(atlasMakeStory(ctx, args)),
  );

  // --- M4b: cases ------------------------------------------------------------

  server.registerTool(
    "atlas_case",
    {
      title: "Cases",
      description:
        "With no case: the open and filed cases, with clues found. With a case (title or id): the artifact (picture, caption, credit), the question, and the clue pages, unread ones as rumors. The solution appears only after the player has filed it correctly.",
      inputSchema: { case: nodeRef.optional().describe("Case title or id") },
      annotations: READ_ONLY,
    },
    async (args) => asText(atlasCase(ctx, args)),
  );

  server.registerTool(
    "atlas_file_case",
    {
      title: "File a case",
      description:
        "Close a case. Call with no choice for the filing question and its four choices; call again with the player's pick (0-3) to grade it. A miss says only 'not quite' and costs nothing; a correct filing returns the reveal.",
      inputSchema: {
        case: nodeRef.describe("Case title or id"),
        choice: z.number().int().min(0).max(3).optional().describe("The player's pick"),
      },
      annotations: WRITE,
    },
    async (args) => asText(atlasFileCase(ctx, args)),
  );

  server.registerTool(
    "atlas_meet",
    {
      title: "Meet a thinker",
      description:
        "Meet a historical thinker from the map (title or id), or two at once with `with` for a dinner party. Returns each guest's character sheet (name, their one-pager verbatim as the only biography, verified readings, a portrait if there is one, this player's tier), any side-by-side naming both, the rules for playing them, and debate mode. Only historical figures with a written one-pager; living people and non-thinkers return why not.",
      inputSchema: {
        node: nodeRef.describe("The thinker: title or id"),
        with: nodeRef.optional().describe("A second thinker, for a dinner party"),
      },
      annotations: WRITE_IDEMPOTENT,
    },
    async (args) => asText(atlasMeet(ctx, args)),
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
