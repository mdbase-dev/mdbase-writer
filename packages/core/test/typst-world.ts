// Writes an assembly out as the Typst world the compile worker builds in the
// browser, for the Typst CLI: the generated sources, the fixture's images,
// Writer's runtime and mitex, the bundled packages, and only Writer's fonts.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { BUNDLED_PACKAGES, loadBundledPackages } from "../src/bundled-packages.js";
import type { Assembly } from "../src/index.js";

const here = new URL(".", import.meta.url).pathname;
export const appDir = join(here, "..", "..", "..", "apps", "writer");
export const fontsDir = join(appDir, "public", "fonts");
/** Every bundled package's files, for the Typst CLI and the Quarto export. */
export const bundledPackages = await loadBundledPackages(Object.keys(BUNDLED_PACKAGES));

/** Writes the world to `out` and returns the Typst CLI options that compile it as the browser does. */
export function writeTypstWorld(assembly: Assembly, out: string, assetDir: string): string[] {
  for (const [path, source] of assembly.sources) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), source);
  }
  for (const asset of assembly.assets) {
    mkdirSync(dirname(join(out, asset)), { recursive: true });
    cpSync(join(assetDir, asset), join(out, asset));
  }
  cpSync(join(appDir, "typst", "writer"), join(out, "writer"), { recursive: true });
  cpSync(join(appDir, "public", "typst", "mitex"), join(out, "vendor", "mitex"), { recursive: true });
  const packages = join(out, ".packages");
  for (const [id, files] of Object.entries(bundledPackages)) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(packages, id, path)), { recursive: true });
      writeFileSync(join(packages, id, path), text);
    }
  }
  mkdirSync(join(out, ".package-cache"), { recursive: true });
  return [
    "--root", out,
    "--font-path", fontsDir, "--ignore-system-fonts", "--ignore-embedded-fonts",
    "--package-path", packages, "--package-cache-path", join(out, ".package-cache"),
  ];
}
