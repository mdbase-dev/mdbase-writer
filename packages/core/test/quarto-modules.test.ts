// The pieces Writer's Quarto compatibility is built from: the Pandoc
// template language, layouts as extensions, dates, bibliography files,
// settings and the Quarto vocabulary.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  BUNDLED_LAYOUT_NAMES,
  Citeproc,
  collectionLayouts,
  conditionalVisibility,
  crossrefOptions,
  extensionCandidates,
  formatDate,
  formatLayoutName,
  formatOptions,
  kindPrefix,
  LAYOUT_ORDER,
  layoutStyle,
  manuscriptMeta,
  mergeOptions,
  nocite,
  normalizeAuthors,
  parseAttributes,
  parseBibliography,
  parseBibtex,
  parseExtension,
  quartoTerm,
  refKindOf,
  renderTemplate,
  shortcode,
  STYLES,
  TemplateError,
  withBibliographies,
} from "../src/index.js";
import { loadLibrary, loadStyles, locales } from "./helpers.js";

describe("Pandoc templates", () => {
  const render = (src: string, variables: Record<string, unknown>, partials: Record<string, string> = {}) =>
    renderTemplate(src, { variables: variables as never, partial: (name) => partials[name] });

  it("substitutes variables and fields, and drops a directive alone on its line", () => {
    expect(render("$title$ by $author.name$", { title: "T", author: { name: "Ada" } })).toBe("T by Ada");
    expect(render("a\n$if(x)$\nb\n$endif$\nc", { x: true })).toBe("a\nb\nc");
    expect(render("a\n$if(x)$\nb\n$endif$\nc", {})).toBe("a\nc");
    expect(render("$$5", {})).toBe("$5");
    // A comment runs to the end of its line, line break included (as in Pandoc).
    expect(render("x$-- a comment\ny", {})).toBe("xy");
  });

  it("runs conditionals, loops with separators, and pipes", () => {
    expect(render("$if(a)$A$elseif(b)$B$else$C$endif$", { b: "yes" })).toBe("B");
    expect(render("$for(xs)$$xs$$sep$, $endfor$", { xs: ["a", "b", "c"] })).toBe("a, b, c");
    expect(render("$for(authors)$$it.name$$sep$; $endfor$", { authors: [{ name: "A" }, { name: "B" }] })).toBe("A; B");
    expect(render("$xs/first$ $xs/last$ $xs/length$ $s/uppercase$", { xs: ["a", "b"], s: "hi" })).toBe("a b 2 HI");
    expect(render("$for(m/pairs)$$it.key$=$it.value$$sep$,$endfor$", { m: { x: "1", y: "2" } })).toBe("x=1,y=2");
  });

  it("brings in partials, applied to lists", () => {
    expect(render("<$p()$>", {}, { p: "partial" })).toBe("<partial>");
    expect(render("$names:item()[, ]$", { names: ["a", "b"] }, { item: "[$it$]" })).toBe("[a], [b]");
  });

  it("reports what it cannot read", () => {
    expect(() => render("$if(x)$ never closed", {})).toThrow(TemplateError);
  });
});

describe("layouts as Quarto extensions", () => {
  const manifest = "title: Mine\ncontributes:\n  formats:\n    typst:\n      papersize: a5\n      template-partials:\n        - typst-template.typ\n        - typst-show.typ\n";

  it("reads a Typst format extension's defaults and partials", () => {
    expect(parseExtension(manifest)).toMatchObject({ partials: ["typst-template.typ", "typst-show.typ"], defaults: { papersize: "a5" } });
    expect(parseExtension("contributes:\n  formats:\n    html: default\n")).toBeUndefined();
  });

  it("finds extensions beside the manuscript or above it, nearest first", () => {
    const files = ["papers/_extensions/mine/_extension.yml", "_extensions/acme/mine/_extension.yml", "other/_extensions/mine/_extension.yml", "_extensions/theirs/_extension.yml"];
    expect(extensionCandidates("mine", "papers/one.md", files)).toEqual(["papers/_extensions/mine/_extension.yml", "_extensions/acme/mine/_extension.yml"]);
    expect(collectionLayouts("papers/one.md", files)).toEqual(["mine", "theirs"]);
    expect(collectionLayouts("one.md", [...files, "_extensions/writer-thesis/_extension.yml", "_extensions/article/_extension.yml"])).toEqual(["mine", "theirs", "writer-thesis"]);
  });

  it("reads the layout and options from Quarto's format", () => {
    expect(formatLayoutName("mine-typst")).toBe("mine");
    expect(formatLayoutName({ "writer-thesis-typst": { toc: true } })).toBe("thesis");
    expect(formatLayoutName("writer-mine-typst")).toBe("writer-mine");
    expect(formatLayoutName("typst")).toBeUndefined();
    expect(formatOptions({ html: { toc: false }, typst: { toc: true } })).toEqual({ toc: true });
  });

  it("offers every bundled layout, each with the citation style it implies", () => {
    expect([...LAYOUT_ORDER].sort()).toEqual([...BUNDLED_LAYOUT_NAMES].sort());
    expect(layoutStyle("ieee")).toBe("ieee");
    expect(layoutStyle("apa")).toBe("apa");
    expect(layoutStyle("article")).toBeUndefined();
    for (const name of LAYOUT_ORDER) {
      const style = layoutStyle(name);
      if (style) expect(STYLES.map((s) => s.id as string)).toContain(style);
    }
  });

  it("layers settings as Quarto does: maps merge, the rest is replaced", () => {
    expect(mergeOptions({ crossref: { chapters: true }, toc: true, list: [1] }, { crossref: { "fig-prefix": "Fig." }, list: [2] }, { toc: false }))
      .toEqual({ crossref: { chapters: true, "fig-prefix": "Fig." }, toc: false, list: [2] });
  });
});

describe("dates", () => {
  const now = new Date(Date.UTC(2026, 10, 30, 12));
  it("writes dates as Quarto does", () => {
    expect(formatDate("2026-09-27", "long", "en-US", now)).toBe("September 27, 2026");
    expect(formatDate("2026-09-27", "iso", "en-US", now)).toBe("2026-09-27");
    expect(formatDate("2026-09-27", "D MMMM YYYY", "en-GB", now)).toBe("27 September 2026");
    expect(formatDate("today", undefined, "en-US", now)).toBe("2026-11-30");
    expect(formatDate("Spring 2026", "long", "en-US", now)).toBe("Spring 2026");
  });
});

describe("bibliography files", () => {
  it("reads BibTeX entries as CSL items", () => {
    const { items, problems } = parseBibtex(`@string{ucp = "University of Chicago Press"}
@book{arendt58,
  author = {Arendt, Hannah and van der Berg, Jan and {World Health Organization}},
  title = {The {Human} Condition: \\'Etude},
  publisher = ucp # " Ltd",
  year = 1958, month = oct,
  doi = {10.1/x}
}
@article{noyear, title = {Na\\"ive}, journal = {J}, pages = {1--10}}
`);
    expect(problems).toEqual([]);
    expect(items[0]).toMatchObject({
      id: "arendt58",
      type: "book",
      // Braces protect case from a style's title casing, as in Pandoc.
      title: 'The <span class="nocase">Human</span> Condition: Étude',
      publisher: "University of Chicago Press Ltd",
      author: [{ family: "Arendt", given: "Hannah" }, { family: "Berg", given: "Jan", "non-dropping-particle": "van der" }, { literal: "World Health Organization" }],
      issued: { "date-parts": [[1958, 10]] },
      DOI: "10.1/x",
    });
    expect(items[1]).toMatchObject({ id: "noyear", type: "article-journal", title: "Naïve", "container-title": "J", page: "1–10" });
  });

  it("reads CSL-JSON and CSL-YAML, and merges files over the library", () => {
    expect(parseBibliography("a.json", '[{"id":"x","type":"book","title":"X"}]').items).toEqual([{ id: "x", type: "book", title: "X" }]);
    expect(parseBibliography("a.yaml", "references:\n  - id: y\n    type: book\n").items).toEqual([{ id: "y", type: "book" }]);
    expect(parseBibliography("a.json", "not json").problems.length).toBe(1);
    const merged = withBibliographies(new Map([["x", { id: "x", type: "book", title: "Old" }]]), ["a.json"], new Map([["a.json", '[{"id":"x","type":"book","title":"New"}]']]));
    expect(merged.get("x")?.["title"]).toBe("New");
  });

  it("disambiguates citations against uncited (nocite) items as Pandoc does", () => {
    const styles = loadStyles();
    const library = loadLibrary();
    const citeproc = new Citeproc(styles.get("apa") ?? "", locales, library);
    const result = citeproc.process([{ items: [{ key: "agambenPotentialities99", prefix: "", suffix: "", suppressAuthor: false }], noteIndex: 0 }], { uncited: ["agambenBartleby99"] });
    expect(result.strings[0]).toContain("1999b");
    expect(result.bibliography.entries.map((e) => e.body).join("\n")).toContain("1999a");
  });
});

describe("Quarto vocabulary", () => {
  it("knows label kinds, terms and prefixes", () => {
    expect(refKindOf("thm-a")).toBe("thm");
    expect(refKindOf("nte-a")).toBe("nte");
    expect(refKindOf("foo-a")).toBeUndefined();
    expect(quartoTerm("crossref-fig-title", "de")).toBe("Abbildung");
    expect(quartoTerm("crossref-fig-title", "xx")).toBe("Figure");
    expect(kindPrefix("thm", "fr")).toBe("Théorème");
    expect(kindPrefix("fig", "en", crossrefOptions({ "fig-prefix": "Fig." }, { chapters: false }))).toBe("Fig.");
  });

  it("reads attributes, conditions and shortcodes", () => {
    expect(parseAttributes("#fig-a .wide layout-ncol=2 title=\"A b\"")).toMatchObject({ id: "fig-a", classes: ["wide"], kv: { "layout-ncol": "2", title: "A b" } });
    // Quarto's "pdf" is LaTeX's; Typst is its own format.
    expect(conditionalVisibility(parseAttributes(".content-visible when-format=\"pdf\""), "typst")).toBe(false);
    expect(conditionalVisibility(parseAttributes(".content-visible when-format=\"typst\""), "typst")).toBe(true);
    expect(conditionalVisibility(parseAttributes(".content-hidden when-format=\"typst\""), "typst")).toBe(false);
    expect(conditionalVisibility(parseAttributes(".content-visible unless-format=\"docx\""), "docx")).toBe(false);
    expect(conditionalVisibility(parseAttributes(".content-visible when-meta=\"draft\""), "typst")).toBe("meta");
    expect(shortcode("{{< meta title >}}")).toEqual({ name: "meta", args: ["title"], escaped: false });
    expect(shortcode("{{{< pagebreak >}}}")).toMatchObject({ name: "pagebreak", escaped: true });
  });

  it("reads Quarto's author schema and nocite", () => {
    expect(normalizeAuthors({
      author: [{ name: { given: "Ada", family: "Lovelace" }, affiliations: ["a1", { name: "Elsewhere" }], email: "a@x", corresponding: true }, "Bea"],
      affiliations: [{ id: "a1", name: "Somewhere" }],
    })).toEqual([
      expect.objectContaining({ name: "Ada Lovelace", affiliation: "Somewhere, Elsewhere", email: "a@x", corresponding: true }),
      expect.objectContaining({ name: "Bea" }),
    ]);
    expect(nocite("@a, @b")).toEqual(["a", "b"]);
    expect(nocite(["@*"])).toEqual(["*"]);
  });
});

describe("manuscript settings", () => {
  const meta = (frontmatter: Record<string, unknown>) => manuscriptMeta(frontmatter, { styles: loadStyles(), main: "paper.md", filePaths: new Set(["refs.bib"]), texts: new Map([["refs.bib", ""]]), locales: new Set(locales.keys()) }).meta;

  it("keeps the earlier numbering for a manuscript that does not say, and Quarto's for one that does", () => {
    expect(meta({}).sectionNumbering).toBe("1.1");
    expect(meta({ "number-sections": true }).sectionNumbering).toBe("1.1.a");
    expect(meta({ "number-sections": false }).numberSections).toBe(false);
    expect(meta({ "number-sections": true, "section-numbering": "1.A" }).sectionNumbering).toBe("1.A");
  });

  it("numbers a thesis within chapters, from its layout's defaults", () => {
    expect(meta({ template: "thesis" }).crossref.chapters).toBe(true);
    expect(meta({ template: "thesis", crossref: { chapters: false } }).crossref.chapters).toBe(false);
    expect(meta({ template: "thesis", crossref: { "fig-prefix": "Fig." } }).crossref.chapters).toBe(true);
    expect(meta({}).crossref.chapters).toBe(false);
  });

  it("reads Quarto's names for the document's settings", () => {
    const m = meta({ title: "T", format: { "writer-thesis-typst": { toc: true } }, bibliography: "refs.bib", keywords: "a, b", "abstract-title": "Summary", lof: true });
    expect(m.template).toBe("thesis");
    expect(m.toc).toBe(true);
    expect(m.lof).toBe(true);
    expect(m.bibliography).toEqual(["refs.bib"]);
    expect(m.keywords).toEqual(["a", "b"]);
    expect(m.abstractTitle).toBe("Summary");
  });
});

describe("generated layouts", () => {
  it("are up to date with assets/layouts", () => {
    const script = join(new URL(".", import.meta.url).pathname, "..", "scripts", "bundle-layouts.mjs");
    expect(() => execFileSync(process.execPath, [script, "--check"], { stdio: "pipe" })).not.toThrow();
  });
});
