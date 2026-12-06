// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ManuscriptAssembler } from "@mdbase-writer/core";
import { collectionLinks } from "@mdbase-writer/core/testing";
import { expect, it } from "vitest";

import { fixesFor } from "./fixes.js";

it("offers to name an image written from the collection root from the root", () => {
  const main = "manuscripts/paper.md";
  const body = "# Paper\n\n![figures/reef.png](figures/reef.png){#fig-reef}\n";
  const { diagnostics } = new ManuscriptAssembler().inspect({
    main, records: new Map([[main, { path: main, frontmatter: {}, body }]]),
    links: collectionLinks([main], ["figures/reef.png"]), filePaths: new Set(["figures/reef.png"]),
    styles: new Map(), locales: new Map(), library: new Map(),
  });
  const found = diagnostics.find((d) => d.copy?.code === "image-root-relative");
  const rooted = found && { ...found, origin: "writer" as const };
  expect(rooted).toMatchObject({ severity: "warning", rewrite: { text: "figures/reef.png", replacement: "/figures/reef.png" } });
  const view = new EditorView({ state: EditorState.create({ doc: body }) });
  try {
    const [fix, ...rest] = fixesFor(rooted!, { library: new Map(), labels: new Map() } as never);
    expect(rest).toEqual([]);
    expect(fix?.name).toBe("/figures/reef.png");
    fix!.apply(view, rooted!.from, rooted!.to);
    // Only the destination changes, not the caption that repeats it.
    expect(view.state.doc.toString()).toBe("# Paper\n\n![figures/reef.png](/figures/reef.png){#fig-reef}\n");
  } finally {
    view.destroy();
  }
});
