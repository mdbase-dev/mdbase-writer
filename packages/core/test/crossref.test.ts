import { describe, expect, it } from "vitest";

import { resolveCrossReferences } from "../src/index.js";

const doc = `# Intro {#sec-intro}

See @fig-site, [see @tbl-data; @eq-energy] and @sec-method; cite [@smith20, 4] and @smith20 as before.[^n]

[^n]: Also @fig-site.

![Site plan](media/site.svg){#fig-site width=60%}

| a | b |
|---|---|
| 1 | 2 |

: Data {#tbl-data}

$$E = mc^2$$ {#eq-energy}

# Aside {.unnumbered}

## Method {#sec-method}

\`@fig-site\` and a mail@fig-site.org stay.

![Unlabelled](media/x.png)
`;

describe("resolveCrossReferences", () => {
  const { markdown, targets } = resolveCrossReferences(doc, "en-US");

  it("numbers targets as the templates do", () => {
    expect(Object.fromEntries(targets)).toEqual({
      "sec-intro": { kind: "sec", number: "1" },
      "fig-site": { kind: "fig", number: "1" },
      "tbl-data": { kind: "tbl", number: "1" },
      "eq-energy": { kind: "eq", number: "1" },
      // The unnumbered heading does not advance the count.
      "sec-method": { kind: "sec", number: "1.1" },
    });
  });

  it("writes references as linked text, leaving citations, code and addresses alone", () => {
    // A prefix stands in for the name, as in Quarto.
    expect(markdown).toContain("See [Figure 1](#fig-site), [see 1](#tbl-data), [Equation 1](#eq-energy) and [Section 1.1](#sec-method);");
    expect(markdown).toContain("cite [@smith20, 4] and @smith20 as before.");
    expect(markdown).toContain("[^n]: Also [Figure 1](#fig-site).");
    expect(markdown).toContain("`@fig-site` and a mail@fig-site.org stay.");
  });

  it("writes section numbers into numbered headings", () => {
    expect(markdown).toMatch(/^# 1 Intro \{#sec-intro\}$/m);
    expect(markdown).toMatch(/^# Aside \{\.unnumbered\}$/m);
    expect(markdown).toMatch(/^## 1\.1 Method \{#sec-method\}$/m);
  });

  it("puts numbers in captions and equations, keeping their ids", () => {
    expect(markdown).toContain("![Figure 1: Site plan](media/site.svg){#fig-site width=60%}");
    expect(markdown).toContain(": [Table 1: Data]{#tbl-data}");
    expect(markdown).toContain("[$$E = mc^2 \\qquad (1)$$]{#eq-energy}");
    expect(markdown).toContain("![Unlabelled](media/x.png)");
  });

  it("uses the document language's words", () => {
    expect(resolveCrossReferences(doc, "de-DE").markdown).toContain("See [Abbildung 1](#fig-site)");
  });
});

it("numbers headings that begin with a reference and preserves mixed citations and code", () => {
  const { markdown } = resolveCrossReferences(
    "# First {#sec-first}\n\n## [@sec-first]\n\n\`[@sec-first]\` and [@sec-first; @writer2020]. Then @sec-first.\n",
    "en",
  );
  expect(markdown).toBe(
    "# 1 First {#sec-first}\n\n## 1.1 [Section 1](#sec-first)\n\n\`[@sec-first]\` and [@sec-first; @writer2020]. Then [Section 1](#sec-first).\n",
  );
});

it("preserves inline code and math in table cells, lists and continued footnotes", () => {
  const body = [
    "# Study {#sec-a}",
    "| Plain | Protected |\n|---|---|\n| @sec-a | *`@sec-a`* and $@sec-a$ |",
    "> - See @sec-a and keep `@sec-a`.",
    "[^n]: See @sec-a.\n    The equation $@sec-a$ stays literal.",
  ].join("\n\n");
  expect(resolveCrossReferences(body, "en").markdown).toBe([
    "# 1 Study {#sec-a}",
    "| Plain | Protected |\n|---|---|\n| [Section 1](#sec-a) | *`@sec-a`* and $@sec-a$ |",
    "> - See [Section 1](#sec-a) and keep `@sec-a`.",
    "[^n]: See [Section 1](#sec-a).\n    The equation $@sec-a$ stays literal.",
  ].join("\n\n"));
});

it("numbers unlabelled headings without rewriting unresolved references or citations", () => {
  const body = "# Study\n\nSee @sec-missing and [see @García, pp. 3–4].\n\n## Aside {.unnumbered}";
  const { markdown, targets } = resolveCrossReferences(body, "en");
  expect(markdown).toBe(body.replace("# Study", "# 1 Study"));
  expect(targets.size).toBe(0);
});
