import { describe, expect, it } from "vitest";

import { placeInsertion } from "./insertion.js";

/** `doc` with `|` for the cursor (or `|…|` around a selection), after `text` is placed in it. */
function placed(text: string, marked: string): string {
  const from = marked.indexOf("|"), rest = marked.slice(from + 1);
  const end = rest.indexOf("|");
  const doc = marked.slice(0, from) + rest.replace("|", "");
  const to = end < 0 ? from : from + end;
  const p = placeInsertion(text, doc, from, to);
  return `${doc.slice(0, p.from)}${p.insert}${doc.slice(p.to)}`;
}

describe("placing text from Sources", () => {
  it("spaces a citation from the word before it, and not from punctuation after it", () => {
    expect(placed("[@a]", "as he argued|.")).toBe("as he argued [@a].");
    expect(placed("[@a]", "as he argued |and so on")).toBe("as he argued [@a] and so on");
    expect(placed("[@a]", "(see |)")).toBe("(see [@a])");
    expect(placed("[@a]", "|")).toBe("[@a]");
  });

  it("spaces a quotation on both sides", () => {
    expect(placed("“Slow change.” [@a, p. 3]", "could not see.|Some of the most")).toBe("could not see. “Slow change.” [@a, p. 3] Some of the most");
    expect(placed("“Slow change.” [@a, p. 3]", "He wrote: |\n\nNext")).toBe("He wrote: “Slow change.” [@a, p. 3]\n\nNext");
    expect(placed("A note of my own.", "First.|Second.")).toBe("First. A note of my own. Second.");
  });

  it("joins a citation placed against another", () => {
    expect(placed("[@b, p. 2]", "as argued [@a, p. 1]|.")).toBe("as argued [@a, p. 1; @b, p. 2].");
    expect(placed("[@b]", "as argued [@a] |")).toBe("as argued [@a; @b]");
    expect(placed("[@c]", "[see @a; @b]|")).toBe("[see @a; @b; @c]");
  });

  it("does not join a source to a citation that already has it, or to a link or a label", () => {
    expect(placed("[@a, p. 9]", "as argued [@a]|")).toBe("as argued [@a] [@a, p. 9]");
    expect(placed("[@a]", "see [the text](https://example.org)|")).toBe("see [the text](https://example.org) [@a]");
    expect(placed("[@a]", "a figure [caption]|")).toBe("a figure [caption] [@a]");
    expect(placed("[@a]", "as |argued| [@b]")).toBe("as [@a] [@b]");
  });

  it("writes nothing when the citation there already says it", () => {
    for (const [text, marked] of [
      ["[@a]", "as argued [@a]|."],
      ["[@a]", "as argued [@a, p. 1] |"],
      ["[@b, p. 2]", "[see @a; @b, p. 2]|"],
    ] as const) {
      expect(placed(text, marked)).toBe(marked.replace("|", ""));
      const at = marked.indexOf("|");
      expect(placeInsertion(text, marked.replace("|", ""), at, at).repeated).toBe(true);
    }
    expect(placed("[@a]", "as argued [@ab]|")).toBe("as argued [@ab; @a]");
    expect(placed("“Slow change.” [@a]", "as argued [@a]|")).toBe("as argued [@a] “Slow change.” [@a]");
  });

  it("gives an embedded quotation lines of its own without piling up blank ones", () => {
    const embed = "\n\n![[annotations/a]]\n\n";
    expect(placed(embed, "One paragraph.|")).toBe("One paragraph.\n\n![[annotations/a]]\n");
    expect(placed(embed, "One paragraph.\n\n|\n\nAnother.")).toBe("One paragraph.\n\n![[annotations/a]]\n\nAnother.");
    expect(placed(embed, "One paragraph. |Another.")).toBe("One paragraph.\n\n![[annotations/a]]\n\nAnother.");
    expect(placed(embed, "|")).toBe("![[annotations/a]]\n");
  });
});
