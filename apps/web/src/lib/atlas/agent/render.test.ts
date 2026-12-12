import { describe, expect, it } from "vitest";
import type { ImageRow } from "../rungs";
import { cell, parseVisuals, renderRungForAgent, renderVisualText } from "./render";

const image = (over: Partial<ImageRow> = {}): ImageRow => ({
  id: 1,
  nodeId: 1,
  slug: "bust",
  query: "bust of Zeno",
  caption: "A Roman copy of a bust of Zeno",
  why: null,
  status: "verified",
  fileTitle: "File:Zeno.jpg",
  verifiedVia: "article_media",
  url: "https://upload.example/zeno.jpg",
  thumbUrl: "https://upload.example/640px-zeno.jpg",
  descUrl: "https://commons.example/wiki/File:Zeno.jpg",
  author: "Paolo Monti",
  license: "CC BY-SA 4.0",
  width: 800,
  height: 1000,
  rejectReason: null,
  proposedBy: "onepager",
  position: 0,
  createdAt: new Date(0),
  ...over,
});

const sidebyside = {
  slug: "rivals",
  kind: "sidebyside",
  title: "Stoics vs Epicureans",
  caption: "Two answers to a good life",
  columns: [
    { header: "Stoics", rows: ["Virtue is enough", "Accept fate"] },
    { header: "Epicureans", rows: ["Pleasure, wisely", "Avoid pain | fear"] },
  ],
  row_labels: ["Goal", "Attitude"],
};

describe("renderVisualText", () => {
  it("renders a side-by-side as a labeled markdown table, escaping pipes", () => {
    const out = renderVisualText(parseVisuals(JSON.stringify([sidebyside])).get("rivals")!);
    expect(out).toContain("(model-drawn side-by-side)");
    expect(out).toContain("|  | Stoics | Epicureans |");
    expect(out).toContain("| Goal | Virtue is enough | Pleasure, wisely |");
    expect(out).toContain("Avoid pain \\| fear");
    expect(out).toContain("_Two answers to a good life_");
  });

  it("renders a diagram as arrows with labels", () => {
    const v = parseVisuals(
      JSON.stringify([
        {
          slug: "school",
          kind: "diagram",
          title: "Who taught whom",
          nodes: [
            { id: "s", label: "Socrates" },
            { id: "p", label: "Plato" },
          ],
          edges: [{ from: "s", to: "p", label: "taught" }],
        },
      ]),
    ).get("school")!;
    expect(renderVisualText(v)).toContain("- Socrates → Plato (taught)");
  });

  it("renders a geomap as a list of places", () => {
    const v = parseVisuals(
      JSON.stringify([
        { slug: "where", kind: "geomap", title: "Where", places: [{ label: "Athens", lat: 37.98, lon: 23.72 }] },
      ]),
    ).get("where")!;
    expect(renderVisualText(v)).toContain("- Athens (38.0, 23.7)");
  });
});

describe("renderRungForAgent", () => {
  const body = "### Intro\nSome text.\n[[visual:rivals]]\nMore.\n[[image:bust]]\n[[visual:ghost]]\n[[image:gone]]";

  it("interleaves text, visuals and images, dropping markers without a match", () => {
    const out = renderRungForAgent(body, JSON.stringify([sidebyside]), [image()]);
    expect(out).toContain("### Intro\nSome text.");
    expect(out).toContain("Stoics vs Epicureans");
    expect(out).toContain("![A Roman copy of a bust of Zeno](https://upload.example/640px-zeno.jpg)");
    expect(out).toContain("Paolo Monti · CC BY-SA 4.0 · Wikimedia Commons");
    expect(out).not.toContain("[[");
  });

  it("survives malformed visuals JSON and drops invalid entries", () => {
    expect(renderRungForAgent(body, "{not json", [])).not.toContain("[[");
    const bad = JSON.stringify([{ slug: "rivals", kind: "sidebyside", title: "x" }]);
    expect(parseVisuals(bad).size).toBe(0);
    expect(parseVisuals(JSON.stringify({ slug: "x" })).size).toBe(0);
  });
});

describe("cell", () => {
  it("escapes backslashes before pipes, so a trailing backslash can't unescape a pipe", () => {
    expect(cell("a|b")).toBe("a\\|b");
    expect(cell("a\\|b")).toBe("a\\\\\\|b");
    expect(cell("ends\\")).toBe("ends\\\\");
    expect(cell("two\nlines\r\nhere")).toBe("two lines here");
  });
});
