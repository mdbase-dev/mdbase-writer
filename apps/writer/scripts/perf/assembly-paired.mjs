// Run from the repository root after installing the pinned workspace dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import ts from "typescript";

const [baseRef, candidateRef, order, scenario = "bracketed"] = process.argv.slice(2);
if (isMainThread) assert(baseRef && candidateRef && ["base-first", "candidate-first"].includes(order) && ["bracketed", "narrative"].includes(scenario),
  "Usage: node assembly-paired.mjs <base-ref> <candidate-ref> <base-first|candidate-first> [bracketed|narrative]");

// Emit both committed source trees next to the same installed dependencies.
// All revision loading and TypeScript compilation happen outside the timings.
function emitRevision(ref, dir) {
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
  return pathToFileURL(join(dir, "assemble.js")).href;
}

const asset = name => readFileSync(new URL("../../../../packages/core/assets/csl/" + name, import.meta.url), "utf8");
const narrative = (isMainThread ? scenario : workerData.scenario) === "narrative";
const style = narrative ? "apa" : "ieee";
const styles = new Map([[style, asset(style + ".csl")]]);
const locales = new Map([["en-US", asset("locales-en-US.xml")]]);

function manuscript(chapters, citations) {
  const main = "book.md";
  const records = new Map(), library = new Map(), embeds = [];
  for (let chapter = 0; chapter < chapters; chapter++) {
    const path = "chapters/" + chapter + ".md";
    const paragraphs = [`## Étude ${chapter} {#sec-${chapter}}`, "### Sources"];
    for (let i = chapter; i < citations; i += chapters) {
      const source = narrative ? i % 64 : i;
      const id = "García" + source;
      library.set(id, { id, type: "book", title: "Études de terrain 図 " + source,
        author: [{ family: "García", given: "María" }], issued: { "date-parts": [[1980 + source % 45]] } });
      paragraphs.push(narrative && i % 4 !== 0
        ? `In this chapter @${id} describes the evidence.`
        : `Archival evidence [see @${id}, pp. 3–4] supports this account.`);
    }
    records.set(path, { path, frontmatter: {}, body: paragraphs.join("\n\n") });
    embeds.push(`![[${path}]]`);
  }
  records.set(main, { path: main, frontmatter: { title: "Études", csl: style }, body: embeds.join("\n\n") });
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

// Give each revision its own V8 heap. A baseline allocation or an equality
// check in the parent must not trigger collection inside the other timer.
async function compare(base, candidate, chapters, citations) {
  const workers = [base, candidate].map(module => new Worker(new URL(import.meta.url), {
    workerData: { module, chapters, citations, scenario },
  }));
  const samples = [[], []];
  try {
    for (let pair = 0; pair < 52; pair++) {
      const baseFirst = (pair % 2 === 0) === (order === "base-first");
      const outputs = [];
      for (const index of baseFirst ? [0, 1] : [1, 0]) {
        const worker = workers[index];
        const message = once(worker, "message");
        worker.postMessage("assemble");
        const [{ ms, result }] = await message;
        outputs.push(result);
        if (pair >= 12) samples[index].push(ms);
      }
      assert.deepStrictEqual(comparable(outputs[0]), comparable(outputs[1]));
      assert.equal(outputs[0].citations.mode, pair === 0 ? "rebuild" : "cached");
      assert.equal(outputs[0].citations.clusters, citations);
      assert.equal(outputs[0].debug.bibliography.length, narrative ? Math.min(64, citations) : citations);
      assert.equal(outputs[0].order.length, chapters + 1);
      assert.deepStrictEqual(outputs[0].diagnostics, []);
    }
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
  const [before, after] = samples.map(stats);
  console.log(JSON.stringify({ chapters, citations, scenario, order, before, after }));
  if (after.median > before.median || after.p95 > before.p95) process.exitCode = 1;
}

if (isMainThread) {
  const scratch = mkdtempSync(resolve("packages/core/node_modules/.assembly-perf-"));
  try {
    const base = emitRevision(baseRef, join(scratch, "base"));
    const candidate = emitRevision(candidateRef, join(scratch, "candidate"));
    for (const chapters of [2, 60, 120, 500]) for (const citations of [100, 1000, 5000]) {
      await compare(base, candidate, chapters, citations);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
} else {
  const { ManuscriptAssembler } = await import(workerData.module);
  const assembler = new ManuscriptAssembler();
  const input = manuscript(workerData.chapters, workerData.citations);
  parentPort.on("message", () => parentPort.postMessage(assemble(assembler, input)));
}
