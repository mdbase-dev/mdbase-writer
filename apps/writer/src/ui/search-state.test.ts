import { expect, it } from "vitest";
import type { LibraryEntry } from "../backend/types.js";
import { searchLibrary } from "../editor/library-search.js";
import { searchManuscript } from "./search.js";

const tokens = [
  { query: "étude", body: "ÉTUDE" },
  { query: "σ", body: "ς" },
  { query: "🧭", body: "🧭" },
  { query: "[a+b]?", body: "[A+B]?" },
  { query: "two words", body: "TWO\t\nWORDS" },
  { query: "i", body: "İ", excludesMatch: true },
] as const;

function random(seed: number) {
  return (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * limit);
  };
}

it.each([19, 67, 313])("searches only the current manuscript after edit bursts (seed %i)", seed => {
  const pick = random(seed);
  const records = new Map<string, number[]>();
  for (let step = 0; step < 60; step++) {
    for (let edit = 0; edit < 4; edit++) {
      const path = `chapter-${pick(7)}.md`;
      if (pick(4) === 0) records.delete(path);
      else records.set(path, Array.from({ length: 1 + pick(10) }, () => pick(tokens.length)));
    }
    const order = [...records.keys()].reverse();
    // Build the expected UTF-16 spans from the fixture tokens, without searching the text.
    const bodies = new Map(order.map(path => [path, records.get(path)!.map(token => tokens[token]!.body).join(" | ")]));
    for (const [target, token] of tokens.entries()) {
      const all = order.flatMap(record => {
        let from = 0;
        return records.get(record)!.flatMap(value => {
          const start = from;
          const to = start + tokens[value]!.body.length;
          from = to + 3;
          return value === target && !("excludesMatch" in token) ? [{ record, from: start, to }] : [];
        });
      });
      const limit = pick(8);
      const context = `seed ${seed}, step ${step}, query ${token.query}, limit ${limit}`;
      const result = searchManuscript(token.query, [...order, "removed.md"], path => bodies.get(path), limit);
      expect(result.total, context).toBe(all.length);
      expect(result.truncated, context).toBe(all.length > limit);
      expect(result.groups.flatMap(group => group.hits.map(({ record, from, to }) => ({ record, from, to }))), context)
        .toEqual(all.slice(0, limit));
      for (const group of result.groups) {
        for (const hit of group.hits) {
          expect(group.record, context).toBe(hit.record);
          expect(bodies.get(hit.record)!.slice(hit.from, hit.to), context).toBe(token.body);
        }
      }
    }
  }
});

it.each([19, 67, 313])("filters the latest library snapshot and keeps cached snapshots isolated (seed %i)", seed => {
  const pick = random(seed);
  const rows = new Map<number, LibraryEntry>();
  const titles = ["Café — first edition", "Cafe\u0301 — revised", "研究 (rev.)", "A+B?"];
  const queries = [
    { text: "cafe", titles: [0, 1] },
    { text: "研究,(rev.)", titles: [2] },
    { text: "a+b?", titles: [3] },
    { text: "CAFÉ;2024", titles: [0, 1] },
    { text: "missing", titles: [] },
  ];
  let library: readonly LibraryEntry[] = [];
  for (let step = 0; step < 60; step++) {
    const previous = library;
    const oldMatches = searchLibrary(previous, "café");
    for (let edit = 0; edit < 3; edit++) {
      const id = pick(9);
      if (pick(4) === 0) rows.delete(id);
      else {
        const key = `ref-${id}`;
        const title = titles[pick(titles.length)]!;
        rows.set(id, {
          key, title, path: `sources/${key}.md`,
          item: { id: key, title, author: [{ family: `Author ${id}` }], issued: { "date-parts": [[2024]] } },
        });
      }
    }
    library = [...rows.values()];
    for (const query of queries) {
      const preferred = new Set(library.filter(() => pick(2) === 0).map(row => row.key));
      const limit = pick(6);
      const expected = [...rows.keys()].sort((a, b) => a - b)
        .map(id => rows.get(id)!)
        .filter(row => query.titles.some(index => titles[index] === row.title));
      const ranked = [...expected.filter(row => preferred.has(row.key)), ...expected.filter(row => !preferred.has(row.key))];
      expect(searchLibrary(library, query.text, limit, preferred), `seed ${seed}, step ${step}, query ${query.text}`)
        .toEqual(ranked.slice(0, limit));
    }
    expect(searchLibrary(previous, "café"), `seed ${seed}, step ${step}, prior snapshot`).toEqual(oldMatches);
  }
});
