// Regenerates src/compile/font-info.json: what the Typst compiler needs to
// know about each bundled font (family, variant, coverage) before it has the
// font's bytes. The compile worker loads Writer's own fonts up front and the
// rest, which only some layouts use, the first time a document needs them.
//
//   node apps/writer/scripts/font-info.mjs [--check]
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const app = resolve(import.meta.dirname, "..");
const fonts = join(app, "public", "fonts");
const target = join(app, "src", "compile", "font-info.json");

const require = createRequire(join(app, "package.json"));
const pkg = require.resolve("@myriaddreamin/typst-ts-web-compiler/package.json").replace(/package\.json$/, "");
const compiler = await import(join(pkg, "pkg", "typst_ts_web_compiler.mjs"));
compiler.initSync({ module: readFileSync(join(pkg, "pkg", "typst_ts_web_compiler_bg.wasm")) });

const plain = (_key, value) => (value instanceof Map ? Object.fromEntries(value) : value);
const info = {};
for (const file of readdirSync(fonts).filter((f) => /\.(otf|ttf)$/i.test(f)).sort()) {
  info[file] = JSON.parse(JSON.stringify(compiler.get_font_info(new Uint8Array(readFileSync(join(fonts, file)))), plain));
}
const out = `${JSON.stringify(info)}\n`;
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== out) {
    console.error("src/compile/font-info.json is out of date: run node apps/writer/scripts/font-info.mjs");
    process.exit(1);
  }
} else {
  writeFileSync(target, out);
  console.log(`wrote ${Object.keys(info).length} fonts`);
}
