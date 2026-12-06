import { describe, expect, it } from "vitest";

import { annotationFromBody, blockQuotation, embeddedQuotation, LinkLookup, ManuscriptAssembler, mapToRecord, materialize, splitFrontmatter, typstPathFor, type WriterRecord } from "../src/index.js";
import { loadLibrary, loadStyles, locales } from "./helpers.js";
import { collectionLinks } from "../src/testing.js";

const record = (path: string, text: string): WriterRecord => ({ path, ...splitFrontmatter(text) });

const annotation = record(
  "annotations/being-1.md",
  "---\ntype: reader-annotation\nsource: \"[[sources/badiou-being|Being and Event]]\"\nlocator:\n  label: p. 178\n---\n\n> The event is *supernumerary*.\n>\n> It belongs to the situation.\n\nMy private note about this.\n",
);
const sourceKeys = new Map([["sources/badiou-being.md", "badiouBeing07"]]);
const links = new LinkLookup(collectionLinks(["sources/badiou-being.md", "annotations/being-1.md"]));

// Reader's annotationBodyText cases. Keep both sides of the split in sync.
it.each([
  ["> A corrected quotation\n> across two lines.\n>\n> A second paragraph.\n\nMy note.", "A corrected quotation\nacross two lines.\n\nA second paragraph.", "My note."],
  ["> Primary quote.\n\nA comparison:\n\n> Secondary quote.", "Primary quote.", "A comparison:\n\n> Secondary quote."],
  ["```md\n> example\n```\n\nCommentary only.", null, "```md\n> example\n```\n\nCommentary only."],
  ["> First line\ncontinued line\n\nCommentary.", "First line\ncontinued line", "Commentary."],
  ["~~~~md\n~~~\n> example\n~~~~\n  >\tPassage\r\ncontinued\r\n# Heading", "Passage\ncontinued", "~~~~md\n~~~\n> example\n~~~~\n# Heading"],
  ["Notes only.\r\nSecond line.", null, "Notes only.\r\nSecond line."],
] as const)("splits an authored body like Reader (%#)", (body, quote, note) => {
  expect(annotationFromBody("a.md", "s.md", undefined, body)).toMatchObject({ quote, note });
});

describe("embeddedQuotation", () => {
  it("quotes an annotation as a block quote, cited from its source and locator, without its note", () => {
    expect(embeddedQuotation(annotation, sourceKeys, links)).toEqual({
      markdown: "> The event is *supernumerary*.\n>\n> It belongs to the situation. [@badiouBeing07, p. 178]",
      key: "badiouBeing07",
    });
  });

  it("finds the source by its file name, as a wikilink would", () => {
    const short = record("a.md", "---\nsource: \"[[badiou-being]]\"\n---\n\n> Quoted.\n");
    expect(embeddedQuotation(short, sourceKeys, links).key).toBe("badiouBeing07");
  });

  it("warns when the source is not in the library, and quotes it uncited", () => {
    expect(embeddedQuotation(annotation, new Map(), links)).toEqual({
      markdown: blockQuotation(null, { quote: "The event is *supernumerary*.\n\nIt belongs to the situation." }),
      problem: { severity: "warning", metadata: "library", message: "No source in the library matches [[sources/badiou-being]], so the quotation from annotations/being-1.md is not cited.", copy: { code: "annotation-uncited", values: ["[[sources/badiou-being]]", "annotations/being-1.md"] } },
    });
  });

  it("waits for the collection to answer where the source link leads", () => {
    const unanswered = new LinkLookup(new Map());
    expect(embeddedQuotation(annotation, sourceKeys, unanswered)).toEqual({ markdown: blockQuotation(null, { quote: "The event is *supernumerary*.\n\nIt belongs to the situation.", locator: "p. 178" }) });
    expect(unanswered.pending).toEqual(new Map([["annotations/being-1.md", new Set(["[[sources/badiou-being]]"])]]));
  });

  it("has nothing to embed from a note without a quotation", () => {
    const note = record("n.md", "---\nsource: \"[[sources/badiou-being]]\"\n---\n\nJust a note.\n");
    expect(embeddedQuotation(note, sourceKeys, links)).toMatchObject({ markdown: "", problem: { severity: "error" } });
  });
});

describe("embedding an annotation", () => {
  const records = new Map([
    ["doc.md", record("doc.md", "Before.\n\n![[annotations/being-1]]\n\nAfter [@badiouBeing07, 180].\n")],
    ["annotations/being-1.md", annotation],
  ]);
  const base = { main: "doc.md", records, links: collectionLinks(new Set([...records.keys(), "sources/badiou-being.md"]), new Set<string>()), filePaths: new Set<string>(), library: loadLibrary(), styles: loadStyles(), sourceKeys };

  it("includes the quotation, cited in document order, mapped to the embed", () => {
    const a = new ManuscriptAssembler().assemble({ ...base, locales });
    expect(a.diagnostics).toEqual([]);
    expect(a.order).toEqual(["doc.md"]);
    const quoted = a.sources.get(typstPathFor("annotations/being-1.md")) ?? "";
    expect(quoted).toContain("supernumerary");
    expect(quoted).not.toContain("private note");
    expect(quoted).toContain(`#let md-file = "doc.md"`);
    expect(a.debug.citations).toHaveLength(2);
    const map = a.maps.get(typstPathFor("annotations/being-1.md"));
    const embedAt = (records.get("doc.md")?.body ?? "").indexOf("![[");
    expect(map?.record).toBe("doc.md");
    expect(map && mapToRecord(map, quoted.indexOf("supernumerary"))).toBe(embedAt);
  });

  it("reports an annotation's problem on the embed", () => {
    const a = new ManuscriptAssembler().assemble({ ...base, locales, sourceKeys: new Map() });
    const embedAt = (records.get("doc.md")?.body ?? "").indexOf("![[");
    expect(a.diagnostics).toEqual([expect.objectContaining({ record: "doc.md", from: embedAt, severity: "warning" })]);
  });

  it("treats a record the collection lists as an annotation as one, whatever its type", () => {
    const untyped = record("annotations/being-1.md", annotation.body);
    const a = new ManuscriptAssembler().assemble({
      ...base,
      locales,
      records: new Map([...records, ["annotations/being-1.md", { ...untyped, frontmatter: { source: "[[sources/badiou-being]]" } }]]),
      annotationPaths: new Set(["annotations/being-1.md"]),
    });
    expect(a.sources.get(typstPathFor("annotations/being-1.md"))).not.toContain("private note");
  });

  it("materialises the quotation and cites its source", () => {
    const out = materialize(base);
    expect(out.problems).toEqual([]);
    expect(out.markdown).toContain("> It belongs to the situation. [@badiouBeing07, p. 178]");
    expect(out.markdown).not.toContain("private note");
    expect(out.references.map((r) => r.id)).toContain("badiouBeing07");
  });
});
