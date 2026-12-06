import { t } from "@lingui/core/macro";
// Quick fixes for a citation that names a citekey or label that does not
// exist: the keys it was most likely meant to be, and (for a citekey) finding
// the source in the Sources panel. Also a link written again, as a problem
// about the link suggests.
import type { Action } from "@codemirror/lint";
import type { EditorView } from "@codemirror/view";

import type { WriterDiagnostic } from "../compile/protocol.js";
import type { EditorInsight } from "./insight.js";
import { searchLibrary } from "./library-search.js";

/** Suggestions offered for one unknown key. */
const MAX_SUGGESTIONS = 3;

/** Levenshtein distance, case-insensitive. */
export function editDistance(a: string, b: string): number {
  return distanceWithin(a.toLowerCase(), b.toLowerCase(), Infinity);
}

/** Exact UTF-16 edit distance for folded keys within the cutoff. */
function distanceWithin(s: string, t: string, limit: number): number {
  if (Math.abs(s.length - t.length) > limit) return Infinity;
  let start = 0, endS = s.length, endT = t.length;
  while (start < endS && start < endT && s.charCodeAt(start) === t.charCodeAt(start)) start++;
  while (endS > start && endT > start && s.charCodeAt(endS - 1) === t.charCodeAt(endT - 1)) {
    endS--;
    endT--;
  }
  if (start === endS || start === endT) return Math.abs(endS - endT);

  // Keep one row. No continuation can reach the cutoff once the entire
  // frontier exceeds it, since edits have nonnegative cost.
  const width = endT - start;
  const row = new Array<number>(width + 1);
  for (let j = 0; j <= width; j++) row[j] = j;
  for (let i = start; i < endS; i++) {
    let diagonal = row[0]!;
    let left = i - start + 1;
    row[0] = left;
    let minimum = left;
    const char = s.charCodeAt(i);
    for (let j = 1; j <= width; j++) {
      const above = row[j]!;
      left = Math.min(left + 1, above + 1, diagonal + Number(char !== t.charCodeAt(start + j - 1)));
      row[j] = left;
      diagonal = above;
      minimum = Math.min(minimum, left);
    }
    if (minimum > limit) return Infinity;
  }
  return row[width]!;
}

/** Keys close enough in spelling to be a typo of `key`, nearest first. */
function nearest(key: string, candidates: Iterable<string>): string[] {
  const limit = Math.max(2, Math.round(key.length * 0.4));
  const folded = key.toLowerCase();
  const matches: { c: string; d: number }[] = [];
  for (const c of candidates) {
    const d = distanceWithin(folded, c.toLowerCase(), limit);
    if (d <= limit) matches.push({ c, d });
  }
  return matches.sort((a, b) => a.d - b.d || a.c.localeCompare(b.c)).map((x) => x.c);
}

/** The citekeys or labels an unknown key was most likely meant to be. */
export function suggestionsFor(unknown: NonNullable<WriterDiagnostic["unknown"]>, insight: Pick<EditorInsight, "library" | "labels">): string[] {
  if (unknown.kind === "label") {
    const prefix = unknown.key.split("-")[0] ?? "";
    const close = nearest(unknown.key, insight.labels.keys());
    // A label of the same kind (fig-, sec-) is the likelier meaning.
    return [...close.filter((l) => l.startsWith(`${prefix}-`)), ...close.filter((l) => !l.startsWith(`${prefix}-`))].slice(0, MAX_SUGGESTIONS);
  }
  const close = nearest(unknown.key, insight.library.keys());
  if (close.length >= MAX_SUGGESTIONS) return close.slice(0, MAX_SUGGESTIONS);
  const library = [...insight.library.values()];
  // A misspelt key, or one that finds a source by author, year or title ("darwin81").
  const found = [...close, ...searchLibrary(library, unknown.key, MAX_SUGGESTIONS).map((e) => e.key)];
  return [...new Set(found)].slice(0, MAX_SUGGESTIONS);
}

/** Replaces `@key` inside a citation's range with `@replacement`. */
function replaceKey(view: EditorView, from: number, to: number, key: string, replacement: string) {
  const text = view.state.sliceDoc(from, to);
  const at = new RegExp(`@${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "u").exec(text);
  if (!at) return;
  const start = from + at.index + 1;
  view.dispatch({ changes: { from: start, to: start + key.length, insert: replacement }, selection: { anchor: start + replacement.length }, userEvent: "input" });
  // Writing goes on where the fix was made.
  view.focus();
}

/** Rewrites a link destination inside a problem's range: `text` becomes `replacement`. */
function rewriteLink(view: EditorView, from: number, to: number, text: string, replacement: string) {
  const range = view.state.sliceDoc(from, to);
  // The destination follows `](` (or `](<`); the same text may also be the caption.
  const at = [`](<${text}`, `](${text}`].map((prefix) => ({ prefix, index: range.indexOf(prefix) })).find(({ index }) => index >= 0);
  if (!at) return;
  const start = from + at.index + at.prefix.length - text.length;
  view.dispatch({ changes: { from: start, to: start + text.length, insert: replacement }, userEvent: "input" });
  view.focus();
}

/** Lint actions for a problem: the keys an unknown citekey or label was meant to be, or a link written again. */
export function fixesFor(d: WriterDiagnostic, insight: EditorInsight, findSource?: (query: string) => void): Action[] {
  const rewrite = d.rewrite;
  if (rewrite) return [{ name: rewrite.replacement, apply: (view, from, to) => rewriteLink(view, from, to, rewrite.text, rewrite.replacement) }];
  const unknown = d.unknown;
  if (!unknown) return [];
  const actions: Action[] = suggestionsFor(unknown, insight).map((key) => ({
    name: `@${key}`,
    apply: (view, from, to) => replaceKey(view, from, to, unknown.key, key),
  }));
  if (unknown.kind === "citekey" && findSource) actions.push({ name: t`Find in Sources`, apply: () => findSource(unknown.key) });
  return actions;
}
