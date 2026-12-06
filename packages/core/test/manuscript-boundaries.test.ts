import { describe, expect, it } from "vitest";

import { ManuscriptAssembler, manuscriptMeta, materialize, splitFrontmatter } from "../src/index.js";
import { loadStyles, locales } from "./helpers.js";
import { collectionLinks } from "../src/testing.js";

const styles = loadStyles();

describe("frontmatter boundaries", () => {
  it.each(["\n", "\r\n"])("reads a BOM-prefixed chapter with %j line endings", (newline) => {
    const body = ["# Chapter heading", "", "Résumé · العربية · 🐚", ""].join(newline);
    const parsed = splitFrontmatter("\uFEFF" + [
      "---", "title: [wrong, shape]", "authors: [false, { name: 7 }, { name: Zoë, affiliation: 42 }]",
      "date: 2026", "template: [thesis]", "unknown: { keep: [one, two] }", "---", "",
    ].join(newline) + body);
    expect(parsed.error).toBeUndefined();
    expect(parsed.body).toBe(body);
    expect(parsed.frontmatter["unknown"]).toEqual({ keep: ["one", "two"] });
    expect(manuscriptMeta(parsed.frontmatter, { styles }).meta).toMatchObject({
      authors: [{ name: "Zoë" }], date: "2026", template: "article",
    });
    expect(manuscriptMeta(parsed.frontmatter, { styles }).meta.title).toBeUndefined();
  });

  it("strips an empty block and preserves the body when YAML is malformed", () => {
    expect(splitFrontmatter("\uFEFF---\r\n---\r\n")).toEqual({ body: "", frontmatter: {} });
    const body = "# Chapter\n\n---\n";
    expect(splitFrontmatter("---\n---\n" + body)).toEqual({ body, frontmatter: {} });
    expect(splitFrontmatter("---\r\ntitle: [unterminated\r\n---\r\n# Chapter\r\n")).toEqual({
      body: "# Chapter\r\n", frontmatter: {}, error: expect.any(String),
    });
  });

  it.each(["---\n----\nChapter", "---\ntitle: value\n---suffix\nChapter", "Prologue\n---\ntitle: value\n---"])(
    "leaves text without a complete opening metadata block intact (%j)",
    (body) => expect(splitFrontmatter(body)).toEqual({ body, frontmatter: {} }),
  );
});

it("keeps empty chapters in reading order and diagnoses duplicate and missing targets", () => {
  const main = "book.md";
  const records = new Map(Object.entries({
    [main]: "# Root {#sec-same}\n\n![[empty]]\n\n![[absent]]\n\n![[chapter]]",
    "empty.md": "\uFEFF---\r\ntitle: Empty chapter\r\n---\r\n",
    "chapter.md": "###### Deep {#sec-same}\n\nRead @sec-same and @sec-absent.[^n]\n\n[^n]: See @sec-same.",
  }).map(([path, text]) => [path, { path, ...splitFrontmatter(text) }]));
  const input = { main, records, links: collectionLinks(new Set(records.keys()), new Set<string>()), filePaths: new Set<string>(), library: new Map(), styles, locales };
  const assembled = new ManuscriptAssembler().assemble(input);
  expect(assembled.order).toEqual([main, "empty.md", "chapter.md"]);
  expect(assembled.diagnostics.map(d => [d.record, d.copy?.code])).toEqual(expect.arrayContaining([
    [main, "embed-missing"], ["chapter.md", "label-duplicate"], ["chapter.md", "label-missing"],
  ]));
  expect(assembled.sources.get("/chapter.typ")).toContain("#writer-sec-ref(<sec-same>, supplement: [Section]);");

  const bundle = materialize(input);
  expect(bundle.problems).toEqual(["The embed ![[absent]] in book.md was left out."]);
  expect(splitFrontmatter(bundle.markdown).body.trim()).toBe(
    "# Root {#sec-same}\n\n\n\n\n\n###### Deep {#sec-same}\n\nRead @sec-same and @sec-absent.[^n]\n\n[^n]: See @sec-same.",
  );
});
