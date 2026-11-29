// Run from the repository root after installing the pinned workspace dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const [baseRef, candidateRef, order, scenario = "all"] = process.argv.slice(2);
assert(baseRef && candidateRef && ["base-first", "candidate-first"].includes(order) && ["all", "unlabelled"].includes(scenario),
  "Usage: node materialize-paired.mjs <base-ref> <candidate-ref> <base-first|candidate-first> [all|unlabelled]");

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
  return import(pathToFileURL(join(dir, "materialize.js")));
}

const chaptersList = [2, 60, 120, 500];
const citationsList = [100, 1000, 5000];
const unlabelled = scenario === "unlabelled";
const workloads = unlabelled ? [[2, 100], [60, 1000], [500, 5000]]
  : chaptersList.flatMap(chapters => citationsList.map(citations => [chapters, citations]));

function manuscript(chapters, citations) {
  const main = "manuscripts/book.md";
  const records = new Map(), library = new Map(), filePaths = new Set();
  const embeds = [];
  for (let c = 0; c < chapters; c++) {
    const path = `chapters/${c}.md`;
    const paragraphs = [`## Chapitre ${c} — Étude${unlabelled ? "" : ` {#sec-${c}}`}`, "### Evidence", `See @sec-${c}.[^note-${c}]`];
    for (let i = c; i < citations; i += chapters) {
      const id = `García${i}`;
      library.set(id, { id, type: "book", title: `Étude ${i}`, author: [{ family: "García", given: "María" }] });
      paragraphs.push(`The archival evidence [see @${id}, pp. 3–4] supports the account.`);
    }
    if (c % 8 === 0) {
      const image = `figures/図-${c}.png`;
      filePaths.add("chapters/" + image);
      paragraphs.push(`![Évidence](${image})${unlabelled ? "" : `{#fig-${c}}`}`, `See [[chapters/${c}|this chapter]] and @fig-${c}.`);
    }
    paragraphs.push(`[^note-${c}]: Additional context with a literal \`@sec-${c}\`.`);
    records.set(path, { path, body: paragraphs.join("\n\n"), frontmatter: {} });
    embeds.push(`![[${path}]]`);
  }
  records.set(main, { path: main, frontmatter: { title: "Études", lang: "fr" }, body: ["# Introduction", ...embeds].join("\n\n") });
  return { main, records, recordPaths: new Set(records.keys()), filePaths, library, styles: new Map() };
}

function timed(materialize, input) {
  const start = performance.now();
  const output = materialize(input);
  return { ms: performance.now() - start, output };
}

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  return {
    median: (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

function compare(base, candidate, input, chapters, citations, mode) {
  const baseSamples = [], candidateSamples = [];
  for (let pair = 0; pair < 48; pair++) {
    const baseFirst = (pair % 2 === 0) === (order === "base-first");
    const first = timed(baseFirst ? base : candidate, input);
    const second = timed(baseFirst ? candidate : base, input);
    assert.deepStrictEqual(first.output, second.output);
    assert.equal(JSON.stringify(first.output), JSON.stringify(second.output));
    assert.equal(JSON.stringify(first.output.references), JSON.stringify(second.output.references));
    // Map equality alone does not check iteration order (used when writing the bundle).
    assert.deepStrictEqual([...first.output.media], [...second.output.media]);
    assert.equal(first.output.references.length, citations);
    assert.equal(first.output.media.size, Math.ceil(chapters / 8));
    assert.deepStrictEqual(first.output.problems, []);
    if (pair >= 8) {
      baseSamples.push(baseFirst ? first.ms : second.ms);
      candidateSamples.push(baseFirst ? second.ms : first.ms);
    }
  }
  const before = stats(baseSamples), after = stats(candidateSamples);
  console.log(JSON.stringify({ chapters, citations, mode, order, before, after }));
  const improved = after.median < before.median && after.p95 < before.p95;
  if (unlabelled ? !improved : after.median > before.median || after.p95 > before.p95) process.exitCode = 1;
}

const scratch = mkdtempSync(resolve("packages/core/node_modules/.materialize-perf-"));
try {
  const base = await loadRevision(baseRef, join(scratch, "base"));
  const candidate = await loadRevision(candidateRef, join(scratch, "candidate"));
  for (const [chapters, citations] of workloads) {
    const input = manuscript(chapters, citations);
    for (const mode of unlabelled ? ["resolved"] : ["quarto", "resolved"]) {
      compare(base.materialize, candidate.materialize, { ...input, crossReferences: mode }, chapters, citations, mode);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
