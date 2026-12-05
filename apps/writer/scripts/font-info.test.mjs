import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("the compile worker's font list matches the fonts in public/fonts", () => {
  // Exits non-zero, naming the command to run, when a font was added, removed or changed.
  assert.doesNotThrow(() => execFileSync(process.execPath, [new URL("./font-info.mjs", import.meta.url).pathname, "--check"], { stdio: "pipe" }));
});
