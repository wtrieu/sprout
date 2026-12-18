import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RENDERED_SPRITE_STYLE } from "../spriteStyle";
import { LOOT } from "./loot";
import { RELICS, RELIC_SUBJECTS, isRelic } from "./relics";

const manifest = JSON.parse(
  fs.readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      `../../../../public/sprite/${RENDERED_SPRITE_STYLE}/manifest.json`,
    ),
    "utf8",
  ),
) as { parts: Array<{ id: string; slot: string; grantedBy: string | null; animations: string[] }> };

describe("relic catalogue", () => {
  it("holds three relics per subject, ids unique", () => {
    expect(new Set(RELICS.map((r) => r.id)).size).toBe(30);
    for (const s of RELIC_SUBJECTS) expect(RELICS.filter((r) => r.subject === s)).toHaveLength(3);
  });

  it("every relic is an animated loot item part in the rendered manifest, and vice versa", () => {
    for (const r of RELICS) {
      const part = manifest.parts.find((p) => p.id === r.id);
      expect(part, `${r.id} missing from the manifest`).toBeDefined();
      expect(part).toMatchObject({ slot: "item", grantedBy: "loot", animations: ["idle", "celebrate"] });
    }
    const relicParts = manifest.parts.filter((p) => p.id.startsWith("relic-")).map((p) => p.id);
    expect(relicParts.sort()).toEqual(RELICS.map((r) => r.id).sort());
  });

  it("every relic is in the loot pool as a sprite part", () => {
    for (const r of RELICS) expect(LOOT.cosmetics).toContainEqual({ kind: "sprite_part", ref: r.id });
  });

  it("names are hand-written and unique", () => {
    expect(new Set(RELICS.map((r) => r.name)).size).toBe(RELICS.length);
    for (const r of RELICS) expect(r.name.toLowerCase()).not.toBe(r.id.replace(/-/g, " "));
    expect(isRelic("relic-mug")).toBe(true);
    expect(isRelic("item-staff")).toBe(false);
    expect(isRelic(null)).toBe(false);
  });
});
