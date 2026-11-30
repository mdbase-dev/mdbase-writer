import { describe, expect, it } from "vitest";

import type { LibraryEntry, SourceAnnotation } from "../backend/types.js";
import { queryWords, searchHighlights, snippet, sourceImprint, sourceNames } from "./highlights.js";

const entry = (key: string, item: Record<string, unknown> = {}): LibraryEntry => ({ key, title: key, path: `sources/${key}.md`, item: { id: key, ...item } });
const note = (path: string, quote: string | null, text = ""): SourceAnnotation => ({ path, source: "sources/a.md", quote, note: text });
const shown = (passage: string, query: string, length?: number) => snippet(passage, queryWords(query), length).map((part) => (part.match ? `[${part.text}]` : part.text)).join("");

describe("what a source shows beyond its title", () => {
  it("names everyone a source is by, and its editors when it has no authors", () => {
    expect(sourceNames(entry("a", { author: [{ family: "Darwin", given: "Charles" }, { literal: "Royal Society" }] }))).toBe("Charles Darwin, Royal Society");
    expect(sourceNames(entry("a", { editor: [{ family: "Browne", given: "Janet" }] }))).toBe("Janet Browne");
    expect(sourceNames(entry("a"))).toBe("");
  });

  it("says where it was published, from what the record holds", () => {
    expect(sourceImprint(entry("a", { "container-title": "Geological Magazine", volume: 12, issue: "3", page: "45–67" }))).toBe("Geological Magazine 12(3), 45–67");
    expect(sourceImprint(entry("a", { publisher: "John Murray", "publisher-place": "London" }))).toBe("John Murray, London");
    expect(sourceImprint(entry("a", { "container-title": "Essays", publisher: "Polity Press", "event-place": "Cambridge" }))).toBe("Essays · Polity Press, Cambridge");
    expect(sourceImprint(entry("a"))).toBe("");
  });
});

describe("searching highlights", () => {
  const a = entry("a"), b = entry("b");
  const loaded = new Map([
    [a.path, [note("n/1.md", "Worms have played a part in history."), note("n/2.md", "The coral réefs grow slowly.", "Compare with worms."), note("n/3.md", null, "Unrelated.")]],
    [b.path, [note("n/4.md", "Slow causes, as with worms.")]],
  ]);

  it("finds every matching highlight or note of every source, whatever the accents or case", () => {
    expect(searchHighlights([a, b], loaded, "WORMS").map((hit) => hit.annotation.path)).toEqual(["n/1.md", "n/2.md", "n/4.md"]);
    expect(searchHighlights([a, b], loaded, "reefs worms").map((hit) => hit.annotation.path)).toEqual(["n/2.md"]);
    expect(searchHighlights([b, a], loaded, "worms", 2).map((hit) => hit.entry.key)).toEqual(["b", "a"]);
    expect(searchHighlights([a, b], loaded, "  ")).toEqual([]);
  });

  it("shows a passage around the first word found, with the words marked", () => {
    expect(shown("Worms have played a part.", "worms part")).toBe("[Worms] have played a [part].");
    const long = `${"Earlier words that do not matter. ".repeat(6)}Then the worms turned the soil over, slowly. ${"Later words. ".repeat(20)}`;
    const cut = shown(long, "worms", 80);
    expect(cut.startsWith("…")).toBe(true);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut).toContain("the [worms] turned");
    expect(cut.length).toBeLessThan(100);
  });

  it("cuts a passage without the words from its start, and marks nothing it cannot place", () => {
    expect(shown("A long passage about something else entirely, running on.", "worms", 30)).toBe("A long passage about something…");
    expect(shown("The ﬁrst worms.", "worms")).toBe("The ﬁrst worms.");
  });
});
