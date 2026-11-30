import { describe, expect, it } from "vitest";

import { locatorAsTyped, locatorAsWritten, readCluster, writeCluster } from "../src/cite-items.js";

describe("a citation's items as written", () => {
  it("splits each item at its key and keeps the rest to the letter", () => {
    expect(readCluster("see @darwin42, pp. 12-14, emphasis added; -@lyell30; cf. @white89 passim")).toEqual([
      { lead: "see ", key: "darwin42", detail: "pp. 12-14, emphasis added" },
      { lead: "-", key: "lyell30", detail: "" },
      { lead: "cf. ", key: "white89", detail: "passim" },
    ]);
  });
  it("is not a citation when an item has no key", () => {
    expect(readCluster("@a; and others")).toBeNull();
    expect(readCluster("@a;")).toBeNull();
  });
  it("writes back what it read", () => {
    for (const inner of ["@a", "see @a, p. 12; -@b", "@a, ch. 3, emphasis added; cf. @b, 14"]) expect(writeCluster(readCluster(inner)!)).toBe(inner);
  });
  it("changes one item's page and leaves the others alone", () => {
    const items = readCluster("see @a, p. 12; -@b, emphasis added")!;
    expect(writeCluster(items.map((item, i) => (i === 0 ? { ...item, detail: "" } : item)))).toBe("see @a; -@b, emphasis added");
    expect(writeCluster(items.map((item, i) => (i === 1 ? { ...item, detail: locatorAsWritten("7") } : item)))).toBe("see @a, p. 12; -@b, p. 7");
    expect(writeCluster([...items, { lead: "", key: "c", detail: "" }])).toBe("see @a, p. 12; -@b, emphasis added; @c");
  });
});

describe("a typed locator", () => {
  it("reads a bare number or range as a page and keeps anything else as typed", () => {
    expect(locatorAsWritten(" 12 ")).toBe("p. 12");
    expect(locatorAsWritten("12-14, emphasis added")).toBe("p. 12-14, emphasis added");
    expect(locatorAsWritten("ch. 3")).toBe("ch. 3");
    expect(locatorAsWritten("xii")).toBe("xii");
    expect(locatorAsWritten("  ")).toBe("");
  });
  it("shows a written page as it would be typed again", () => {
    expect(locatorAsTyped("p. 12")).toBe("12");
    expect(locatorAsTyped("pp. 12-14, emphasis added")).toBe("12-14, emphasis added");
    expect(locatorAsTyped("ch. 3")).toBe("ch. 3");
    expect(locatorAsTyped("passim")).toBe("passim");
    for (const typed of ["12", "12-14", "ch. 3", "passim", ""]) expect(locatorAsTyped(locatorAsWritten(typed))).toBe(typed);
  });
});
