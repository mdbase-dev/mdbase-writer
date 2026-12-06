import { describe, expect, it } from "vitest";
import { PathIndex, pathIndex } from "../src/records.js";

describe("path indexes", () => {
  it("finds a file name only when it is unique, ignoring case", () => {
    const index = new PathIndex(["one/a.md", "two/A.md", "other/unique.MD", "figures/Plot.PNG"]);
    expect(index.uniqueBasename("a.md")).toBeNull();
    expect(index.uniqueBasename("unique.md")).toBe("other/unique.MD");
    expect(index.uniqueBasename("plot.png")).toBe("figures/Plot.PNG");
    expect(index.uniqueBasename("missing.md")).toBeNull();
    expect(index.size).toBe(4);
  });

  it("shares only immutable array generations", () => {
    const paths = Object.freeze(["one/a.md"]);
    const before = pathIndex(paths);
    expect(pathIndex(paths)).toBe(before);
    const after = pathIndex(Object.freeze([...paths, "two/a.md"]));
    expect(after).not.toBe(before);
    expect(before.uniqueBasename("a.md")).toBe("one/a.md");
    expect(after.uniqueBasename("a.md")).toBeNull();
  });
});
