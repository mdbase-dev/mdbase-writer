// Every bundled layout typesets the sample paper in Writer's world (only
// Writer's fonts and bundled packages, no network) without an error or a
// warning: a warning shows in Writer as a problem with the manuscript, and a
// missing font is one. It also typesets with only Typst's embedded fonts and
// the fonts the layout's Quarto export ships (LAYOUT_FONTS).
//
// Runs when the Typst CLI is installed (TYPST names another binary); CI runs
// it with the Quarto parity test. With WRITER_THUMBNAILS=write (`pnpm
// thumbnails`) it also redraws the layout gallery's thumbnails, the first page
// of each, in apps/writer/public/layouts (made smaller by ImageMagick when it
// is installed).
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BUNDLED_LAYOUTS } from "../src/bundled-layouts.js";
import { LAYOUT_FONTS } from "../src/layouts.js";
import { MAIN, ManuscriptAssembler } from "../src/index.js";
import { fixturesDir, loadFixture, loadLibrary, loadStyles, locales } from "./helpers.js";
import { appDir, fontsDir, writeTypstWorld } from "./typst-world.js";
import { collectionLinks } from "../src/testing.js";

const TYPST = process.env["TYPST"] ?? "typst";
const available = (() => {
  try {
    execFileSync(TYPST, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
if (process.env["QUARTO_PARITY"] === "required" && !available) throw new Error(`Layout rendering needs ${TYPST}.`);

const work = join(new URL(".", import.meta.url).pathname, ".layout-render");

/** Assembles the sample paper in `layout` and compiles it; returns Typst's diagnostics. */
export function renderSample(layout: string, out: string, format: "pdf" | "png" = "pdf", ppi = 144, world = (options: string[]) => options): { status: number | null; stderr: string; output: string } {
  const { records, files } = loadFixture("layout-sample");
  const paper = records.get("paper.md")!;
  records.set("paper.md", { ...paper, frontmatter: { ...paper.frontmatter, template: layout } });
  const assembly = new ManuscriptAssembler().assemble({
    main: "paper.md",
    records,
    links: collectionLinks(new Set(records.keys()), files),
    filePaths: files,
    library: loadLibrary(),
    styles: loadStyles(),
    locales,
  });
  const errors = assembly.diagnostics.filter((d) => d.severity === "error");
  expect(errors, JSON.stringify(errors)).toEqual([]);
  rmSync(out, { recursive: true, force: true });
  const options = world(writeTypstWorld(assembly, out, join(fixturesDir, "layout-sample")));
  const output = join(out, format === "png" ? "page-1.png" : "paper.pdf");
  const result = spawnSync(TYPST, ["compile", ...options, ...(format === "png" ? ["--pages", "1", "--ppi", String(ppi)] : []), join(out, MAIN), output], { encoding: "utf8" });
  return { status: result.status, stderr: result.stderr, output };
}

describe.skipIf(!available)("bundled layouts", () => {
  for (const layout of Object.keys(BUNDLED_LAYOUTS)) {
    it(`typesets the sample paper in ${layout} without warnings`, () => {
      const { status, stderr } = renderSample(layout, join(work, layout));
      expect(stderr).toBe("");
      expect(status).toBe(0);
    }, 120_000);
  }

  for (const layout of Object.keys(BUNDLED_LAYOUTS)) {
    it(`needs no font beyond Typst's own and those the ${layout} layout's Quarto export ships`, () => {
      const out = join(work, `${layout}-export-fonts`);
      const fonts = join(out, ".fonts");
      const { status, stderr } = renderSample(layout, out, "pdf", 144, (options) => {
        mkdirSync(fonts, { recursive: true });
        for (const file of LAYOUT_FONTS[layout] ?? []) copyFileSync(join(fontsDir, file), join(fonts, file));
        // Typst's embedded fonts (Libertinus Serif, New Computer Modern, DejaVu Sans Mono) stay.
        return options.filter((o) => o !== "--ignore-embedded-fonts").map((o) => (o === fontsDir ? fonts : o));
      });
      expect(stderr).toBe("");
      expect(status).toBe(0);
    }, 120_000);
  }

  it.runIf(process.env["WRITER_THUMBNAILS"] === "write")("draws the gallery's thumbnails", () => {
    const thumbnails = join(appDir, "public", "layouts");
    mkdirSync(thumbnails, { recursive: true });
    for (const layout of Object.keys(BUNDLED_LAYOUTS)) {
      const { status, stderr, output } = renderSample(layout, join(work, `${layout}-thumbnail`), "png", 40);
      expect(stderr).toBe("");
      expect(status).toBe(0);
      // A 32-colour palette is a sixth of the size and looks the same at this scale.
      const target = join(thumbnails, `${layout}.png`);
      const small = spawnSync("magick", [output, "-background", "white", "-alpha", "remove", "-colors", "32", "-strip", `PNG8:${target}`]);
      if (small.status !== 0) copyFileSync(output, target);
    }
  }, 300_000);
});
