/**
 * Relics — 30 small held items, three per subject, from the atlas-sprites
 * relic catalogue (approved 2026-12-17). Each is an item-slot sprite part
 * `relic-<id>` (grantedBy "loot" in public/sprite/atlas/manifest.json) whose
 * layer carries its own hand: gripped, held beside the fist, hanging below
 * it, or floating over an open palm.
 *
 * Pure data, safe to import from client components. Subjects are recorded
 * here for a later subject-aware drop rule; maps carry no subject yet, so
 * today relics drop from the flat cosmetic pool (loot.ts).
 */

export const RELIC_SUBJECTS = [
  "ideas-philosophy",
  "natural-science",
  "food-drink",
  "earth-space",
  "maths-logic",
  "tech-computing",
  "arts-craft",
  "music",
  "history-cultures",
  "design-building",
] as const;
export type RelicSubject = (typeof RELIC_SUBJECTS)[number];

export type Relic = { id: `relic-${string}`; name: string; subject: RelicSubject };

export const RELICS: readonly Relic[] = [
  { id: "relic-hourglass", name: "Sage's hourglass", subject: "ideas-philosophy" },
  { id: "relic-oillamp", name: "Midnight oil lamp", subject: "ideas-philosophy" },
  { id: "relic-scroll", name: "Sealed scroll", subject: "ideas-philosophy" },
  { id: "relic-bugnet", name: "Naturalist's net", subject: "natural-science" },
  { id: "relic-magnet", name: "Horseshoe magnet", subject: "natural-science" },
  { id: "relic-testtube", name: "Bubbling test tube", subject: "natural-science" },
  { id: "relic-mug", name: "Steaming mug", subject: "food-drink" },
  { id: "relic-spoon", name: "Taster's spoon", subject: "food-drink" },
  { id: "relic-baguette", name: "Fresh baguette", subject: "food-drink" },
  { id: "relic-rockhammer", name: "Geologist's hammer", subject: "earth-space" },
  { id: "relic-planet", name: "Ringed planet", subject: "earth-space" },
  { id: "relic-meteorite", name: "Fallen meteorite", subject: "earth-space" },
  { id: "relic-abacus", name: "Counting abacus", subject: "maths-logic" },
  { id: "relic-setsquare", name: "Drafter's set square", subject: "maths-logic" },
  { id: "relic-die", name: "Lucky die", subject: "maths-logic" },
  { id: "relic-wrench", name: "Tinkerer's wrench", subject: "tech-computing" },
  { id: "relic-lightbulb", name: "Bright-idea bulb", subject: "tech-computing" },
  { id: "relic-cog", name: "Clockwork cog", subject: "tech-computing" },
  { id: "relic-palette", name: "Painter's palette", subject: "arts-craft" },
  { id: "relic-pencil", name: "Sketching pencil", subject: "arts-craft" },
  { id: "relic-claypot", name: "Thrown clay pot", subject: "arts-craft" },
  { id: "relic-flute", name: "Shepherd's flute", subject: "music" },
  { id: "relic-handbell", name: "Brass hand bell", subject: "music" },
  { id: "relic-tambourine", name: "Ribboned tambourine", subject: "music" },
  { id: "relic-torch", name: "Explorer's torch", subject: "history-cultures" },
  { id: "relic-amphora", name: "Ancient amphora", subject: "history-cultures" },
  { id: "relic-woodsword", name: "Wooden practice sword", subject: "history-cultures" },
  { id: "relic-blueprint", name: "Rolled blueprint", subject: "design-building" },
  { id: "relic-toolbox", name: "Builder's toolbox", subject: "design-building" },
  { id: "relic-blocks", name: "Building blocks", subject: "design-building" },
];

export const RELIC_IDS: ReadonlySet<string> = new Set(RELICS.map((r) => r.id));

export const isRelic = (ref: string | null | undefined): boolean => ref != null && RELIC_IDS.has(ref);
