import { describe, expect, it } from "vitest";

import { importQuartoProject, quartoProject, splitFrontmatter, type WriterRecord } from "../src/index.js";
import { loadFixture, loadLibrary, loadStyles } from "./helpers.js";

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
    expect(result.records[0]?.body).toBe("## Methods\n\n![[parts/detail]]\n");
    expect([...result.files]).toEqual([
      ["figures/a.png", "manuscripts/paper/figures/a.png"],
      ["parts/img.png", "manuscripts/paper/parts/img.png"],
      ["refs.bib", "manuscripts/paper/refs.bib"],
    ]);
    expect(result.problems).toEqual([]);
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

  for (const template of ["article", "thesis"]) {
    it(`reads back a ${template} Writer exported`, () => {
      const { records, files } = loadFixture("quarto-parity");
      const book = records.get("book.md") as WriterRecord;
      records.set("book.md", { ...book, frontmatter: { ...book.frontmatter, template } });
      const project = quartoProject({ main: "book.md", records, recordPaths: new Set(records.keys()), filePaths: files, library: loadLibrary(), styles: loadStyles() }, { includes: true });
      const result = importQuartoProject({ paths: [...project.files.keys(), ...project.media.values()], texts: new Map(project.files), folder: "imported", styles: loadStyles() });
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
