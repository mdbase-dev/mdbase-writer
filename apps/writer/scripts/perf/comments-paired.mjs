// From the repo root, put the baseline and candidate comments.ts snapshots in
// apps/writer/out as .mts files so both resolve the same locked dependencies.
// Run in separate Node processes with "baseline-first" and "candidate-first".
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { commentFromRecord, recordLink } from "@mdbase-dev/ui/comments";
import { PathIndex } from "@mdbase-writer/core/records";

const [basePath, headPath, orderFlag] = process.argv.slice(2);
assert(basePath && headPath && ["baseline-first", "candidate-first"].includes(orderFlag),
  "Usage: node comments-paired.mjs <baseline.mts> <candidate.mts> <baseline-first|candidate-first>");
const load = async (path) => (await import(pathToFileURL(resolve(path)))).ThreadPlacement;
const Baseline = await load(basePath);
const Candidate = await load(headPath);
const warmups = 24;
const pairs = 80;

function fixture(chapters, citations, threads) {
  const order = Array.from({ length: chapters }, (_, i) => `chapters/${i}.md`);
  const bodies = new Map(order.map((path, chapter) => {
    const paragraphs = [];
    for (let i = chapter; i < citations; i += chapters) {
      paragraphs.push(`Passage ${i} ends here. The evidence [@source${i}] supports it.`);
    }
    return [path, paragraphs.join("\n\n")];
  }));
  // Leave most chapters unthreaded in the sparse fixtures. Mix whole-record,
  // quoted and detached threads in each chapter that has any.
  const reviewed = threads <= 10 ? Math.max(1, Math.floor(chapters / 10)) : chapters;
  const comments = Array.from({ length: threads }, (_, i) => {
    const chapter = (i % reviewed) * Math.floor(chapters / reviewed);
    const exact = i % 5 ? `Passage ${chapter} ends here.` : "An earlier version of this passage.";
    return commentFromRecord(`comments/${i}.md`, {
      document: recordLink(order[chapter]),
      created_at: new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString(),
      ...(i % 3 ? { target: { quote: { exact } } } : {}),
    }, `Review comment ${i}`);
  });
  const active = order[0];
  const before = bodies.get(active);
  const after = `New introductory line.\n\n${before}`;
  const index = new PathIndex(order);
  const read = (path) => bodies.get(path);
  return (Placement, iterations) => {
    const placement = new Placement();
    bodies.set(active, before);
    let even = placement.place(comments, order, read, index);
    let odd;
    const start = performance.now();
    for (let i = 0; i < iterations; i += 2) {
      bodies.set(active, after);
      odd = placement.place(comments, order, read, index);
      bodies.set(active, before);
      even = placement.place(comments, order, read, index);
    }
    return { ms: (performance.now() - start) / iterations, even, odd };
  };
}

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  return {
    median: (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

let regression = false;
for (const [chapters, citations, threads, iterations] of [
  [2, 100, 2, 1024],
  [2, 100, 40, 256],
  [60, 1000, 10, 512],
  [60, 1000, 240, 256],
  [500, 5000, 10, 512],
  [500, 5000, 2000, 32],
]) {
  const run = fixture(chapters, citations, threads);
  const baselineMs = [];
  const candidateMs = [];
  for (let i = 0; i < warmups + pairs; i++) {
    const baselineFirst = (i % 2 === 0) === (orderFlag === "baseline-first");
    const first = run(baselineFirst ? Baseline : Candidate, iterations);
    const second = run(baselineFirst ? Candidate : Baseline, iterations);
    assert.deepStrictEqual(first.even, second.even);
    assert.deepStrictEqual(first.odd, second.odd);
    if (i >= warmups) {
      baselineMs.push(baselineFirst ? first.ms : second.ms);
      candidateMs.push(baselineFirst ? second.ms : first.ms);
    }
  }
  const baseline = stats(baselineMs);
  const candidate = stats(candidateMs);
  console.log(JSON.stringify({ orderFlag, chapters, citations, threads, iterations, warmups, pairs, baseline, candidate }));
  regression ||= candidate.median >= baseline.median || candidate.p95 >= baseline.p95;
}
if (regression) process.exitCode = 1;
