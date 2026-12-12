/**
 * Rung bodies for agents. The web splits a body on [[visual:…]] /
 * [[image:…]] markers and draws SVG (components/atlas/RungBody); an agent
 * gets the same content as text it can read aloud or show: a side-by-side
 * becomes a markdown table, a diagram a list of arrows, a geomap a list of
 * places, an image its caption and attribution. Same rule as the web: a
 * marker with no matching stored visual or verified image renders nothing,
 * and a malformed visual is dropped, never fatal.
 */
import { segmentBody, VisualSchema, type Visual } from "../visuals";
import type { ImageRow } from "../rungs";

/** Safe inside a markdown table cell: backslashes first, then pipes, no newlines. */
export const cell = (s: string) =>
  s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

const footer = (v: Visual): string[] => (v.caption ? [`_${v.caption}_`] : []);

export const renderVisualText = (v: Visual): string => {
  switch (v.kind) {
    case "sidebyside": {
      const labels = v.row_labels ?? null;
      const rowCount = Math.max(...v.columns.map((c) => c.rows.length));
      const header = [...(labels ? [""] : []), ...v.columns.map((c) => cell(c.header))];
      const lines = [
        `**${v.title}** (model-drawn side-by-side)`,
        "",
        `| ${header.join(" | ")} |`,
        `| ${header.map(() => "---").join(" | ")} |`,
      ];
      for (let i = 0; i < rowCount; i += 1) {
        const row = [
          ...(labels ? [cell(labels[i] ?? "")] : []),
          ...v.columns.map((c) => cell(c.rows[i] ?? "")),
        ];
        lines.push(`| ${row.join(" | ")} |`);
      }
      return [...lines, ...footer(v)].join("\n");
    }
    case "diagram": {
      const label = new Map(v.nodes.map((n) => [n.id, n.label]));
      return [
        `**${v.title}** (model-drawn diagram)`,
        ...v.edges.map(
          (e) =>
            `- ${label.get(e.from) ?? e.from} → ${label.get(e.to) ?? e.to}${e.label ? ` (${e.label})` : ""}`,
        ),
        ...footer(v),
      ].join("\n");
    }
    case "geomap":
      return [
        `**${v.title}** (model-drawn map)`,
        ...v.places.map((p) => `- ${p.label} (${p.lat.toFixed(1)}, ${p.lon.toFixed(1)})`),
        ...footer(v),
      ].join("\n");
  }
};

/** Attribution as Commons asks for it: artist · license · source. */
export const imageCredit = (img: Pick<ImageRow, "author" | "license">): string =>
  [img.author, img.license, "Wikimedia Commons"].filter(Boolean).join(" · ");

export const renderImageText = (img: ImageRow): string =>
  [
    `![${cell(img.caption ?? "Image")}](${img.thumbUrl ?? img.url ?? ""})`,
    `_${img.caption ?? ""}${img.caption ? " — " : ""}${imageCredit(img)}${img.descUrl ? ` (${img.descUrl})` : ""}_`,
  ].join("\n");

/** Stored visuals JSON → the well-formed visuals by slug (malformed entries dropped). */
export const parseVisuals = (raw: string | null | undefined): Map<string, Visual> => {
  const out = new Map<string, Visual>();
  if (!raw) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!Array.isArray(parsed)) return out;
  for (const item of parsed) {
    const v = VisualSchema.safeParse(item);
    if (v.success) out.set(v.data.slug, v.data);
  }
  return out;
};

export const renderRungForAgent = (
  bodyMd: string,
  visualsJson: string | null | undefined,
  images: readonly ImageRow[],
): string => {
  const visuals = parseVisuals(visualsJson);
  const imagesBySlug = new Map(images.map((i) => [i.slug, i]));
  const parts: string[] = [];
  for (const seg of segmentBody(bodyMd)) {
    if (seg.type === "md") parts.push(seg.md);
    else if (seg.type === "visual") {
      const v = visuals.get(seg.slug);
      if (v) parts.push(renderVisualText(v));
    } else {
      const img = imagesBySlug.get(seg.slug);
      if (img) parts.push(renderImageText(img));
    }
  }
  return parts.join("\n\n");
};
