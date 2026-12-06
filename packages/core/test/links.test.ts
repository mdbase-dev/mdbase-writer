import { describe, expect, it } from "vitest";
import { answerEntries, answersFrom, fieldLinkOccurrence, LinkLookup, linkOccurrence } from "../src/links.js";
import { settingFile } from "../src/meta.js";

describe("link occurrences", () => {
  it("asks about a link as it was written: a wikilink, or a Markdown destination", () => {
    expect(linkOccurrence("chapters/one", true)).toBe("[[chapters/one]]");
    expect(linkOccurrence("figures/plot.png", false)).toBe("[](figures/plot.png)");
    // Angle brackets keep a destination with spaces or parentheses exactly.
    expect(linkOccurrence("my plot (2).png", false)).toBe("[](<my plot (2).png>)");
  });

  it("reads a field's link: a wikilink, a Markdown link or a bare path", () => {
    expect(fieldLinkOccurrence("[[sources/badiou|Being and Event]]")).toBe("[[sources/badiou]]");
    expect(fieldLinkOccurrence("[[badiou#chapter-1]]")).toBe("[[badiou]]");
    expect(fieldLinkOccurrence("[Being](../sources/badiou.md)")).toBe("[](../sources/badiou.md)");
    expect(fieldLinkOccurrence(" sources/badiou.md ")).toBe("[](sources/badiou.md)");
  });
});

describe("looking up answers", () => {
  it("reads the collection's answers and remembers the links still to ask about", () => {
    const answers = answersFrom([
      ["book.md", "[[one]]", { kind: "record", path: "chapters/one.md" }],
      ["book.md", "[](plot.png)", { kind: "file", path: "plot.png" }],
      ["book.md", "[[gone]]", null],
    ]);
    const links = new LinkLookup(answers);
    expect(links.record("book.md", "[[one]]")).toBe("chapters/one.md");
    expect(links.file("book.md", "[[one]]")).toBeNull();
    expect(links.file("book.md", "[](plot.png)")).toBe("plot.png");
    expect(links.record("book.md", "[[gone]]")).toBeNull();
    expect(links.answered("book.md", "[[gone]]")).toBe(true);
    expect(links.pending.size).toBe(0);
    expect(links.record("book.md", "[[two]]")).toBeNull();
    expect(links.record("chapters/one.md", "[[three]]")).toBeNull();
    expect(links.pending).toEqual(new Map([["book.md", new Set(["[[two]]"])], ["chapters/one.md", new Set(["[[three]]"])]]));
    expect(answersFrom(answerEntries(answers))).toEqual(answers);
  });
});

describe("files the settings name", () => {
  const files = new Set(["styles/apa.csl", "manuscripts/refs.bib", "only.typ", "a/same.bib", "b/same.bib"]);
  it("finds a collection path, a path from the manuscript's folder, or a unique file name", () => {
    expect(settingFile("styles/apa.csl", "manuscripts/paper.md", files)).toBe("styles/apa.csl");
    expect(settingFile("/styles/apa.csl", "manuscripts/paper.md", files)).toBe("styles/apa.csl");
    expect(settingFile("refs.bib", "manuscripts/paper.md", files)).toBe("manuscripts/refs.bib");
    expect(settingFile("only.typ", "manuscripts/paper.md", files)).toBe("only.typ");
    expect(settingFile("same.bib", "manuscripts/paper.md", files)).toBeNull();
    expect(settingFile("missing/refs.bib", "manuscripts/paper.md", files)).toBeNull();
  });
});
