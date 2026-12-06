// Quarto's Markdown as Writer reads it: fenced divs, spans, shortcodes,
// code cells and the extra cross-reference kinds, through translation,
// assembly, Word export and the Quarto project export.
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { ManuscriptAssembler, MAIN, quartoProject, resolveCrossReferences, translateRecord, type WriterRecord } from "../src/index.js";
import { loadFixture, loadLibrary, loadStyles, locales } from "./helpers.js";
import { collectionLinks } from "../src/testing.js";

const typst = (md: string) => translateRecord(md, { markers: false });

describe("translation", () => {
  it("typesets theorems, proofs and callouts", () => {
    const r = typst("::: {#thm-a}\n## Named\nStatement.\n:::\n\n::: {.proof}\nObvious.\n:::\n\n::: {.callout-tip #tip-a title=\"Hint\"}\nA tip.\n:::\n");
    expect(r.typst).toContain('#writer-theorem("writer-thm", title: [Named])[\nStatement.\n] <thm-a>');
    expect(r.typst).toContain('#writer-environment("proof", title: none, qed: true)[\nObvious.\n]');
    expect(r.typst).toContain('#writer-callout-figure("quarto-callout-Tip", "tip", type: "tip", title: [Hint], appearance: "default")[\nA tip.\n] <tip-a>');
    expect([...r.targets]).toEqual([{ label: "thm-a", kind: "thm" }, { label: "tip-a", kind: "tip" }]);
    expect(r.diagnostics).toEqual([]);
  });

  it("typesets spans, page breaks and escaped shortcodes, and reports the rest", () => {
    const r = typst("[Caps]{.smallcaps} [u]{.underline} [m]{.mark} [fr]{lang=fr} {{{< meta x >}}} {{< foo >}}\n\n{{< pagebreak >}}\n");
    expect(r.typst).toContain('#smallcaps[Caps]; #underline[u]; #highlight[m]; #text(lang: "fr")[fr]; {{\\< meta x \\>}}');
    expect(r.typst).toContain("#pagebreak(weak: true)");
    expect(r.diagnostics.map((d) => d.copy?.code)).toEqual(["shortcode-unsupported"]);
  });

  it("keeps content for Typst and drops content for other formats", () => {
    const r = typst('::: {.content-visible when-format="typst"}\nShown.\n:::\n\n::: {.content-hidden when-format="typst"}\nHidden.\n:::\n\n::: {.content-visible when-format="html"}\nWeb.\n:::\n');
    expect(r.typst).toContain("Shown.");
    expect(r.typst).not.toContain("Hidden.");
    expect(r.typst).not.toContain("Web.");
  });

  it("shows code cells as code, with a labelled figure for their output, and numbers listings", () => {
    const r = typst('```{python}\n#| label: fig-plot\n#| fig-cap: A plot\nplot()\n```\n\n```{python}\n#| echo: false\nhidden()\n```\n\n```{.python #lst-a lst-cap="Code"}\nx = 1\n```\n');
    expect(r.typst).toContain('#raw(block: true, lang: "python", "plot()");');
    expect(r.typst).toContain('caption: figure.caption(position: bottom)[A plot], writer-cell-output("python")) <fig-plot>');
    expect(r.typst).not.toContain("hidden()");
    expect(r.typst).toContain('#figure(kind: "quarto-float-lst", numbering: writer-number("lst"), caption: figure.caption(position: top)[Code]');
  });

  it("places the bibliography with a refs div, and reports an unclosed div", () => {
    const r = typst("Text.\n\n::: {#refs}\n:::\n\n::: {.unclosed}\nx\n");
    expect(r.typst).toContain("#writer-references()");
    expect(r.diagnostics.map((d) => d.copy?.code)).toEqual(["div-unclosed"]);
  });
});

describe("assembly", () => {
  const assemble = (body: string, frontmatter: Record<string, unknown> = {}) => {
    const records = new Map<string, WriterRecord>([["paper.md", { path: "paper.md", body, frontmatter: { title: "A *Paper*", ...frontmatter } }]]);
    return new ManuscriptAssembler().assemble({ main: "paper.md", records, links: collectionLinks(new Set(records.keys()), new Set()), filePaths: new Set(), library: loadLibrary(), styles: loadStyles(), locales });
  };
  const body = (a: ReturnType<typeof assemble>) => a.sources.get("/paper.typ") ?? "";

  it("fills in {{< meta >}} and when-meta from the settings", () => {
    const a = assemble("Title: {{< meta title >}}; {{< meta nothing >}}.\n\n::: {.content-visible when-meta=\"draft\"}\nDraft.\n:::\n", { draft: true });
    expect(body(a)).toContain("Title: A #emph[Paper];");
    expect(body(a)).toMatch(/#if true \[\n.*Draft\./);
    expect(a.diagnostics.map((d) => d.copy?.code)).toEqual(["meta-missing"]);
    expect(body(assemble("::: {.content-visible when-meta=\"draft\"}\nDraft.\n:::\n"))).toContain("#if false [");
  });

  it("writes Quarto's reference forms", () => {
    const a = assemble("# A {#sec-a}\n\n::: {#thm-t}\nT.\n:::\n\nSee @thm-t, @Thm-t, [-@thm-t], [see @thm-t] and @sec-a.\n", { "number-sections": true });
    expect(body(a)).toContain('#ref(<thm-t>, supplement: [Theorem])');
    expect(body(a)).toContain('#ref(<thm-t>, supplement: [])');
    expect(body(a)).toContain('#ref(<thm-t>, supplement: [see])');
    expect(body(a)).toContain("#writer-sec-ref(<sec-a>");
    expect(a.diagnostics).toEqual([]);
  });

  it("numbers sections in the main file as the settings say", () => {
    expect(assemble("# A\n", { "number-sections": false }).sources.get(MAIN)).not.toMatch(/sectionnumbering: "/);
    expect(assemble("# A\n", { "number-sections": true }).sources.get(MAIN)).toContain('sectionnumbering: "1.1.a"');
    expect(assemble("# A\n").sources.get(MAIN)).toContain('sectionnumbering: "1.1"');
  });
});

describe("Word export", () => {
  it("writes numbers into the text as Quarto would number them", () => {
    const md = "# A {#sec-a}\n\n![X](x.png){#fig-x}\n\n::: {#thm-t}\nT.\n:::\n\n::: {.callout-note #nte-n}\nN.\n:::\n\nSee @fig-x, @Fig-x, [-@fig-x], [see @thm-t], @nte-n and @sec-a.\n";
    const out = resolveCrossReferences(md, { lang: "en", numberSections: true, sectionNumbering: "1.1.a" } as never).markdown;
    expect(out).toContain("![Figure 1: X](x.png){#fig-x}");
    expect(out).toContain("**Theorem 1.** T.");
    expect(out).toContain("**Note 1**");
    expect(out).toContain("See [Figure 1](#fig-x), [Figure 1](#fig-x), [1](#fig-x), [see 1](#thm-t), [Note 1](#nte-n) and [Section 1](#sec-a).");
  });
});

describe("Quarto project export", () => {
  const project = (template: string, includes = false) => {
    const { records, files } = loadFixture("quarto-parity");
    const book = records.get("book.md") as WriterRecord;
    records.set("book.md", { ...book, frontmatter: { ...book.frontmatter, template } });
    return quartoProject({ main: "book.md", records, links: collectionLinks(new Set(records.keys()), files), filePaths: files, library: loadLibrary(), styles: loadStyles() }, { includes });
  };

  it("exports an article as one .qmd with its layout as an extension", () => {
    const p = project("article");
    expect(p.book).toBe(false);
    expect([...p.files.keys()].sort()).toEqual([
      "README.md", "_extensions/writer-article/_extension.yml", "_extensions/writer-article/page.typ", "_extensions/writer-article/typst-show.typ",
      "_extensions/writer-article/typst-template.typ", "_quarto.yml", "manuscript.qmd", "references.json", "style.csl",
    ]);
    const qmd = p.files.get("manuscript.qmd") ?? "";
    expect(qmd).toMatch(/^---\ntitle: Parity\n/);
    expect(qmd).toContain("format:\n  writer-article-typst: default");
    expect(qmd).toContain("reference-section-title: Bibliography");
    expect(qmd).toContain("# Situations {#sec-one}");
    expect(qmd).not.toContain("template:");
    expect([...p.media.values()]).toEqual(["media/figures/site.svg"]);
    expect(JSON.parse(p.files.get("references.json") ?? "[]").map((i: { id: string }) => i.id).sort()).toEqual(["agambenBartleby99", "agambenPotentialities99", "badiouBeing07"]);
  });

  it("puts each embedded record in its own file when asked", () => {
    const p = project("article", true);
    expect(p.files.get("manuscript.qmd")).toContain("{{< include _chapters-one.qmd >}}");
    expect(p.files.get("_chapters-one.qmd")).toContain("{{< include _chapters-sub.qmd >}}");
  });

  it.each(["thesis", "article"])("preserves chapters with colliding names in the %s layout", (template) => {
    const chapters = ["part/a-b.md", "part-a/b.md", "index.md", "part-a-b-2.md"];
    const records = new Map<string, WriterRecord>(chapters.map((path) => [path, { path, body: `# ${path}`, frontmatter: {} }]));
    const body = ["Opening.", ...chapters.map((path) => `![[${path}]]`)].join("\n\n");
    records.set("book.md", { path: "book.md", body, frontmatter: { template } });
    const input = { main: "book.md", records, links: collectionLinks(new Set(records.keys()), new Set<string>()), filePaths: new Set<string>(), library: loadLibrary(), styles: loadStyles() };
    const { files } = quartoProject(input, { includes: true });
    const names: string[] = template === "thesis"
      ? parseYaml(files.get("_quarto.yml")!).book.chapters.slice(1)
      : Array.from(files.get("manuscript.qmd")!.matchAll(/\{\{< include (.+?) >\}\}/g), ([, name]) => name!);
    expect(names.map((name) => files.get(name)?.trim())).toEqual(chapters.map((path) => `# ${path}`));
    if (template === "thesis") expect(files.get("index.qmd")).toContain("Opening.");
    expect(quartoProject(input, { includes: true }).files).toEqual(files);
  });

  it("exports a thesis as a Quarto book, chapters and appendices listed", () => {
    const p = project("thesis");
    expect(p.book).toBe(true);
    const config = p.files.get("_quarto.yml") ?? "";
    expect(config).toContain("project:\n  type: book\nbook:\n  title: Parity\n");
    expect(config).toContain("  chapters:\n    - index.qmd\n    - chapters-two.qmd\n  appendices:\n    - chapters-app.qmd\n");
    expect(p.files.get("index.qmd")).toMatch(/^# Situations \{#sec-one\}/);
    expect(p.files.get("_extensions/writer-thesis/numbering.typ")).toContain("$if(crossref.chapters)$");
  });
});
