// Run from the repository root after installing the pinned workspace dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const [baseRef, candidateRef, order] = process.argv.slice(2);
assert(baseRef && candidateRef && ["base-first", "candidate-first"].includes(order),
  "Usage: node assembly-paired.mjs <base-ref> <candidate-ref> <base-first|candidate-first>");

// Emit both committed source trees next to the same installed dependencies.
// All revision loading and TypeScript compilation happen outside the timings.
function loadRevision(ref, dir) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
  const sha = git("rev-parse", "--verify", ref + "^{commit}");
  const tree = sha + ":packages/core/src";
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  for (const name of git("ls-tree", "--name-only", tree).split("\n")) {
    if (!name.endsWith(".ts") || name.endsWith(".d.ts")) continue;
    const source = execFileSync("git", ["show", tree + "/" + name], { encoding: "utf8" });
    const result = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
    });
    writeFileSync(join(dir, name.replace(/\.ts$/, ".js")), result.outputText);
  }
  return import(pathToFileURL(join(dir, "assemble.js")));
}

const asset = name => readFileSync(new URL("../../../../packages/core/assets/csl/" + name, import.meta.url), "utf8");
const styles = new Map([["ieee", asset("ieee.csl")]]);
const locales = new Map([["en-US", asset("locales-en-US.xml")]]);

function manuscript(chapters, citations) {
  const main = "book.md";
  const records = new Map(), library = new Map(), embeds = [];
  for (let chapter = 0; chapter < chapters; chapter++) {
    const path = "chapters/" + chapter + ".md";
    const paragraphs = [`## Étude ${chapter} {#sec-${chapter}}`, "### Sources"];
    for (let i = chapter; i < citations; i += chapters) {
      const id = "García" + i;
      library.set(id, { id, type: "book", title: "Études de terrain 図 " + i,
        author: [{ family: "García", given: "María" }], issued: { "date-parts": [[1980 + i % 45]] } });
      paragraphs.push(`Archival evidence [see @${id}, pp. 3–4] supports this account.`);
    }
    records.set(path, { path, frontmatter: {}, body: paragraphs.join("\n\n") });
    embeds.push(`![[${path}]]`);
  }
  records.set(main, { path: main, frontmatter: { title: "Études", csl: "ieee" }, body: embeds.join("\n\n") });
  return { main, records, recordPaths: new Set(records.keys()), filePaths: new Set(), library, styles, locales };
}

function assemble(assembler, input) {
  const start = performance.now();
  const result = assembler.assemble(input);
  return { ms: performance.now() - start, result };
}

function comparable(result) {
  // Preserve collection iteration order as well as contents. The citeproc
  // elapsed time is telemetry and varies even between two baseline calls.
  const { citations: { ms, ...citations }, sources, maps, mainFields, rawBlocks, labels, ...rest } = result;
  assert(Number.isFinite(ms));
  return { ...rest, citations, sources: [...sources], maps: [...maps], mainFields: [...mainFields],
    rawBlocks: [...rawBlocks], labels: [...labels] };
}

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  return {
    median: (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

function compare(base, candidate, chapters, citations) {
  const sides = [base, candidate].map(module => ({
    assembler: new module.ManuscriptAssembler(), input: manuscript(chapters, citations), samples: [],
  }));
  for (let pair = 0; pair < 26; pair++) {
    const baseFirst = (pair % 2 === 0) === (order === "base-first");
    const outputs = [];
    for (const side of baseFirst ? sides : sides.toReversed()) {
      const { ms, result } = assemble(side.assembler, side.input);
      outputs.push(result);
      if (pair >= 6) side.samples.push(ms);
    }
    assert.deepStrictEqual(comparable(outputs[0]), comparable(outputs[1]));
    assert.equal(outputs[0].citations.mode, pair === 0 ? "rebuild" : "cached");
    assert.equal(outputs[0].debug.bibliography.length, citations);
    assert.equal(outputs[0].order.length, chapters + 1);
    assert.deepStrictEqual(outputs[0].diagnostics, []);
  }
  const [before, after] = sides.map(side => stats(side.samples));
  console.log(JSON.stringify({ chapters, citations, order, before, after }));
  if (after.median > before.median || after.p95 > before.p95) process.exitCode = 1;
}

const scratch = mkdtempSync(resolve("packages/core/node_modules/.assembly-perf-"));
try {
  const base = await loadRevision(baseRef, join(scratch, "base"));
  const candidate = await loadRevision(candidateRef, join(scratch, "candidate"));
  for (const chapters of [2, 60, 120, 500]) for (const citations of [100, 1000, 5000]) {
    compare(base, candidate, chapters, citations);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
