import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { unzip, UnzipError } from "./unzip.js";
import { crc32, zip } from "./zip.js";

/** One deflated entry, as zip tools write them. */
function deflated(name: string, text: string): Uint8Array {
  const data = new TextEncoder().encode(text);
  const packed = deflateRawSync(data);
  const nameBytes = new TextEncoder().encode(name);
  const out = new Uint8Array(30 + nameBytes.length + packed.length + 46 + nameBytes.length + 22);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x04034b50, true); v.setUint16(8, 8, true); v.setUint32(14, crc32(data), true);
  v.setUint32(18, packed.length, true); v.setUint32(22, data.length, true); v.setUint16(26, nameBytes.length, true);
  out.set(nameBytes, 30); out.set(packed, 30 + nameBytes.length);
  const c = 30 + nameBytes.length + packed.length;
  v.setUint32(c, 0x02014b50, true); v.setUint16(c + 10, 8, true); v.setUint32(c + 16, crc32(data), true);
  v.setUint32(c + 20, packed.length, true); v.setUint32(c + 24, data.length, true); v.setUint16(c + 28, nameBytes.length, true);
  out.set(nameBytes, c + 46);
  const e = c + 46 + nameBytes.length;
  v.setUint32(e, 0x06054b50, true); v.setUint16(e + 8, 1, true); v.setUint16(e + 10, 1, true);
  v.setUint32(e + 12, 46 + nameBytes.length, true); v.setUint32(e + 16, c, true);
  return out;
}

describe("unzip", () => {
  it("reads back what zip writes, UTF-8 names included", async () => {
    const files = await unzip(zip([["稿/é.qmd", "# Δ\n"], ["media/a.bin", new Uint8Array([0, 1, 255])]]));
    expect([...files.keys()]).toEqual(["稿/é.qmd", "media/a.bin"]);
    expect(new TextDecoder().decode(files.get("稿/é.qmd"))).toBe("# Δ\n");
    expect(files.get("media/a.bin")).toEqual(new Uint8Array([0, 1, 255]));
  });

  it("inflates deflated entries", async () => {
    const text = "# Chapter\n\n".repeat(200);
    const files = await unzip(deflated("book/index.qmd", text));
    expect(new TextDecoder().decode(files.get("book/index.qmd"))).toBe(text);
  });

  it("refuses what is not a zip file", async () => {
    await expect(unzip(new TextEncoder().encode("not a zip"))).rejects.toBeInstanceOf(UnzipError);
  });
});
