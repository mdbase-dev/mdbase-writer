import { expect, it } from "vitest";

import { Citeproc, ManuscriptAssembler, parseCiteItem, type CslItem } from "../src/index.js";
import { loadStyles, locales } from "./helpers.js";
import { collectionLinks } from "../src/testing.js";

const styles = loadStyles();
const issued = { "date-parts": [[2020]] };
const lead = { family: "García", given: "María" };
const library = new Map<string, CslItem>([
  ["無名", { id: "無名", type: "book", title: "Anonymous study" }],
  ["alpha", { id: "alpha", type: "book", title: "Alpha", author: [lead], issued }],
  ["beta", { id: "beta", type: "book", title: "Beta", author: [lead], issued }],
  ["team", { id: "team", type: "book", title: "Team", author: [{ family: "佐藤", given: "葵" }, lead, { family: "Haddad", given: "Nour" }], issued }],
]);

it("formats sparse sources, disambiguates same-author years, and suppresses authors on request", () => {
  const cases = [
    ["@無名", expect.stringMatching(/Anonymous study.*n\.d\./i)],
    ["@beta", "(García, 2020b)"],
    ["@alpha", "(García, 2020a)"],
    ["-@alpha", "(2020a)"],
    ["@team", "(佐藤 et al., 2020)"],
  ] as const;
  // Shuffle citation order reproducibly. APA year suffixes follow bibliography order.
  const shuffled = [...cases];
  let seed = 0x5eed;
  for (let i = shuffled.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  const requests = shuffled.map(([text]) => {
    const item = parseCiteItem(text);
    if (!item) throw new Error(`Invalid test citation ${text}`);
    return { items: [item], noteIndex: 0 };
  });
  const result = new Citeproc(styles.get("apa")!, locales, library).process(requests);
  expect(result.strings).toEqual(shuffled.map(([, expected]) => expected));
  const entries = new Map(result.bibliography.entries.map(entry => [entry.key, entry.body]));
  expect([...entries.keys()].sort()).toEqual(["alpha", "beta", "team", "無名"]);
  expect(entries.get("無名")).toMatch(/Anonymous study.*n\.d\./i);
  expect(entries.get("team")).toContain("Haddad");
});

it("reports a broken Unicode citekey without adding it to the bibliography", () => {
  const main = "book.md";
  const records = new Map([[main, { path: main, frontmatter: { csl: "apa" }, body: "Read [@無名] and [@未登録]." }]]);
  const result = new ManuscriptAssembler().assemble({
    main, records, links: collectionLinks(new Set(records.keys()), new Set()), filePaths: new Set(), library, styles, locales,
  });
  expect(result.diagnostics.map(d => d.copy)).toEqual([{ code: "citekey-missing", values: ["未登録"] }]);
  expect(result.sources.get("/book.typ")).toContain('#missing("未登録");');
  expect(result.debug.bibliography.map(entry => entry.key)).toEqual(["無名"]);
});
