import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 as zlibCrc32 } from "node:zlib";

import { describe, expect, it } from "vitest";

import { crc32, zip } from "./zip.js";

const hasUnzip = (() => {
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("zip", () => {
  it("computes standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("matches zlib for empty, unaligned and large byte ranges, including each trailing length", () => {
    const bytes = Uint8Array.from({ length: 1024 * 1024 + 8 }, (_, i) => (i * 31) ^ (i >>> 8));
    for (const start of [0, 1, 2, 3]) {
      for (const length of [0, 1, 2, 3, 4, 5, 6, 7, 255, 256, 257, 1024 * 1024 + start]) {
        const view = bytes.subarray(start, start + length);
        expect(crc32(view)).toBe(zlibCrc32(view));
      }
    }
  });

  it("checksums the UTF-8 manuscript bytes in both headers even for unfinished Markdown", () => {
    const name = "稿/é.md";
    const text = "---\ntitle: [\n---\n# Δ\n## 結果 📚\n[see @未完;\n";
    const encoded = new TextEncoder().encode(text);
    const archive = zip([[name, text]]);
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    const dataStart = 30 + new TextEncoder().encode(name).length;
    const centralStart = dataStart + encoded.length;
    expect(archive.slice(dataStart, centralStart)).toEqual(encoded);
    expect(view.getUint32(14, true)).toBe(zlibCrc32(encoded));
    expect(view.getUint32(centralStart + 16, true)).toBe(zlibCrc32(encoded));
  });

  it.skipIf(!hasUnzip)("produces an archive unzip can read, with UTF-8 names", () => {
    const bytes = zip([["manuscript.md", "# Tëst\n"], ["media/figures/a.bin", new Uint8Array([0, 1, 2, 255])]]);
    const path = join(mkdtempSync(join(tmpdir(), "writer-zip-")), "t.zip");
    writeFileSync(path, bytes);
    expect(execFileSync("unzip", ["-t", path], { encoding: "utf8" })).toMatch(/No errors detected/);
    expect(execFileSync("unzip", ["-p", path, "manuscript.md"], { encoding: "utf8" })).toBe("# Tëst\n");
  });
});
