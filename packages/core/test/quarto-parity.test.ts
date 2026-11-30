// Writer and Quarto must typeset the same manuscript alike: the same heading
// numbers, cross-reference text and citations. The fixture is assembled by
// Writer and compiled with the Typst CLI, then exported as a Quarto project
// and rendered with `quarto render`, and the text of the two PDFs compared.
//
// Runs when quarto, typst and pdftotext are installed (QUARTO and TYPST name
// other binaries); CI runs it in .github/workflows/quarto-parity.yml.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { MAIN, ManuscriptAssembler, quartoProject } from "../src/index.js";
import { fixturesDir, loadFixture, loadLibrary, loadStyles, locales } from "./helpers.js";

const QUARTO = process.env["QUARTO"] ?? "quarto";
const TYPST = process.env["TYPST"] ?? "typst";
const runs = (command: string, args: string[]) => {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const available = runs(QUARTO, ["--version"]) && runs(TYPST, ["--version"]) && runs("pdftotext", ["-v"]);
// CI sets QUARTO_PARITY=required, so missing tools fail rather than skip.
if (process.env["QUARTO_PARITY"] === "required" && !available) throw new Error(`Quarto parity needs ${QUARTO}, ${TYPST} and pdftotext.`);

const here = new URL(".", import.meta.url).pathname;
const app = join(here, "..", "..", "..", "apps", "writer");
const work = join(here, ".quarto-parity");
const fixture = join(fixturesDir, "quarto-parity");

const pdfText = (pdf: string) => execFileSync("pdftotext", ["-enc", "UTF-8", pdf, "-"], { encoding: "utf8" });

/** What the two PDFs must agree on. */
export function features(text: string) {
  const plain = text.replace(/ /g, " ").replace(/[⁠­]/g, "");
  // Table of contents lines lose their leaders and page numbers.
  const lines = plain.split("\n").map((l) => l.replace(/\s+/g, " ").replace(/(?: \.){3,}.*$/, "").trim());
  const flat = lines.join(" ");
  const unique = (xs: Iterable<string>) => [...new Set(xs)].sort();
  return {
    // "1.1 The void", "A Proofs": numbered headings, outside the table of contents.
    headings: unique(lines.filter((l) => /^(?:\d+|[A-Z])(?:\.\d+)* \p{Lu}[\p{L} ]*$/u.test(l) && !/^[A-Z] [A-Z] /.test(l))),
    // "Figure 1.1", "Equation 2", "Section 1.1", "Theorem 1": captions and references.
    references: unique(flat.match(/\b(?:Figure|Table|Equation|Theorem|Note|Section|Chapter|Appendix) (?:[A-Z]|\d+)(?:\.\d+)*[a-z]?\b/g) ?? []),
    // "(Badiou, 2007, p. 10)", "Agamben (1999b)".
    citations: unique([...(flat.match(/\([^()]*\b\d{4}[a-z]?\b[^()]*\)/g) ?? []), ...(flat.match(/\b\p{Lu}\p{L}+ \(\d{4}[a-z]?\)/gu) ?? [])]),
  };
}

function writerPdf(template: string, out: string): string {
  const { records, files } = loadFixture("quarto-parity");
  const book = records.get("book.md");
  if (!book) throw new Error("fixture has no book.md");
  records.set("book.md", { ...book, frontmatter: { ...book.frontmatter, template } });
  const assembly = new ManuscriptAssembler().assemble({
    main: "book.md",
    records,
    recordPaths: new Set(records.keys()),
    filePaths: files,
    library: loadLibrary(),
    styles: loadStyles(),
    locales,
  });
  const errors = assembly.diagnostics.filter((d) => d.severity === "error");
  expect(errors, JSON.stringify(errors)).toEqual([]);
  for (const [path, source] of assembly.sources) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), source);
  }
  for (const asset of assembly.assets) cpSync(join(fixture, asset), join(out, asset));
  cpSync(join(app, "typst", "writer"), join(out, "writer"), { recursive: true });
  cpSync(join(app, "public", "typst", "mitex"), join(out, "vendor", "mitex"), { recursive: true });
  execFileSync(TYPST, ["compile", "--root", out, "--font-path", join(app, "public", "fonts"), join(out, MAIN), join(out, "writer.pdf")], { stdio: "pipe" });
  return pdfText(join(out, "writer.pdf"));
}

function quartoPdf(template: string, out: string): string {
  const { records, files } = loadFixture("quarto-parity");
  const book = records.get("book.md");
  if (!book) throw new Error("fixture has no book.md");
  records.set("book.md", { ...book, frontmatter: { ...book.frontmatter, template } });
  const project = quartoProject({ main: "book.md", records, recordPaths: new Set(records.keys()), filePaths: files, library: loadLibrary(), styles: loadStyles() });
  expect(project.problems).toEqual([]);
  for (const [path, text] of project.files) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), text);
  }
  for (const [from, to] of project.media) {
    mkdirSync(dirname(join(out, to)), { recursive: true });
    cpSync(join(fixture, from), join(out, to));
  }
  execFileSync(QUARTO, ["render", "--quiet"], { cwd: out, stdio: "pipe" });
  const dir = project.book ? join(out, "_book") : out;
  const pdf = readdirSync(dir).find((f) => f.endsWith(".pdf"));
  if (!pdf) throw new Error(`quarto render left no PDF in ${dir}`);
  return pdfText(join(dir, pdf));
}

describe.skipIf(!available)("Quarto parity", () => {
  for (const template of ["article", "thesis"]) {
    it(`typesets the ${template} as Quarto does`, () => {
      const out = join(work, template);
      rmSync(out, { recursive: true, force: true });
      const writer = features(writerPdf(template, join(out, "writer")));
      const quarto = features(quartoPdf(template, join(out, "quarto")));
      expect(writer.headings.length).toBeGreaterThan(3);
      expect(writer.references.length).toBeGreaterThan(8);
      expect(writer.citations.length).toBeGreaterThan(2);
      expect(writer).toEqual(quarto);
    }, 600_000);
  }
});
