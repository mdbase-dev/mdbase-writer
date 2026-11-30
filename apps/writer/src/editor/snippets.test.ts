import { describe, expect, it } from "vitest";

import { calloutSnippet, equationSnippet, figureSnippet, nextFootnoteId, pagebreakSnippet, proofSnippet, subfiguresSnippet, tableSnippet, theoremSnippet, uniqueLabel } from "./snippets.js";
import { translateRecord } from "@mdbase-writer/core/translate";

describe("insert snippets", () => {
  it("labels a figure after its file and selects the caption", () => {
    const s = figureSnippet("figures/Reef Stages.png", new Set());
    expect(s.text).toBe("![Caption](figures/Reef Stages.png){#fig-reef-stages}");
    expect(s.text.slice(s.select[0], s.select[1])).toBe("Caption");
  });
  it("numbers a label that is already taken", () => {
    expect(uniqueLabel("fig-reef", new Set(["fig-reef", "fig-reef-2"]))).toBe("fig-reef-3");
    expect(tableSnippet(new Set(["tbl-table"])).text).toContain("{#tbl-table-2}");
    expect(equationSnippet(new Set()).text).toMatch(/^\$\$\n.*\n\$\$ \{#eq-equation\}$/s);
  });
  it("gives the next footnote the number after the highest in the text", () => {
    expect(nextFootnoteId("")).toBe("1");
    expect(nextFootnoteId("a[^1] b[^3]\n\n[^1]: x\n[^3]: y\n[^note]: z")).toBe("4");
  });
});

describe("Quarto block snippets", () => {
  const taken = new Set(["thm-theorem", "nte-note"]);
  it("label theorems and callouts uniquely and select what is written next", () => {
    const theorem = theoremSnippet(taken);
    expect(theorem.text).toBe("::: {#thm-theorem-2}\nStatement.\n:::");
    expect(theorem.text.slice(...theorem.select)).toBe("Statement.");
    expect(calloutSnippet(taken).text).toBe("::: {.callout-note #nte-note-2}\nText of the note.\n:::");
    expect(proofSnippet().text.slice(...proofSnippet().select)).toBe("Proof.");
    const panels = subfiguresSnippet(new Set());
    expect(panels.text.slice(...panels.select)).toBe("Left");
    expect(pagebreakSnippet()).toEqual({ text: "{{< pagebreak >}}", select: [17, 17] });
  });

  it("are Markdown the translator reads without problems", () => {
    for (const snippet of [theoremSnippet(taken), proofSnippet(), calloutSnippet(taken), pagebreakSnippet()]) {
      expect(translateRecord(`${snippet.text}\n`, { markers: false }).diagnostics).toEqual([]);
    }
  });
});
