// Run from the repository root after pnpm install --frozen-lockfile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const [baseRef, candidateRef, order] = process.argv.slice(2);
assert(baseRef && candidateRef && ["base-first", "candidate-first"].includes(order),
  "Usage: node suggestions-paired.mjs <base-ref> <candidate-ref> <base-first|candidate-first>");

function loadRevision(ref, dir) {
  const sha = execFileSync("git", ["rev-parse", "--verify", ref + "^{commit}"], { encoding: "utf8" }).trim();
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  for (const name of ["fixes", "library-search"]) {
    const source = execFileSync("git", ["show", sha + ":apps/writer/src/editor/" + name + ".ts"], { encoding: "utf8" });
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
    });
    writeFileSync(join(dir, name + ".js"), outputText);
  }
  return import(pathToFileURL(join(dir, "fixes.js")));
}

function sources(count) {
  const library = new Map();
  const families = ["García", "Gould", "Darwin", "Walker", "佐藤", "Bennett", "Ahmed", "Morrison"];
  const topics = ["Networks", "Ecology", "Fieldwork", "Narrative", "Notes", "Practices", "Biology"];
  for (let i = 0; i < count; i++) {
    const family = families[i % families.length], topic = topics[i % topics.length], year = 1980 + i % 44;
    const key = family + topic + year + "-" + i;
    const title = topic + (i % 7 === 0 ? " Herbarium" : "") + " " + i;
    const item = { id: key, title, author: [{ family }], issued: { "date-parts": [[year]] } };
    library.set(key, { path: "sources/" + key + ".md", key, title, item });
  }
  return { library, labels: new Map() };
}

function chapters(count) {
  const labels = new Map();
  for (let chapter = 0; chapter < count; chapter++) {
    for (const prefix of ["sec-introduction", "sec-étude", "sec-analysis", "fig-results", "tbl-summary", "eq-model"]) {
      labels.set(prefix + "-" + chapter, { record: chapter + ".md", offset: labels.size, text: prefix });
    }
  }
  return { labels, library: new Map() };
}

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return { median: (sorted[middle - 1] + sorted[middle]) / 2, p95: sorted[Math.ceil(0.95 * sorted.length) - 1] };
}

function timed(suggest, query, insight, batch) {
  const outputs = [];
  const start = performance.now();
  for (let i = 0; i < batch; i++) outputs.push(suggest(query, insight));
  return { ms: (performance.now() - start) / batch, outputs };
}

function compare(base, candidate, scenario, size, insight, query, batch, expectedLength) {
  const before = [], after = [];
  for (let pair = 0; pair < 48; pair++) {
    const baseFirst = (pair % 2 === 0) === (order === "base-first");
    const first = timed(baseFirst ? base : candidate, query, insight, batch);
    const second = timed(baseFirst ? candidate : base, query, insight, batch);
    assert.deepStrictEqual(first.outputs, second.outputs);
    assert.equal(first.outputs[0].length, expectedLength);
    if (pair >= 8) {
      before.push(baseFirst ? first.ms : second.ms);
      after.push(baseFirst ? second.ms : first.ms);
    }
  }
  const main = stats(before), head = stats(after);
  console.log(JSON.stringify({ scenario, size, order, main, head }));
  if (head.median > main.median || head.p95 > main.p95) process.exitCode = 1;
}

const scratch = mkdtempSync(resolve("apps/writer/node_modules/.suggestions-perf-"));
try {
  const base = (await loadRevision(baseRef, join(scratch, "base"))).suggestionsFor;
  const head = (await loadRevision(candidateRef, join(scratch, "head"))).suggestionsFor;
  // The two diagnostic kinds read independent inventories. Each test scales
  // only the inventory the production lookup actually consults.
  for (const size of [100, 1000, 5000]) {
    const insight = sources(size), batch = Math.ceil(1000 / size);
    for (const [scenario, key, expectedLength] of [
      ["source typo", "GarciaNetworks1980-0", 3], ["title fallback", "herbarium", 3], ["source miss", "unlisted1994", 0],
    ]) {
      compare(base, head, scenario, size, insight, { kind: "citekey", key }, batch, expectedLength);
    }
  }
  for (const size of [2, 60, 120, 500]) {
    const insight = chapters(size);
    compare(base, head, "label typo", size, insight, { kind: "label", key: "fig-résults-0" }, Math.ceil(500 / size), Math.min(3, size));
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
