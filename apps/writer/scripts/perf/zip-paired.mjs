// Run from the repository root with two paths to zip.ts from the revisions under test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [basePath, candidatePath] = process.argv.slice(2);
assert(basePath && candidatePath, "Usage: node zip-paired.mjs <base.mts> <candidate.mts>");
const loadZip = async path => (await import(pathToFileURL(resolve(path)))).zip;
const base = await loadZip(basePath);
const candidate = await loadZip(candidatePath);
const style = readFileSync("packages/core/assets/csl/apa.csl", "utf8");

function bundle(chapters, citations, illustrated) {
  const markdown = ["---", "title: Études du paysage", "---"];
  const refs = [];
  const media = [];
  for (let c = 0; c < chapters; c++) {
    markdown.push(`## Chapitre ${c + 1}\n`);
    for (let i = c; i < citations; i += chapters) {
      const id = `García${i}`;
      markdown.push(`### Résultats ${i}\n\nThe evidence [@${id}, pp. 1–3] supports this interpretation.\n`);
      refs.push({ id, type: "book", title: `Étude ${i}`, author: [{ family: "García", given: "María" }] });
    }
    if (illustrated) {
      const path = `media/図/figure-${c}.png`;
      markdown.push(`![Figure ${c}](${encodeURI(path)})\n`);
      // Stored ZIP checksums the bytes without decoding image formats.
      const bytes = new Uint8Array(96 * 1024 + c % 251);
      for (let j = 0; j < bytes.length; j++) bytes[j] = (j * 31 + c) ^ (j >>> 8);
      media.push([path, bytes]);
    }
  }
  return [
    ["manuscript.md", markdown.join("\n")],
    ["references.json", JSON.stringify(refs, null, 2) + "\n"],
    ["style.csl", style],
    ["README.md", "Build with quarto render manuscript.md --to docx.\n"],
    ...media,
  ];
}

function timed(zip, files) {
  const start = performance.now();
  const bytes = zip(files);
  return { bytes, ms: performance.now() - start };
}

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  return {
    median: (sorted[(sorted.length / 2) - 1] + sorted[sorted.length / 2]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

let regression = false;
for (const [chapters, citations] of [[2, 100], [60, 1000], [120, 1000], [500, 5000]]) {
  for (const illustrated of [false, true]) {
    const files = bundle(chapters, citations, illustrated);
    const baseMs = [], candidateMs = [];
    let size;
    for (let pair = 0; pair < 48; pair++) {
      const baseFirst = pair % 2 === 0;
      const first = timed(baseFirst ? base : candidate, files);
      const second = timed(baseFirst ? candidate : base, files);
      assert.deepStrictEqual(second.bytes, first.bytes);
      size = first.bytes.length;
      if (pair >= 8) {
        baseMs.push(baseFirst ? first.ms : second.ms);
        candidateMs.push(baseFirst ? second.ms : first.ms);
      }
    }
    const before = stats(baseMs);
    const after = stats(candidateMs);
    console.log(JSON.stringify({ chapters, citations, illustrated, size, before, after }));
    regression ||= after.median > before.median || after.p95 > before.p95;
  }
}
if (regression) process.exitCode = 1;
