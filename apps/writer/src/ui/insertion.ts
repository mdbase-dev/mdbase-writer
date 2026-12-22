// Where text from the Sources panel goes in the manuscript: a citation, a
// quotation or a note is spaced from the words around it, a citation placed
// against another joins it, and an embedded quotation gets lines of its own.

/** What to replace (`from`–`to`, UTF-16 offsets) and with what; the cursor goes after it. */
export interface Placement {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  /** The citation here already says this, so nothing is written. */
  readonly repeated?: true;
}

/** A citation that ends where the cursor is: `[@a, p. 3]`, or with one space after it. */
const CITATION_BEFORE = /\[([^[\]\n]*@[^[\]\n]*)\][ \t]?$/;
const CITEKEY = /^\[-?@([^\s,;\]]+)/;
/** After these, inserted text needs no space of its own. */
const OPENS = /[\s([{“‘«—–/]/;
/** Before these it does: a word, or the start of a bracket or quotation. */
const NEEDS_SPACE_BEFORE = /[\p{L}\p{N}([{“‘«@*_`]/u;

/**
 * How `text` is written into `doc` in place of `from`–`to`.
 *
 * - A block (an embedded quotation) is separated from the text around it by
 *   blank lines, without adding to the ones already there.
 * - `[@b]` against the end of `[@a]` becomes `[@a; @b]`, unless `@b` is
 *   already cited there. Citing the same source there again writes nothing.
 * - Anything else gets a space before and after where it would otherwise run
 *   into a word.
 */
export function placeInsertion(text: string, doc: string, from: number, to: number): Placement {
  const before = doc.slice(0, from), after = doc.slice(to);
  if (/^\s*\n/.test(text) || /^!\[\[[^\]\n]+\]\]\s*$/.test(text)) {
    const block = text.trim();
    const head = before.replace(/[ \t]+$/, "");
    const lead = !head || head.endsWith("\n\n") ? "" : head.endsWith("\n") ? "\n" : "\n\n";
    const tail = after.replace(/^[ \t]+/, "");
    const trail = !tail ? "\n" : tail.startsWith("\n\n") ? "" : tail.startsWith("\n") ? "\n" : "\n\n";
    return { from: from - (before.length - head.length), to: to + (after.length - tail.length), insert: `${lead}${block}${trail}` };
  }
  const key = CITEKEY.exec(text)?.[1];
  if (key && from === to) {
    const adjacent = CITATION_BEFORE.exec(before.slice(-400));
    const inner = adjacent?.[1];
    if (adjacent && inner !== undefined && repeats(inner, text, key)) return { from, to, insert: "", repeated: true };
    if (adjacent && inner !== undefined && !citedKeys(inner).has(key)) {
      const close = from - adjacent[0].length + 1 + inner.length;
      return { from: close, to: from, insert: `; ${text.slice(1)}` };
    }
  }
  const previous = before.slice(-1), next = after.slice(0, 1);
  const lead = previous && !OPENS.test(previous) ? " " : "";
  const trail = next && NEEDS_SPACE_BEFORE.test(next) ? " " : "";
  return { from, to, insert: `${lead}${text}${trail}` };
}

/** Whether a citation (`inner`, without its brackets) already has the source `text` cites, at the same page if it gives one. */
function repeats(inner: string, text: string, key: string): boolean {
  const cited = /^\[([^[\]\n]*)\]$/.exec(text)?.[1];
  if (cited === undefined) return false;
  return cited === `@${key}` ? citedKeys(inner).has(key) : inner.split(";").some((item) => item.trim() === cited);
}

function citedKeys(inner: string): Set<string> {
  return new Set([...inner.matchAll(/@([^\s,;\]]+)/g)].map((m) => m[1] as string));
}
