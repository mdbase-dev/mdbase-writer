import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { materialize, splitFrontmatter } from "@mdbase-writer/core";
import { expect, it } from "vitest";
import { collectionLinks } from "@mdbase-writer/core/testing";

const root = resolve(import.meta.dirname, "../..");

it("preserves literal punctuation, Unicode, headings and footnote links in Pandoc HTML and Word", { timeout: 120_000 }, async () => {
  const { createPandocInstance } = (await import(resolve(root, "node_modules/pandoc-wasm/src/core.js"))) as typeof import("pandoc-wasm/core");
  const wasm = readFileSync(resolve(root, "node_modules/pandoc-wasm/src/pandoc.wasm"));
  const pandoc = await createPandocInstance(Uint8Array.from(wasm).buffer);
  const main = "book.md";
  const literal = `A & B <reef> > "quoted" 'single' · Écume · العربية · 🐚`;
  const records = new Map(Object.entries({
    [main]: "# Overview {#sec-overview}\n\n![[empty]]\n\n![[chapter]]\n\n![[missing]]",
    "empty.md": "",
    "chapter.md": `###### Deep {#sec-deep}\n\n\`${literal}\`[^boundary]\n\n[^boundary]: Back to @sec-overview and @sec-deep.`,
  }).map(([path, text]) => [path, { path, ...splitFrontmatter(text) }]));
  const bundle = materialize({
    main, records, links: collectionLinks(records.keys()), filePaths: new Set(),
    library: new Map(), styles: new Map(), crossReferences: "resolved",
  });

  expect(bundle.problems).toEqual(["The embed ![[missing]] in book.md was left out."]);
  expect(bundle.markdown).toContain("###### 1.0.0.0.0.1 Deep {#sec-deep}");
  expect(bundle.markdown).toContain("[^boundary]: Back to [Section 1](#sec-overview) and [Section 1.0.0.0.0.1](#sec-deep).");

  // HTML is generated from the exported Markdown bundle, as a downstream Pandoc format.
  const html = await pandoc.convert({ from: "markdown", to: "html5" }, bundle.markdown, {});
  expect(html.stderr).toBe("");
  expect(html.stdout).toMatch(/<code>A &amp; B &lt;reef&gt; &gt; (?:"|&quot;)quoted(?:"|&quot;) (?:'|&#39;|&#x27;|&apos;)single(?:'|&#39;|&#x27;|&apos;) · Écume · العربية · 🐚<\/code>/);
  expect(html.stdout).not.toContain("<reef>");
  expect(html.stdout).toMatch(/<h6 id="sec-deep">\s*1\.0\.0\.0\.0\.1 Deep<\/h6>/);
  expect(html.stdout.replace(/\s+/g, " ")).toContain(
    'Back to <a href="#sec-overview">Section 1</a> and <a href="#sec-deep">Section 1.0.0.0.0.1</a>',
  );

  const word = await pandoc.convert(
    { from: "markdown", to: "docx", standalone: true, "output-file": "manuscript.docx" },
    bundle.markdown,
    {},
  );
  expect(word.stderr).toBe("");
  const docx = word.files["manuscript.docx"];
  expect(docx).toBeDefined();
  const roundTrip = await pandoc.convert(
    { from: "docx", to: "plain", "input-files": ["manuscript.docx"] },
    null,
    { "manuscript.docx": docx! },
  );
  expect(roundTrip.stderr).toBe("");
  const text = roundTrip.stdout.replace(/\s+/g, " ");
  expect(text).toContain(literal);
  expect(text).toContain("1.0.0.0.0.1 Deep");
  expect(text).toContain("Back to Section 1 and Section 1.0.0.0.0.1.");
});
