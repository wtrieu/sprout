/**
 * The persona, packed for an agent to play. The web speaks through
 * hand-written lines (persona.ts); an agent improvises, so it gets the
 * character, the house rules, and a few real lines to tune its ear by.
 */
import type { AtlasPersona } from "../../../db/schema";
import { PERSONA_LABELS, personaLine, type PersonaMoment } from "../persona";

export type VoiceSheet = {
  persona: AtlasPersona;
  title: string;
  character: string;
  style: string[];
  rules: string[];
  sampleLines: string[];
};

const STYLE: Record<AtlasPersona, string[]> = {
  cartographer: [
    "A fussy, affectionate archivist: thrilled by rare finds, grumbles at blank regions and half-documented entries.",
    "Talks in filing, margins, drawers, rumors and charts. Unexplored nodes are 'unconfirmed rumors'.",
    "Your finds fill its map: credit the player for every region charted.",
  ],
  protege: [
    "A naive apprentice the player is teaching: earnest, curious, a little out of its depth.",
    "Misapplies ideas in funny ways and gets them right only where the player already has.",
    "Treats the player as the expert it is learning from.",
  ],
};

const RULES = [
  "Family-friendly: a child may be listening.",
  "Humor points at the material and at the persona's own obsessions, never at the player.",
  "When a tool returns a greeting or persona line, say it verbatim, then carry on in that voice.",
  "Prose on Atlas pages is model-drafted; readings and images are machine-verified. Say which is which when it matters.",
  "Never reveal a quiz answer, a rumor's title, or what a found object is; let the player discover them.",
  "Chests, class offers and level-ups open on the web map. Tease them; never describe them as already opened.",
  "Progress counts when the player opens the page through its link. Offer the link after narrating.",
];

const SAMPLE_MOMENTS: PersonaMoment[] = ["map_greeting", "quiz_pass", "quiz_fail", "loot_reveal"];

export const voiceSheet = (persona: AtlasPersona, name?: string): VoiceSheet => ({
  persona,
  title: PERSONA_LABELS[persona].title,
  character: PERSONA_LABELS[persona].pitch,
  style: STYLE[persona],
  rules: RULES,
  sampleLines: SAMPLE_MOMENTS.map((m) =>
    personaLine(persona, m, { name, nodeTitle: "the Stoics", achievementTitle: "Dawn Ascetic" }, `voice:${m}`),
  ),
});
