import { describe, expect, it, vi } from "vitest";

import { Citeproc, ManuscriptAssembler, MAIN, mapToRecord, splitFrontmatter, typstPathFor, type AssemblyInput, type WriterRecord } from "../src/index.js";
import { loadFixture, loadLibrary, loadStyles, locales } from "./helpers.js";
import { collectionLinks } from "../src/testing.js";
import { answersFrom } from "../src/links.js";

const styles = loadStyles();
const library = loadLibrary();

function input(records: Map<string, WriterRecord>, main: string, files = new Set<string>()): AssemblyInput {
  return { main, records, links: collectionLinks(new Set(records.keys()), files), filePaths: files, library, styles, locales };
}

function record(path: string, text: string): WriterRecord {
  const { body, frontmatter } = splitFrontmatter(text);
  return { path, body, frontmatter };
}

describe("ManuscriptAssembler", () => {
  it("assembles the fixture paper with no diagnostics", () => {
    const { records, files } = loadFixture("paper");
    const a = new ManuscriptAssembler().assemble(input(records, "paper.md", files));
    expect(a.diagnostics).toEqual([]);
    expect(a.order).toEqual(["paper.md"]);
    expect(a.assets).toEqual(["figures/site.svg"]);
    expect(a.citations.clusters).toBe(20);
    const paper = a.sources.get("/paper.typ") ?? "";
    expect(paper).toContain(`#let md-file = "paper.md"`);
    expect(paper).toContain("#writer-sec-ref(<sec-agamben>, supplement: [Section]); reconstructs");
    expect(paper).toContain('image("/figures/site.svg", width: 60%)');
    // Notes move after punctuation and lose the space before them.
    expect(paper).toMatch(/potentiality not to\.#footnote\[/);
    const main = a.sources.get(MAIN) ?? "";
    expect(main).toContain("#let article(");
    expect(main).toContain("#show: doc => article(");
    expect(main).toContain("title: [Potentiality and the Event");
    expect(main).toContain("#metadata(none)<ref-badiouBeing07>");
  });

  it("maps generated offsets back to the record body", () => {
    const { records, files } = loadFixture("paper");
    const a = new ManuscriptAssembler().assemble(input(records, "paper.md", files));
    const src = a.sources.get("/paper.typ") ?? "";
    const map = a.maps.get("/paper.typ");
    const at = src.indexOf("Melville");
    const body = records.get("paper.md")?.body ?? "";
    expect(map && body.slice(mapToRecord(map, at), mapToRecord(map, at) + 8)).toBe("Melville");
  });

  it("reports missing citekeys, labels and images, with placeholders instead of failing", () => {
    const records = new Map([
      ["doc.md", record("doc.md", "See [@nosuch2020] and @fig-missing.\n\n![Caption](gone.png)\n")],
    ]);
    const a = new ManuscriptAssembler().assemble(input(records, "doc.md"));
    expect(a.diagnostics.map((d) => d.message)).toEqual([
      "No source in the library has the citekey nosuch2020.",
      "Nothing is labelled fig-missing.",
      "Image “gone.png” is missing. Add it to the collection or correct its path.",
    ]);
    const src = a.sources.get("/doc.typ") ?? "";
    expect(src).toContain('#missing("nosuch2020");');
    expect(src).toContain('missing-image("gone.png")');
  });

  it("follows embeds across records, numbering notes and citations across them", () => {
    const records = new Map([
      ["book.md", record("book.md", "---\ntitle: Book\ncsl: chicago-notes-bibliography\n---\n\n![[chapters/one]]\n\n![[two]]\n")],
      ["chapters/one.md", record("chapters/one.md", "# One {#sec-one}\n\nFirst [@badiouBeing07, 10].\n")],
      ["chapters/two.md", record("chapters/two.md", "# Two\n\nAgain [@badiouBeing07, 12], see @sec-one.\n")],
    ]);
    const a = new ManuscriptAssembler().assemble(input(records, "book.md"));
    expect(a.diagnostics).toEqual([]);
    expect(a.order).toEqual(["book.md", "chapters/one.md", "chapters/two.md"]);
    expect(a.sources.get("/book.typ")).toContain('#include "/chapters/one.typ"');
    expect(a.sources.get("/book.typ")).toContain('#include "/chapters/two.typ"');
    // The second citation of the same work is a short note, across records.
    expect(a.debug.citations[1]).toContain("#emph[Being and Event];, 12");
    expect(a.sources.get(typstPathFor("chapters/two.md"))).toContain("#writer-sec-ref(<sec-one>, supplement: [Section]);");
  });

  it("shares each narrative author form between debug and Typst, including empty forms", () => {
    const key = "図Étude";
    const item = { id: key, type: "book", title: "Études", author: [{ family: "García" }] };
    const root = record("m.md", "---\ntitle: [\n---\n# One\n\n@" + key + " argues.\n\n![[part]]");
    const part = record("part.md", "## Two\n\n### Three\n\nMalformed [@;].\n\n" + (`Again @${key}. `).repeat(256));
    const project = { ...input(new Map([[root.path, root], [part.path, part]]), root.path), library: new Map([[key, item]]) };
    const author = vi.spyOn(Citeproc.prototype, "authorOnly").mockImplementation((_key, first) => first ? "FIRST" : "");
    try {
      const result = new ManuscriptAssembler().assemble(project);
      expect(author.mock.calls).toEqual([[key, true], [key, false]]);
      expect(result.debug.citations).toHaveLength(257);
      expect(result.debug.citations[0]).toContain("FIRST#footnote[");
      expect(result.sources.get("/m.typ")).toContain("FIRST#footnote[");
      expect(result.debug.citations.slice(1).every(text => text.startsWith("#footnote["))).toBe(true);
      expect(result.sources.get("/part.typ")).not.toContain("FIRST");
    } finally {
      author.mockRestore();
    }
  });

  it("reads narrative author forms from the current library after editing and clearing the manuscript", () => {
    const key = "佐藤";
    const assembler = new ManuscriptAssembler();
    const build = (body: string, family: string) => {
      const doc = record("m.md", "---\ncsl: apa\n---\n" + body);
      const item = { id: key, type: "book", author: [{ family }], title: "Études" };
      return assembler.assemble({ ...input(new Map([[doc.path, doc]]), doc.path), library: new Map([[key, item]]) });
    };
    const body = `@${key} argues. Again @${key}.`;
    expect(build(body, "García").debug.citations.every(text => text.includes("García"))).toBe(true);
    const updated = build(body, "Müller");
    expect(updated.debug.citations).toHaveLength(2);
    expect(updated.debug.citations.every(text => text.includes("Müller"))).toBe(true);
    expect(updated.sources.get("/m.typ")).not.toContain("García");
    expect(build("", "Müller").debug.citations).toEqual([]);
  });

  it("reports unloaded, missing and cyclic embeds", () => {
    const records = new Map([
      ["a.md", record("a.md", "![[b]]\n\n![[nowhere]]\n\n![[a]]\n")],
    ]);
    const paths = new Set(["a.md", "b.md"]);
    const a = new ManuscriptAssembler().assemble({ ...input(records, "a.md"), links: collectionLinks(paths) });
    expect(a.unloaded).toEqual(["b.md"]);
    expect(a.diagnostics.map((d) => d.message)).toEqual([
      "No record matches the embed ![[nowhere]].",
      "Embedding a.md here would include it inside itself.",
    ]);
  });

  it("embeds what the collection says each link leads to (spec 08)", () => {
    const paths = ["book/main.md", "book/a.md", "a.md", "book/sub/b.md", "sub/b.md", "c.md"];
    const records = new Map(paths.map((path) => [path, record(path, `Text of ${path}.\n`)]));
    records.set("book/main.md", record("book/main.md", "![[a]]\n\n![[sub/b]]\n\n![[./sub/b]]\n\n![[../c]]\n\n![[../../d]]\n"));
    const a = new ManuscriptAssembler().assemble({ ...input(records, "book/main.md"), links: collectionLinks(paths) });
    // A name finds its own folder's record first; a path with a slash is read from the root; ./ and ../ from the folder.
    expect(a.order).toEqual(["book/main.md", "book/a.md", "sub/b.md", "book/sub/b.md", "c.md"]);
    // A link that leaves the collection names nothing.
    expect(a.diagnostics.map((d) => d.message)).toEqual(["No record matches the embed ![[../../d]]."]);
  });

  it("waits for the collection's answer before embedding, and says nothing meanwhile", () => {
    const records = new Map([["a.md", record("a.md", "![[b]]\n\n![](plot.png)\n")], ["b.md", record("b.md", "B.\n")]]);
    const a = new ManuscriptAssembler().assemble({ ...input(records, "a.md"), links: answersFrom([]) });
    expect(a.order).toEqual(["a.md"]);
    expect(a.diagnostics).toEqual([]);
    expect(a.unanswered).toEqual(new Map([["a.md", new Set(["[[b]]", "[](plot.png)"])]]));
  });

  it("warns about an image path written from the collection root, and still shows it", () => {
    const records = new Map([["book/main.md", record("book/main.md", "![Plot](figures/plot.png)\n\n![Here](here.png)\n")]]);
    const files = new Set(["figures/plot.png", "book/here.png"]);
    const a = new ManuscriptAssembler().assemble(input(records, "book/main.md", files));
    expect(a.assets).toEqual(["figures/plot.png", "book/here.png"]);
    expect(a.diagnostics).toEqual([expect.objectContaining({
      record: "book/main.md", severity: "warning", copy: { code: "image-root-relative", values: ["figures/plot.png", "/figures/plot.png"] },
      rewrite: { text: "figures/plot.png", replacement: "/figures/plot.png" },
    })]);
  });

  it("inspects export dependencies and warnings without rendering Typst", () => {
    const records = new Map([
      ["book.md", record("book.md", "# Book {#sec-book}\n\n![[chapter]]\n\n![[unloaded]]\n\nSee [@sec-book; @badiouBeing07] and [@unknown].\n")],
      ["chapter.md", record("chapter.md", "![Available](a.png)\n\nFootnote.[^note]\n\n[^note]: ![Missing](b.png)\n")],
    ]);
    const project = { ...input(records, "book.md", new Set(["a.png"])), links: collectionLinks(new Set([...records.keys(), "unloaded.md"]), new Set(["a.png"])) };
    const assembler = new ManuscriptAssembler();
    const { meta, order, unloaded, unanswered, assets, diagnostics } = assembler.assemble(project);
    expect(assembler.inspect(project)).toEqual({ meta, order, unloaded, unanswered, assets, diagnostics });
    expect(unloaded).toEqual(["unloaded.md"]);
    expect(assets).toEqual(["a.png"]);
    expect(diagnostics.map(d => d.copy?.code)).toEqual(["citation-mixed", "citekey-missing", "image-missing"]);
  });

  it("falls back from unknown styles and templates with a warning", () => {
    const records = new Map([["m.md", record("m.md", "---\ncsl: made-up\ntemplate: poster\n---\nText.\n")]]);
    const a = new ManuscriptAssembler().assemble(input(records, "m.md"));
    expect(a.meta.style).toBe("chicago-notes-bibliography");
    expect(a.meta.template).toBe("article");
    expect(a.diagnostics.map((d) => d.severity)).toEqual(["warning", "warning"]);
    expect(a.diagnostics.map((d) => d.field)).toEqual(["template", "csl"]);
  });

  it("formats citations in the manuscript's language, and sets it for Typst", () => {
    const body = "A [@agambenBartleby99].\n";
    const us = new ManuscriptAssembler().assemble(input(new Map([["m.md", record("m.md", `---\ncsl: chicago-notes-bibliography\n---\n${body}`)]]), "m.md"));
    const gb = new ManuscriptAssembler().assemble(input(new Map([["m.md", record("m.md", `---\ncsl: chicago-notes-bibliography\nlang: en-GB\n---\n${body}`)]]), "m.md"));
    expect(us.meta.locale).toBe("en-US");
    expect(gb.meta.locale).toBe("en-GB");
    expect(us.debug.citations[0]).toContain("“");
    expect(gb.debug.citations[0]).toContain("‘");
    expect(gb.sources.get(MAIN)).toContain('#set text(lang: "en", region: "gb")');
    const unknown = new ManuscriptAssembler().assemble(input(new Map([["m.md", record("m.md", "---\nlang: tlh\n---\nText.\n")]]), "m.md"));
    expect(unknown.meta.locale).toBe("en-US");
    expect(unknown.diagnostics.map((d) => d.field)).toEqual(["lang"]);
  });

  it("uses a style and a template from the collection once they are loaded", () => {
    const records = new Map([["papers/m.md", record("papers/m.md", "---\ncsl: ../styles/house.csl\ntemplate: house.typ\n---\nA [@agambenBartleby99].\n")]]);
    const files = new Set(["styles/house.csl", "templates/house.typ"]);
    const assembler = new ManuscriptAssembler();
    const loading = assembler.assemble(input(records, "papers/m.md", files));
    expect(loading.diagnostics).toEqual([]);
    expect(loading.assets).toEqual(["templates/house.typ", "styles/house.csl"]);
    expect(loading.meta.style).toBe("chicago-notes-bibliography");
    const texts = new Map([
      ["styles/house.csl", styles.get("apa") ?? ""],
      ["templates/house.typ", "#let template(title: none, subtitle: none, authors: (), abstract: none, date: none, body) = body\n"],
    ]);
    const loaded = assembler.assemble({ ...input(records, "papers/m.md", files), texts });
    expect(loaded.meta.style).toBe("styles/house.csl");
    expect(loaded.meta.template).toBe("templates/house.typ");
    expect(loaded.debug.citations[0]).toMatch(/\(Agamben, 1999\)/);
    const main = loaded.sources.get(MAIN) ?? "";
    expect(main).toContain('#import "/templates/house.typ": template as writer-template');
    expect(main).toContain("#show: writer-template.with(");
    expect(loaded.assets).toContain("templates/house.typ");
    const missing = assembler.assemble(input(new Map([["m.md", record("m.md", "---\ncsl: nowhere.csl\n---\nText.\n")]]), "m.md"));
    expect(missing.diagnostics.map((d) => [d.field, d.message])).toEqual([["csl", "No file in the collection matches the citation style nowhere.csl."]]);
  });

  it("says which setting each line of the main file holds", () => {
    const records = new Map([["m.md", record("m.md", "---\ntitle: T\ndate: 2026\n---\nText.\n")]]);
    const a = new ManuscriptAssembler().assemble(input(records, "m.md"));
    const lines = (a.sources.get(MAIN) ?? "").split("\n");
    const fieldOf = (needle: string) => a.mainFields.get(lines.findIndex((l) => l.includes(needle)));
    expect(fieldOf("title: [T]")).toBe("title");
    expect(fieldOf("date: [2026]")).toBe("date");
    expect(fieldOf("#show: doc => article(")).toBe("template");
    expect(fieldOf("#let article(")).toBe("template");
    expect(fieldOf("#set page(")).toBe("template");
  });

  it("maps every generated bibliography line to csl, through the closing line", () => {
    const items = Array.from({ length: 256 }, (_, i) => ({
      id: `García${i}`, type: "book", title: `Étude 図 ${i}`,
    }));
    const body = ["# Présentation", "## Détails", "### Sources", "Malformed [@;].",
      ...items.map(item => `Cited [@${item.id}].`)].join("\n\n");
    const doc = record("m.md", "---\ncsl: ieee\ntitle: Études\n---\n" + body);
    const result = new ManuscriptAssembler().assemble({
      ...input(new Map([[doc.path, doc]]), doc.path), library: new Map(items.map(item => [item.id, item])),
    });
    const lines = result.sources.get(MAIN)!.split("\n");
    const start = lines.findIndex(line => line.startsWith("#bibliography-list("));
    const end = lines.indexOf("))", start);
    expect(start).toBeGreaterThan(0);
    expect(end - start).toBe(items.length + 1);
    expect([...result.mainFields].filter(([, field]) => field === "csl").map(([line]) => line))
      .toEqual(Array.from({ length: end - start + 1 }, (_, i) => start + i));
    expect(result.mainFields.get(lines.indexOf("  title: [Études],"))).toBe("title");
  });

  it("keeps field offsets when malformed metadata and empty content generate no bibliography", () => {
    const doc = record("m.md", "---\ntitle: [\n---\n");
    const result = new ManuscriptAssembler().assemble(input(new Map([[doc.path, doc]]), doc.path));
    const lines = result.sources.get(MAIN)!.split("\n");
    const fields = [...result.mainFields].map(([line, field]) => [lines[line], field]);
    expect(fields).toContainEqual(['#set text(lang: "en", region: "us")', "lang"]);
    expect(fields).toContainEqual(["#show: doc => article(", "template"]);
    expect(fields).toContainEqual(['  lang: "en",', "lang"]);
    expect(fields.filter(([, field]) => field !== "template" && field !== "lang")).toEqual([]);
    // Every line of the layout belongs to the template, up to Writer's own rules.
    const rules = lines.indexOf("#show: writer-document.with(");
    expect([...result.mainFields.keys()].every((line) => line < rules)).toBe(true);
  });

  it("updates the generated main file as metadata, citations and the main path change", () => {
    const assembler = new ManuscriptAssembler();
    const build = (path: string, title: string, body: string) => {
      const doc = { path, body, frontmatter: { title, csl: "ieee" } };
      return assembler.assemble(input(new Map([[path, doc]]), path));
    };
    const first = build("a.md", "Études", "[@badiouBeing07]");
    const warm = build("a.md", "Études", "An edit. [@badiouBeing07]");
    expect(warm.sources.get(MAIN)).toBe(first.sources.get(MAIN));
    expect(warm.mainFields).toEqual(first.mainFields);
    expect(warm.mainFields).not.toBe(first.mainFields);
    expect(warm.mainFields).toBeInstanceOf(Map);
    if (warm.mainFields instanceof Map) warm.mainFields.clear();
    expect(build("a.md", "Études", "[@badiouBeing07]").mainFields).toEqual(first.mainFields);
    expect(build("a.md", "図", "[@badiouBeing07]").sources.get(MAIN)).toContain("title: [図]");
    const changed = build("a.md", "図", "[@agambenBartleby99]").sources.get(MAIN);
    expect(changed).toContain("<ref-agambenBartleby99>");
    expect(changed).not.toContain("<ref-badiouBeing07>");
    expect(build("b.md", "図", "[@agambenBartleby99]").sources.get(MAIN)).toContain('#include "/b.typ"');
    expect(build("b.md", "図", "").sources.get(MAIN)).not.toContain("#bibliography-list");
  });

  it("refreshes the generated bibliography after an in-place edit to a cited item", () => {
    const assembler = new ManuscriptAssembler();
    const main = "doc.md";
    const key = "badiouBeing07";
    const item = { ...library.get(key)!, title: "Original Title" };
    const records = new Map([[main, record(main, `[@${key}]`)]]);
    const assembly = { ...input(records, main), library: new Map([[key, item]]) };

    expect(assembler.assemble(assembly).sources.get(MAIN)).toContain("Original Title");

    item.title = "Updated Title";
    const updated = assembler.assemble(assembly).sources.get(MAIN);
    expect(updated).toContain("Updated Title");
    expect(updated).not.toContain("Original Title");
  });

  it("keeps raw Typst block spans correct after substitution", () => {
    const records = new Map([
      ["r.md", record("r.md", "Cite [@badiouBeing07] first.\n\n```{=typst}\n#pagebreak()\n```\n")],
    ]);
    const a = new ManuscriptAssembler().assemble(input(records, "r.md"));
    const src = a.sources.get("/r.typ") ?? "";
    const [block] = a.rawBlocks.get("/r.typ") ?? [];
    expect(block && src.slice(block[0], block[1])).toBe("#pagebreak()");
  });
});
