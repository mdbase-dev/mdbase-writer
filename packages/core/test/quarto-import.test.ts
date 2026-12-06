import { describe, expect, it } from "vitest";

import { importQuartoProject, quartoProject, splitFrontmatter, type WriterRecord } from "../src/index.js";
import { loadFixture, loadLibrary, loadStyles } from "./helpers.js";
import { bundledPackages } from "./typst-world.js";
import { collectionLinks } from "../src/testing.js";

const texts = (files: Record<string, string>) => new Map(Object.entries(files));
const importOf = (files: Record<string, string>, extra: string[] = []) =>
  importQuartoProject({ paths: [...Object.keys(files), ...extra], texts: texts(files), folder: "manuscripts/paper", styles: loadStyles() });

describe("importQuartoProject", () => {
  it("turns a document and its includes into a manuscript embedding records", () => {
    const result = importOf({
      "paper.qmd": "---\ntitle: Paper\nauthor: Ada\nformat:\n  typst:\n    papersize: us-letter\n---\n\n# Intro {#sec-intro}\n\n{{< include _methods.qmd >}}\n\nSee [the appendix](appendix.qmd#sec-a) and ![A figure](figures/a.png){#fig-a}.\n",
      "_methods.qmd": "## Methods\n\n{{< include parts/_detail.qmd >}}\n",
      "parts/_detail.qmd": "Detail with ![x](img.png).\n",
      "appendix.qmd": "# Appendix {#sec-a}\n",
      "_quarto.yml": "project:\n  type: default\n  render: [paper.qmd]\nbibliography: refs.bib\nexecute:\n  echo: false\n",
    }, ["figures/a.png", "parts/img.png", "refs.bib", "paper.pdf", "_freeze/x.json", ".quarto/cache"]);
    expect(result.manuscript.path).toBe("manuscripts/paper/paper.md");
    expect(result.manuscript.frontmatter).toEqual({ title: "Paper", author: "Ada", bibliography: "refs.bib", format: { typst: { papersize: "us-letter" } } });
    expect(result.manuscript.body).toContain("\n\n![[methods]]\n\n");
    expect(result.manuscript.body).toContain("See [[appendix#sec-a|the appendix]] and ![A figure](figures/a.png){#fig-a}.");
    expect(result.records.map((r) => r.path)).toEqual(["manuscripts/paper/methods.md", "manuscripts/paper/parts/detail.md", "manuscripts/paper/appendix.md"]);
    expect(result.records[0]?.body).toBe("## Methods\n\n![[manuscripts/paper/parts/detail]]\n");
    expect([...result.files]).toEqual([
      ["figures/a.png", "manuscripts/paper/figures/a.png"],
      ["parts/img.png", "manuscripts/paper/parts/img.png"],
      ["refs.bib", "manuscripts/paper/refs.bib"],
    ]);
    expect(result.problems).toEqual([]);
  });

  it.each(["yml", "yaml"])("applies root _metadata.%s between project and document settings", (extension) => {
    const result = importOf({
      "_quarto.yml": "lang: en\n",
      [`_metadata.${extension}`]: "lang: fr\nkeywords: [archives]\nsubtitle: Directory\n",
      "paper.qmd": "---\nsubtitle: Document\n---\n\n# Paper\n",
    });
    expect(result.manuscript.frontmatter).toEqual({ title: "Paper", subtitle: "Document", lang: "fr", keywords: ["archives"] });
    expect(result.files.size).toBe(0);
  });

  it("prefers _metadata.yml when both root metadata files exist", () => {
    const result = importOf({
      "_metadata.yaml": "lang: de\nkeywords: [ignored]\n",
      "_metadata.yml": "lang: fr\n",
      "paper.qmd": "# Paper\n",
    });
    expect(result.manuscript.frontmatter).toEqual({ title: "Paper", lang: "fr" });
    expect(result.files.size).toBe(0);
  });

  it("imports a book as a thesis embedding its chapters, appendices marked", () => {
    const result = importOf({
      "book/_quarto.yml": "project:\n  type: book\nbook:\n  title: A Book\n  author: Ada\n  site-url: https://example.org\n  chapters:\n    - index.qmd\n    - part: Theory\n      chapters: [one.qmd]\n    - two.qmd\n  appendices:\n    - extra.qmd\nformat: typst\n",
      "book/index.qmd": "# Preface {.unnumbered}\n\nWhy.\n",
      "book/one.qmd": "# One\n",
      "book/two.qmd": "# Two\n",
      "book/extra.qmd": "# Extra {#sec-extra}\n",
    });
    expect(result.manuscript.path).toBe("manuscripts/paper/a-book.md");
    expect(result.manuscript.frontmatter).toEqual({ title: "A Book", author: "Ada", format: "typst", template: "thesis" });
    expect(result.manuscript.body).toBe("![[index]]\n\n![[one]]\n\n![[two]]\n\n![[extra]]\n");
    expect(result.records.find((r) => r.path.endsWith("extra.md"))?.body).toBe("# Extra {#sec-extra .appendix}\n");
    expect(result.problems).toEqual(["Writer has no book parts; their chapters were kept in order."]);
  });

  it("reports what it cannot carry over", () => {
    const result = importOf({ "a.qmd": "# A\n\n{{< include missing.qmd >}}\n\n```{r}\n1\n```\n", "b.qmd": "# B\n" });
    expect(result.manuscript.path).toBe("manuscripts/paper/a.md");
    expect(result.problems).toEqual([
      "a.qmd: {{< include missing.qmd >}} names no file in the project; it was left as it is.",
      "Only a.qmd was imported as the manuscript; b.qmd became records it does not embed.",
      "Writer does not run code: code cells show their code, and their output is a placeholder.",
    ]);
    expect(result.records.map((r) => r.path)).toEqual(["manuscripts/paper/b.md"]);
  });

  it.each(["article", "thesis"])("keeps Reader quotations in the surrounding %s text", (template) => {
    const key = "badiouBeing07";
    const source = "sources/book.md";
    const main = { path: "book.md", frontmatter: { template }, body: "![[first]]\n\n![[chapter]]\n\n![[second]]" };
    const records = new Map<string, WriterRecord>([
      [main.path, main],
      ["chapter.md", { path: "chapter.md", body: "# A chapter", frontmatter: {} }],
      ...["first", "second"].map((name): [string, WriterRecord] => {
        const path = `${name}.md`;
        return [path, { path, frontmatter: { type: "highlight", source, locator: { label: "p. 12" } },
          body: `> The ${name} passage.\n\nMy reading note.` }];
      }),
    ]);
    const project = quartoProject({ main: main.path, records, links: collectionLinks(new Set([...records.keys(), source]), new Set()),
      filePaths: new Set(), annotationPaths: new Set(["first.md", "second.md"]),
      sourceKeys: new Map([[source, key]]), library: loadLibrary(), styles: loadStyles() });
    expect(project.problems).toEqual([]);
    const opening = project.files.get(template === "thesis" ? "index.qmd" : "manuscript.qmd");
    const chapter = template === "thesis" ? project.files.get("chapter.qmd") : opening;
    expect(opening).toContain(`> The first passage. [@${key}, p. 12]`);
    expect(chapter).toContain(`# A chapter\n\n> The second passage. [@${key}, p. 12]`);
    expect([...project.files.keys()].filter(path => path.endsWith(".qmd")).sort())
      .toEqual(template === "thesis" ? ["chapter.qmd", "index.qmd"] : ["manuscript.qmd"]);
    expect([...project.files.values()].join("\n")).not.toContain("My reading note.");
    expect(JSON.parse(project.files.get("references.json")!)).toEqual([expect.objectContaining({ id: key })]);
  });

  for (const template of ["article", "thesis", "ieee"]) {
    it(`reads back a ${template} Writer exported`, () => {
      const { records, files } = loadFixture("quarto-parity");
      const book = records.get("book.md") as WriterRecord;
      records.set("book.md", { ...book, frontmatter: { ...book.frontmatter, template } });
      const project = quartoProject({ main: "book.md", records, links: collectionLinks(new Set(records.keys()), files), filePaths: files, library: loadLibrary(), styles: loadStyles() }, { includes: true, packages: bundledPackages });
      const result = importQuartoProject({ paths: [...project.files.keys(), ...project.media.values(), ...project.fonts.values()], texts: new Map(project.files), folder: "imported", styles: loadStyles() });
      expect(result.manuscript.frontmatter["font-paths"]).toBeUndefined();
      expect(result.problems).toEqual([]);
      expect(result.manuscript.frontmatter).toMatchObject({ title: "Parity", csl: "apa", "number-sections": true, nocite: "@agambenBartleby99" });
      expect(result.manuscript.frontmatter["format"]).toEqual({ [`writer-${template}-typst`]: "default" });
      expect([...result.files.values()].some((p) => p.includes("_extensions"))).toBe(false);
      // The text of every chapter comes back, embeds and all.
      const all = [result.manuscript.body, ...result.records.map((r) => r.body)].join("\n");
      for (const [path, record] of records) {
        if (path === "book.md") continue;
        for (const line of record.body.split("\n").filter((l) => l.startsWith("#"))) expect(all).toContain(line.replace(/ \{.*$/, ""));
      }
      expect(result.records.length).toBe(4);
      expect(splitFrontmatter(`---\n---\n${result.manuscript.body}`).body).toMatch(/!\[\[/);
    });
  }
});
