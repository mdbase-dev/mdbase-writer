import { afterEach, expect, it, vi } from "vitest";
import { createDemoBackend } from "./demo.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("keeps the demo's figures in its collection, where links to them resolve", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
  vi.stubGlobal("fetch", vi.fn(async () => new Response(svg)));
  const backend = await createDemoBackend();
  try {
    const index = await backend.index();
    expect(index.ok && index.value.filePaths).toContain("manuscripts/figures/reef-stages.svg");
    expect(await backend.resolveLinks("manuscripts/slow-change.md", ["[](figures/reef-stages.svg)", "[[slow-change]]", "[[missing]]"])).toEqual({
      ok: true,
      value: [{ kind: "file", path: "manuscripts/figures/reef-stages.svg" }, { kind: "record", path: "manuscripts/slow-change.md" }, null],
    });
    const bytes = await backend.readFile("manuscripts/figures/reef-stages.svg");
    expect(bytes.ok && new TextDecoder().decode(bytes.value)).toBe(svg);
  } finally {
    backend.dispose();
  }
});
