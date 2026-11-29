import type { RecordView } from "./workspace/workspace.js";

/**
 * Words of prose in Markdown, roughly as a reader would count them: code,
 * math, citations, cross-reference attributes, embeds, footnote markers and
 * link targets are left out.
 */
export function wordCount(markdown: string): number {
  // Most chapter prose has none of the markers stripped below. Avoid running
  // each replacement over the whole chapter in that case.
  const prose = /[`~$[\]@{<]/.test(markdown) ? markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[^\n]*|$)/gm, " ")
    .replace(/\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/!\[\[[^\]\n]*\]\]/g, " ")
    .replace(/\[\[([^\]|\n]*\|)?([^\]\n]*)\]\]/g, "$2")
    .replace(/\[-?@[^\]\n]*\]/g, " ")
    .replace(/(^|[\s(])-?@[\p{L}\p{N}_][\p{L}\p{N}_:.#$%&\-+?<>~/]*/gu, "$1ref")
    .replace(/\{[#.][^}\n]*\}/g, " ")
    .replace(/\[\^[^\]\n]+\]:?/g, " ")
    .replace(/\]\([^)\n]*\)/g, "]")
    .replace(/<[^>\n]+>/g, " ") : markdown;
  const words = /[^\x00-\x7f]/.test(prose) ? /[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu : /[a-zA-Z0-9]+(?:['.-][a-zA-Z0-9]+)*/g;
  let count = 0;
  while (words.test(prose)) count++;
  return count;
}

// Each immutable record view is shared by the outline, chapter cards and
// manuscript statistics. Let its word count expire with the view.
const counts = new WeakMap<RecordView, number>();
export function recordWordCount(view: RecordView): number {
  let words = counts.get(view);
  if (words === undefined) {
    words = wordCount(view.snapshot.body);
    counts.set(view, words);
  }
  return words;
}

/** Records embedded on a line of their own (`![[chapters/one]]`). */
export function embedCount(body: string): number {
  return body.match(/^ {0,3}!\[\[[^\]\n]+\]\]\s*$/gm)?.length ?? 0;
}
