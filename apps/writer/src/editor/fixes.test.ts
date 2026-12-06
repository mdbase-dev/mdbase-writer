import { ManuscriptAssembler, splitFrontmatter } from "@mdbase-writer/core";
import { describe, expect, it } from "vitest";

import type { LibraryEntry } from "../backend/types.js";
import { editDistance, suggestionsFor } from "./fixes.js";
import { labelTargets, type LabelTarget } from "./insight.js";
import { collectionLinks } from "@mdbase-writer/core/testing";

const entry = (key: string, family: string, title: string, year: number): LibraryEntry => ({
  key,
  title,
  path: `sources/${key}.md`,
  item: { id: key, title, author: [{ family, given: "A." }], issued: { "date-parts": [[year]] } },
});
const library = new Map(
  [
    entry("agambenBartleby99", "Agamben", "Bartleby, or on contingency", 1999),
    entry("agambenPotentialities99", "Agamben", "Potentialities", 1999),
    entry("badiouBeing07", "Badiou", "Being and Event", 2007),
  ].map((e) => [e.key, e]),
);
const label = (text: string): LabelTarget => ({ record: "paper.md", offset: 0, text });
const labels = new Map([
  ["fig-results", label("Results")],
  ["sec-results", label("Results")],
  ["sec-intro", label("Introduction")],
]);

describe("editDistance", () => {
  it("counts insertions, deletions and substitutions, ignoring case", () => {
    expect(editDistance("kitten", "sitting")).toBe(3);
    expect(editDistance("Badiou", "badiou")).toBe(0);
    expect(editDistance("", "abc")).toBe(3);
  });
  it("preserves UTF-16 distances after Unicode case folding", () => {
    expect(editDistance("İ", "i\u0307")).toBe(0);
    expect(editDistance("𠮷", "")).toBe(2);
    expect(editDistance("café", "cafe\u0301")).toBe(2);
    expect(editDistance("𠮷a", "𠮷b")).toBe(1);
  });

  it("handles long shared prefixes and suffixes around a short edit", () => {
    const shared = "研究".repeat(10_000);
    expect(editDistance(shared + "ABC" + shared, shared + "bc" + shared)).toBe(1);
    expect(editDistance("", "")).toBe(0);
  });

});

describe("suggestionsFor", () => {
  it("offers citekeys a typo away", () => {
    expect(suggestionsFor({ kind: "citekey", key: "badiouBeing7" }, { library, labels })[0]).toBe("badiouBeing07");
  });

  it("offers sources a key finds by author and year", () => {
    expect(suggestionsFor({ kind: "citekey", key: "agamben99" }, { library, labels })).toEqual(["agambenBartleby99", "agambenPotentialities99"]);
  });

  it("offers nothing for a key like no source", () => {
    expect(suggestionsFor({ kind: "citekey", key: "nosuch" }, { library, labels })).toEqual([]);
  });

  it("prefers labels of the same kind", () => {
    expect(suggestionsFor({ kind: "label", key: "fig-result" }, { library, labels })).toEqual(["fig-results", "sec-results"]);
    expect(suggestionsFor({ kind: "label", key: "sec-intr" }, { library, labels })).toEqual(["sec-intro"]);
  });

  it("keeps matches at the cutoff and excludes candidates one edit farther away", () => {
    const labels = new Map(["abXYZ", "abXYe", "abcd", "abcdefg", "abcdefgh"].map(key => [key, label(key)]));
    expect(suggestionsFor({ kind: "label", key: "abcde" }, { library, labels })).toEqual(["abcd", "abcdefg", "abXYe"]);
    expect(suggestionsFor({ kind: "citekey", key: "??" }, { library: new Map(), labels })).toEqual([]);
  });

  it("fills the remaining places with distinct metadata matches after spelling matches", () => {
    const rows = [
      entry("résume", "A", "Résumé", 2001), entry("LongSourceB", "B", "Résumé", 2002),
      entry("LongSourceC", "C", "Résumé", 2003),
    ];
    const library = new Map(rows.map(row => [row.key, row]));
    expect(suggestionsFor({ kind: "citekey", key: "résumé" }, { library, labels })).toEqual(rows.map(row => row.key));
  });

  it("suggests nested heading labels from diagnostics even with malformed manuscript input", () => {
    const main = "paper.md";
    const parsed = splitFrontmatter("---\ntitle: [broken\n---\n# Étude {#sec-étude}\n\n### 結果 {#sec-結果}\n\nSee @sec-結菓 and [@; ].");
    expect(parsed.error).toBeDefined();
    const labels = new Map(labelTargets(main, parsed.body));
    const { diagnostics } = new ManuscriptAssembler().inspect({
      main, records: new Map([[main, { path: main, ...parsed }]]),
      links: collectionLinks([main]), filePaths: new Set(), styles: new Map(), locales: new Map(), library: new Map(),
    });
    const unknown = diagnostics.flatMap(d => d.unknown ? [d.unknown] : []);
    expect(unknown).toEqual([{ kind: "label", key: "sec-結菓" }]);
    expect(suggestionsFor(unknown[0]!, { library, labels })[0]).toBe("sec-結果");
  });
});
