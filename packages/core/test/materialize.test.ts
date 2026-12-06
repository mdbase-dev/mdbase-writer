import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { quartoProject } from "../src/quarto-project.js";
import { cleanForPandoc, materialize, splitFrontmatter, type WriterRecord } from "../src/index.js";
import { loadLibrary, loadStyles } from "./helpers.js";
import { bundledPackages } from "./typst-world.js";
import { collectionLinks } from "../src/testing.js";

const record = (path: string, text: string): WriterRecord => ({ path, ...splitFrontmatter(text) });

const records = new Map([
  ["book.md", record("book.md", "---\ntitle: A *Book*\nauthors: [{name: A. Author, affiliation: Somewhere}]\ncsl: apa\n---\n\n![[chapters/one]]\n\n![[chapters/two]]\n")],
  ["chapters/one.md", record("chapters/one.md", "# One {#sec-one}\n\nFirst [@badiouBeing07, 10]. See [[chapters/two|the next chapter]].\n\n![Site](../figures/site.svg){#fig-site}\n")],
  ["chapters/two.md", record("chapters/two.md", "# Two\n\n@agambenPotentialities99 argues; see @fig-site and @sec-one.[^n]\n\n[^n]: Compare @agambenBartleby99, 253.\n\n![[plot.png]]\n")],
]);
const input = {
  main: "book.md",
  records,
  links: collectionLinks(new Set(records.keys()), new Set(["figures/site.svg", "figures/plot.png"])),
  filePaths: new Set(["figures/site.svg", "figures/plot.png"]),
  library: loadLibrary(),
  styles: loadStyles(),
};

describe("materialize", () => {
  const out = materialize(input);

  it("inlines embedded records and rewrites images into the media folder", () => {
    expect(out.problems).toEqual([]);
    expect(out.markdown).toContain("# One {#sec-one}");
    expect(out.markdown).toContain("# Two");
    expect(out.markdown).toContain("![Site](media/figures/site.svg){#fig-site}");
    expect(out.markdown).toContain("![](media/figures/plot.png)");
    expect(out.markdown).toContain("See the next chapter.");
    expect(out.markdown).not.toContain("![[");
    expect([...out.media]).toEqual([["figures/site.svg", "media/figures/site.svg"], ["figures/plot.png", "media/figures/plot.png"]]);
  });

  it.each(["Word", "flat Quarto"])("keeps reused chapter footnotes attached to their passages in %s", format => {
    const chapters = new Map([
      ["book.md", record("book.md", "![[one]]\n\n{{< include two.qmd >}}")],
      ["one.md", record("one.md", "First[^1].\n\n[^1]: First definition.")],
      ["two.md", record("two.md", "Second[^1], again[^1]. Literal `[^1]`.\n\n[^1]: Second definition.\n\nReserved[^ch02-1].\n\n[^ch02-1]: Original.")],
    ]);
    const fixture = { ...input, records: chapters, links: collectionLinks(new Set(chapters.keys()), input.filePaths) };
    const project = quartoProject(fixture);
    const markdown = format === "Word" ? materialize({ ...fixture, crossReferences: "resolved" }).markdown : project.files.get(project.main)!;
    expect(markdown).toContain("First[^1].");
    expect(markdown).toContain("[^1]: First definition.");
    expect(markdown).toContain("Second[^ch02-1-2], again[^ch02-1-2]. Literal `[^1]`.");
    expect(markdown).toContain("[^ch02-1-2]: Second definition.");
    expect(markdown).toContain("[^ch02-1]: Original.");
  });

  it("ships a bundled layout's Typst packages and fonts with the Quarto project", () => {
    const main = record(input.main, "---\ntitle: Paper\ntemplate: ieee\n---\n\nText [@badiouBeing07].\n");
    const fixture = { ...input, records: new Map([[main.path, main]]) };
    const project = quartoProject(fixture, { packages: bundledPackages });
    const ext = "_extensions/writer-ieee";
    expect(project.files.get(`${ext}/typst/packages/preview/charged-ieee/0.1.4/typst.toml`)).toContain("charged-ieee");
    expect([...project.fonts.values()]).toContain(`${ext}/fonts/texgyretermes-regular.otf`);
    expect(project.fonts.get("LICENSE-TeXGyre-GUST.txt")).toBe(`${ext}/fonts/LICENSE-TeXGyre-GUST.txt`);
    const document = project.files.get(project.main)!;
    expect(document).toContain(`font-paths:\n  - ${ext}/fonts`);
    // IEEE's own heading for the references, from its extension, not Writer's "Bibliography".
    expect(document).not.toContain("reference-section-title");
    expect(project.files.get("style.csl")).toContain("IEEE");
    // Without the packages, Quarto downloads them; the article needs neither packages nor fonts.
    expect([...quartoProject(fixture).files.keys()].some((p) => p.includes("/typst/packages/"))).toBe(false);
    const article = quartoProject({ ...fixture, records: new Map([[main.path, record(main.path, "Text.")]]) }, { packages: bundledPackages });
    expect(article.fonts.size).toBe(0);
    expect(article.files.get(article.main)).not.toContain("font-paths");
  });

  it("stops Quarto export on an unfinished figure destination", () => {
    const main = record(input.main, "![Site](figures/site.svg");
    expect(() => quartoProject({ ...input, records: new Map([[main.path, main]]) })).toThrow(/book\.md.*figure/);
  });

  it("leaves literal figure examples alone and bundles the two authored images", () => {
    const main = record(input.main, [
      "`![Unclosed`", "\\![Literal", "```md\n![Example\n\n](x){#fig-x}\n```",
      "![First](figures/site.svg){#fig-first}", "![Second](figures/plot.png){#fig-second}",
    ].join("\n\n"));
    const project = quartoProject({ ...input, records: new Map([[main.path, main]]) });
    expect([...project.media.keys()]).toEqual(["figures/site.svg", "figures/plot.png"]);
    expect(project.files.get(project.main)).toContain("](x){#fig-x}");
  });

  it("writes Pandoc frontmatter and only the cited sources", () => {
    expect(out.markdown).toMatch(/^---\ntitle: A \*Book\*\n/);
    expect(out.markdown).toContain("bibliography: references.json");
    expect(out.markdown).toContain("csl: style.csl");
    expect(out.style).toBe("apa");
    expect(out.references.map((r) => r.id)).toEqual(["agambenBartleby99", "agambenPotentialities99", "badiouBeing07"]);
  });

  it.each(["quarto", "resolved"] as const)("preserves citation-only records in %s exports", (crossReferences) => {
    const key = "Étude東京";
    const lines = [
      "# Introduction {#sec-début}",
      "### Étude",
      `A link [with a title](chapitre.md), a malformed cluster [@, ;], and [see @${key}, p. 12].[^é]`,
      "[^é]: Compare @sec-début.",
    ];
    const body = lines.join("\n\n");
    const main = record("book.md", `---\ntitle: [broken\n---\n${body}`);
    const out = materialize({
      ...input, crossReferences, records: new Map([[main.path, main]]),
      library: new Map([[key, { id: key, type: "book" }]]),
    });
    expect(out.problems).toEqual([]);
    expect(out.references).toEqual([{ id: key, type: "book" }]);
    const expected = crossReferences === "quarto" ? body : [
      "# 1 Introduction {#sec-début}", "### 1.0.1 Étude", lines[2], "[^é]: Compare [Section 1](#sec-début).",
    ].join("\n\n");
    expect(out.markdown.split("---\n\n")[1]).toBe(expected + "\n");
  });

  it("preserves empty and large bodies with no link rewrites", () => {
    for (const body of ["", "A paragraph with `literal` text and an ordinary [link](url).\n\n".repeat(20_000)]) {
      const main = record("book.md", body);
      const out = materialize({ ...input, records: new Map([[main.path, main]]) });
      expect(out.markdown.split("---\n\n")[1]).toBe(body.trim() + "\n");
      expect(out.references).toEqual([]);
    }
  });

  it("only rewrites syntactic links among code, escapes and incomplete openers", () => {
    const literal = "`![[missing]]` and \\!\\[literal](missing.png)\n\n```\n[[a|b]]\n```";
    const main = record("book.md", literal + "\n\n[[α|visible]] and ![figure](figures/site.svg)\n\n[[unfinished");
    const out = materialize({ ...input, records: new Map([[main.path, main]]) });
    expect(out.problems).toEqual([]);
    expect(out.markdown).toContain(literal + "\n\nvisible and ![figure](media/figures/site.svg)\n\n[[unfinished");
  });

  it("cleans CSL shapes that Pandoc rejects", () => {
    const cleaned = cleanForPandoc({ id: "x", keyword: [], author: [{ family: "A", given: "B", literal: "" }] } as never);
    expect(cleaned).toEqual({ id: "x", author: [{ family: "A", given: "B" }] });
  });

  it.skipIf(!hasPandoc())("builds a DOCX with Pandoc", () => {
    const dir = mkdtempSync(join(tmpdir(), "writer-bundle-"));
    writeFileSync(join(dir, "manuscript.md"), out.markdown);
    writeFileSync(join(dir, "references.json"), JSON.stringify(out.references));
    writeFileSync(join(dir, "style.csl"), loadStyles().get(out.style) ?? "");
    for (const [, bundled] of out.media) {
      mkdirSync(join(dir, dirname(bundled)), { recursive: true });
      writeFileSync(join(dir, bundled), bundled.endsWith(".svg") ? '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    }
    execFileSync("pandoc", ["manuscript.md", "--citeproc", "-o", "manuscript.docx"], { cwd: dir, stdio: "ignore" });
    const text = execFileSync("pandoc", ["manuscript.docx", "-t", "plain"], { cwd: dir, encoding: "utf8" });
    expect(text).toContain("(Badiou, 2007, p. 10)");
    expect(text).toContain("Agamben (1999b)"); // disambiguated from the Bartleby essay cited in a footnote
    expect(text).toContain("Bartleby, or on contingency");
    expect(text).toMatch(/Badiou, A\. \(2007\)\. Being and event/i);
    // Plain Pandoc leaves Quarto cross-references unresolved; the bundle README says to use Quarto for them.
    expect(text).toContain("(fig-site?)");
  });

  it.skipIf(!hasPandoc())("resolves cross-references for a plain Pandoc DOCX", () => {
    const resolved = materialize({ ...input, crossReferences: "resolved" });
    expect(resolved.markdown).toContain("see [Figure 1](#fig-site) and [Section 1](#sec-one)");
    expect(resolved.markdown).toContain("# 1 One {#sec-one}");
    expect(resolved.markdown).toContain("lang: en-US");
    expect(resolved.styleXml).toBe(loadStyles().get("apa"));
    const dir = mkdtempSync(join(tmpdir(), "writer-docx-"));
    writeFileSync(join(dir, "manuscript.md"), resolved.markdown);
    writeFileSync(join(dir, "references.json"), JSON.stringify(resolved.references));
    writeFileSync(join(dir, "style.csl"), resolved.styleXml);
    for (const [, bundled] of resolved.media) {
      mkdirSync(join(dir, dirname(bundled)), { recursive: true });
      writeFileSync(join(dir, bundled), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    }
    execFileSync("pandoc", ["manuscript.md", "--citeproc", "-o", "manuscript.docx"], { cwd: dir, stdio: "ignore" });
    const text = execFileSync("pandoc", ["manuscript.docx", "-t", "plain"], { cwd: dir, encoding: "utf8" });
    expect(text).toContain("see Figure 1 and Section 1");
    expect(text).toContain("Figure 1: Site");
    expect(text).toContain("2 Two");
    expect(text).not.toContain("?)");
    expect(text).toContain("Bibliography");
  });
});

function hasPandoc(): boolean {
  try {
    execFileSync("pandoc", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
