// Lowers Quarto Markdown in a materialised manuscript to what plain Pandoc
// renders the same way, for the in-browser Word export. Pandoc leaves
// `@fig-x` as "(fig-x?)" and knows nothing of theorem or callout divs, code
// cells or shortcodes, so this:
//
// - numbers every labelled target as the Typst output does (sections by
//   `section-numbering`, figures, tables, listings, equations, theorems and
//   callouts by kind, within chapters when `crossref: chapters` is set, and
//   appendices lettered), and writes the numbers into headings, captions,
//   equations and block titles ("Theorem 2 (Name).", "Note 1: Title");
// - writes references as linked text in Quarto's forms ("Figure 2",
//   "Figure 2a", "Equation 3"; `@Fig-x` capitalised, `[-@fig-x]` the number
//   only, a prefix in place of the name);
// - keeps or drops conditional content for docx, and replaces code cells,
//   page breaks and `{{< meta >}}` with what Quarto would show.
import type { SyntaxNode } from "@lezer/common";

import { parseCluster } from "./cite-items.js";
import { CITEKEY, divFenceAttributes } from "./markdown.js";
import { exportMarkdownParser } from "./export-markdown.js";
import {
  CALLOUT_KIND,
  CALLOUT_TYPES,
  ENVIRONMENTS,
  capitalize,
  codeCell,
  conditionalVisibility,
  crossrefOptions,
  kindPrefix,
  kindTitle,
  metaText,
  metaTruthy,
  metaValue,
  optionFalse,
  parseAttributes,
  quartoTerm,
  refKindOf,
  shortcode,
  THEOREM_KINDS,
  type Attributes,
  type CalloutType,
  type CrossrefOptions,
  type RefKind,
  type TheoremKind,
} from "./quarto.js";
import { applyTextEdits, type TextEdit } from "./text-edits.js";

export interface CrossRefTarget {
  readonly kind: RefKind;
  /** As displayed: "1.2", "3", "(4)", "2a". */
  readonly number: string;
}

export interface ResolveOptions {
  readonly lang: string;
  readonly crossref?: CrossrefOptions;
  /** Headings are numbered (`number-sections`); default true. */
  readonly numberSections?: boolean;
  /** Typst-style pattern for heading numbers; default "1.1". */
  readonly sectionNumbering?: string;
  readonly numberDepth?: number;
  /** The manuscript's settings, for `when-meta` and `{{< meta >}}`. */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** Level-1 headings are chapters ("Chapter 2"), as in a book. */
  readonly chapterNames?: boolean;
}

/** A reference name in the document's language, as Quarto names it. */
export function supplement(kind: RefKind, lang: string, options?: CrossrefOptions): string {
  return kindPrefix(kind, lang, options);
}

const ATTRS = /\{([^{}]*)\}\s*$/;
const idOf = (attrs: string | undefined) => (attrs ? /(?:^|\s)#([\p{L}\p{N}_:.-]+)/u.exec(attrs)?.[1] : undefined);

/** Call with match offsets in document order, as produced by matchAll. */
function overlapScan(ranges: [number, number][]) {
  ranges.sort(([a], [b]) => a - b);
  let index = 0;
  return (from: number, to: number) => {
    let next = ranges[index];
    while (next && next[1] <= from) next = ranges[++index];
    return next !== undefined && next[0] < to;
  };
}

function alpha(n: number, upper: boolean): string {
  let s = "";
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(((k - 1) % 26) + (upper ? 65 : 97)) + s;
  return s;
}

function roman(n: number, upper: boolean): string {
  const table: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let s = "";
  let k = n;
  for (const [v, r] of table) while (k >= v) {
    s += r;
    k -= v;
  }
  return upper ? s.toUpperCase() : s;
}

const formatCount = (n: number, char: string) =>
  char === "a" ? alpha(n, false) : char === "A" ? alpha(n, true) : char === "i" ? roman(n, false) : char === "I" ? roman(n, true) : String(n);

/** Typst's `numbering(pattern, ..counts)` for the patterns Quarto uses ("1.1.a", "A.1", "i"). */
export function numberWith(pattern: string, counts: readonly number[]): string {
  const pieces = [...pattern.matchAll(/([^1aAiI]*)([1aAiI])/g)].map((m) => [m[1] ?? "", m[2] ?? "1"] as const);
  if (!pieces.length) return counts.join(".");
  const consumed = pieces.reduce((n, [p, c]) => n + p.length + c.length, 0);
  const suffix = pattern.slice(consumed);
  return counts.map((count, i) => {
    const [prefix, char] = pieces[Math.min(i, pieces.length - 1)] as readonly [string, string];
    return `${i === 0 ? prefix : prefix || "."}${formatCount(count, char)}`;
  }).join("") + suffix;
}

const PAGE_BREAK = "```{=openxml}\n<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>\n```";

/** Numbers every labelled target, and rewrites the manuscript for plain Pandoc. */
export function resolveCrossReferences(markdown: string, optionsOrLang: string | ResolveOptions): { markdown: string; targets: Map<string, CrossRefTarget> } {
  const options: ResolveOptions = typeof optionsOrLang === "string" ? { lang: optionsOrLang } : optionsOrLang;
  const lang = options.lang;
  const crossref = options.crossref ?? crossrefOptions(undefined, { chapters: false });
  const metadata = options.metadata ?? {};
  const numberSections = options.numberSections ?? true;
  const sectionPattern = options.sectionNumbering ?? "1.1";
  const targets = new Map<string, CrossRefTarget>();
  const edits: TextEdit[] = [];
  const skip: [number, number][] = [];
  const sections: number[] = [];
  const counters = new Map<string, number>();
  let appendix = false;
  const tree = exportMarkdownParser.parse(markdown);
  const text = (n: { from: number; to: number }) => markdown.slice(n.from, n.to);
  const title = (kind: RefKind) => kindTitle(kind, lang, crossref);
  const delim = `${crossref.titleDelim} `;

  /** The next number of `kind`, within the chapter when numbering by chapters. */
  const next = (kind: string): string => {
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    const own = formatCount(n, crossref.labels[kind as RefKind] ?? "1");
    const chapter = sections[0];
    if (!crossref.chapters || !chapter) return own;
    return `${appendix ? alpha(chapter, true) : chapter}.${own}`;
  };

  const heading = (node: SyntaxNode, level: number) => {
    const first = text(node).split("\n")[0] ?? "";
    const attrText = ATTRS.exec(first)?.[1];
    const attrs = attrText !== undefined ? parseAttributes(attrText) : undefined;
    // A book letters its appendices (chapters from the first `{.appendix}` on); an article does not.
    if (options.chapterNames && attrs?.classes.includes("appendix") && !appendix) {
      appendix = true;
      sections.length = 0;
    }
    const unnumbered = attrs?.classes.includes("unnumbered");
    if (unnumbered) return;
    sections.length = level;
    for (let i = 0; i < level - 1; i++) sections[i] ??= 0;
    sections[level - 1] = (sections[level - 1] ?? 0) + 1;
    if (level === 1 && crossref.chapters) for (const k of [...counters.keys()]) counters.set(k, 0);
    const numbered = numberSections && (options.numberDepth === undefined || level <= options.numberDepth);
    const number = appendix ? numberWith("A.1.1.1.1.1", sections) : numberWith(sectionPattern, sections);
    const id = attrs?.id;
    if (id) targets.set(id, { kind: "sec", number: numbered ? number : "" });
    if (!numbered) return;
    const mark = node.getChild("HeaderMark");
    const at = mark && mark.from === node.from ? mark.to + (/^[ \t]/.test(markdown.slice(mark.to, mark.to + 1)) ? 1 : 0) : node.from;
    edits.push({ from: at, to: at, text: `${number} ` });
  };

  /** The paragraph text of an image-only paragraph: [alt, url, attrs]. */
  const imageParagraph = (node: SyntaxNode) => /^!\[([\s\S]*?)\]\(([^)]*)\)(?:\{([^}]*)\})?\s*$/.exec(text(node));

  const figure = (node: SyntaxNode, sub: { parent: string; index: number } | undefined): boolean => {
    const m = imageParagraph(node);
    if (!m) return false;
    const id = idOf(m[3]);
    const caption = (m[1] ?? "").trim();
    if (sub) {
      const letter = formatCount(sub.index, crossref.subrefLabels);
      if (id) targets.set(id, { kind: "fig", number: `${sub.parent}${letter}` });
      if (caption || id) edits.push({ from: node.from, to: node.to, text: `![(${letter})${caption ? ` ${caption}` : ""}](${m[2]})${m[3] !== undefined ? `{${m[3]}}` : ""}` });
      return true;
    }
    if (!id || refKindOf(id) !== "fig") return true;
    const number = next("fig");
    targets.set(id, { kind: "fig", number });
    const label = `${title("fig")} ${number}`;
    edits.push({ from: node.from, to: node.to, text: `![${caption ? `${label}${delim}${caption}` : label}](${m[2]}){${m[3]}}` });
    return true;
  };

  const tableCaption = (node: SyntaxNode, sub: { parent: string; index: number } | undefined): boolean => {
    const caption = /^(:|Table:)\s*([\s\S]*?)\s*(?:\{([^}]*)\})?\s*$/.exec(text(node));
    if (!caption || node.prevSibling?.name !== "Table") return false;
    const id = idOf(caption[3]);
    if (sub) {
      const letter = formatCount(sub.index, crossref.subrefLabels);
      if (id) targets.set(id, { kind: "tbl", number: `${sub.parent}${letter}` });
      edits.push({ from: node.from, to: node.to, text: `: (${letter}) ${caption[2]}${id ? ` {#${id}}` : ""}` });
      return true;
    }
    if (!id || refKindOf(id) !== "tbl") return true;
    const number = next("tbl");
    targets.set(id, { kind: "tbl", number });
    edits.push({ from: node.from, to: node.to, text: `: [${title("tbl")} ${number}${delim}${caption[2]}]{#${id}}` });
    return true;
  };

  /** Inserts a block's title at the start of its first paragraph, or as a paragraph of its own. */
  const lead = (body: readonly SyntaxNode[], at: number, label: string) => {
    const first = body[0];
    if (first?.name === "Paragraph") edits.push({ from: first.from, to: first.from, text: `${label} ` });
    else edits.push({ from: at, to: at, text: `\n${label}\n` });
  };

  /** A heading opening a div: its text (the block's title), removed from the output. */
  const liftHeading = (body: readonly SyntaxNode[]): { title?: string; rest: readonly SyntaxNode[] } => {
    const first = body[0];
    if (!first || !/^(ATX|Setext)Heading\d$/.test(first.name)) return { rest: body };
    const raw = text(first).split("\n")[0] ?? "";
    edits.push({ from: first.from, to: first.to, text: "" });
    return { title: raw.replace(/^#+\s*/, "").replace(/\s*#*\s*$/, "").replace(ATTRS, "").trim(), rest: body.slice(1) };
  };

  const code = (node: SyntaxNode) => {
    skip.push([node.from, node.to]);
    const info = node.getChild("CodeInfo");
    const codeText = node.getChild("CodeText");
    const lang_ = info ? text(info).trim() : "";
    const body = codeText ? text(codeText) : "";
    const cell = codeCell(lang_, body);
    if (cell) {
      const o = cell.options;
      if (optionFalse(o["include"])) {
        edits.push({ from: node.from, to: node.to, text: "" });
        return;
      }
      const diagram = cell.language === "mermaid" || cell.language === "dot";
      const echo = o["echo"] !== undefined ? !optionFalse(o["echo"]) : !diagram;
      const parts: string[] = [];
      if (echo && cell.code.trim()) parts.push(`\`\`\`${cell.language}\n${cell.code.replace(/\n+$/, "")}\n\`\`\``);
      if (!optionFalse(o["eval"]) && !optionFalse(o["output"])) {
        parts.push(`*[Output of this ${cell.language} cell appears when the manuscript is rendered with Quarto.]*`);
        const label = o["label"];
        const kind = label ? refKindOf(label) : undefined;
        if (label && (kind === "fig" || kind === "tbl")) {
          const number = next(kind);
          targets.set(label, { kind, number });
          const cap = o[`${kind}-cap`];
          const line = `[${title(kind)} ${number}${cap ? `${delim}${cap}` : ""}]{#${label}}`;
          if (kind === "tbl") parts.unshift(line);
          else parts.push(line);
        }
      }
      edits.push({ from: node.from, to: node.to, text: parts.join("\n\n") });
      return;
    }
    const braced = /^\{(.*)\}$/.exec(lang_);
    const attrs = braced ? parseAttributes(braced[1] ?? "") : undefined;
    if (attrs?.id && refKindOf(attrs.id) === "lst") {
      const number = next("lst");
      targets.set(attrs.id, { kind: "lst", number });
      const cap = attrs.kv["lst-cap"];
      edits.push({ from: node.from, to: node.from, text: `[${title("lst")} ${number}${cap ? `${delim}${cap}` : ""}]{#${attrs.id}}\n\n` });
    }
  };

  /** Siblings in order, pairing fenced divs. */
  const sequence = (nodes: readonly SyntaxNode[], sub?: { parent: string; counter: { n: number } }) => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as SyntaxNode;
      if (node.name !== "DivFence") {
        visit(node, sub);
        continue;
      }
      const attrText = divFenceAttributes(text(node));
      if (attrText === null) continue;
      let depth = 0;
      let close = -1;
      for (let j = i; j < nodes.length; j++) {
        const n = nodes[j] as SyntaxNode;
        if (n.name !== "DivFence") continue;
        if (divFenceAttributes(text(n)) !== null) depth++;
        else if (--depth === 0) {
          close = j;
          break;
        }
      }
      const inner = nodes.slice(i + 1, close < 0 ? nodes.length : close);
      const end = close < 0 ? (nodes[nodes.length - 1] as SyntaxNode) : (nodes[close] as SyntaxNode);
      div(node, end, parseAttributes(attrText), inner, sub);
      if (close < 0) return;
      i = close;
    }
  };

  const div = (open: SyntaxNode, close: SyntaxNode, attrs: Attributes, inner: readonly SyntaxNode[], sub?: { parent: string; counter: { n: number } }) => {
    const visibility = conditionalVisibility(attrs, "docx", (key) => metaTruthy(metadata, key));
    if (visibility === false) {
      edits.push({ from: open.from, to: close.to, text: "" });
      skip.push([open.from, close.to]);
      return;
    }
    if (visibility === true) {
      // Pandoc keeps the div; its classes do nothing in Word.
      sequence(inner, sub);
      return;
    }
    const kind = attrs.id ? refKindOf(attrs.id) : undefined;
    const calloutType = attrs.classes.map((c) => /^callout-(\w+)$/.exec(c)?.[1]).find((t): t is CalloutType => (CALLOUT_TYPES as readonly string[]).includes(t ?? ""));
    if (calloutType) {
      const { title: heading, rest } = liftHeading(inner);
      const name = attrs.kv["title"] ?? heading;
      const calloutKind = CALLOUT_KIND[calloutType];
      let label: string;
      if (attrs.id && kind === calloutKind) {
        const number = next(kind);
        targets.set(attrs.id, { kind, number });
        label = `**${title(kind)} ${number}${name ? `${delim}${name}` : ""}**`;
      } else label = `**${name ?? title(calloutKind)}**`;
      edits.push({ from: open.to, to: open.to, text: `\n\n${label}\n` });
      sequence(rest, sub);
      return;
    }
    if (kind && (THEOREM_KINDS as readonly string[]).includes(kind) && attrs.id) {
      const { title: heading, rest } = liftHeading(inner);
      const name = attrs.kv["name"] ?? heading;
      const number = next(kind);
      targets.set(attrs.id, { kind, number });
      lead(rest, open.to, `**${title(kind as TheoremKind)} ${number}${name ? ` (${name})` : ""}.**`);
      sequence(rest, sub);
      return;
    }
    const environment = attrs.classes.find((c): c is keyof typeof ENVIRONMENTS => c in ENVIRONMENTS);
    if (environment) {
      const { title: heading, rest } = liftHeading(inner);
      const name = attrs.kv["name"] ?? heading;
      lead(rest, open.to, `*${quartoTerm(ENVIRONMENTS[environment], lang)}${name ? ` (${name})` : ""}.*`);
      const last = rest[rest.length - 1];
      if (environment === "proof" && last?.name === "Paragraph") edits.push({ from: last.to, to: last.to, text: " □" });
      sequence(rest, sub);
      return;
    }
    if ((kind === "fig" || kind === "tbl") && attrs.id) {
      const number = next(kind);
      targets.set(attrs.id, { kind, number });
      const last = inner[inner.length - 1];
      const captioned = last?.name === "Paragraph" && !imageParagraph(last);
      const cells = captioned ? inner.slice(0, -1) : inner;
      sequence(cells, { parent: number, counter: { n: 0 } });
      const label = `${title(kind)} ${number}`;
      if (captioned && last) edits.push({ from: last.from, to: last.from, text: `${label}${delim}` });
      else edits.push({ from: close.from, to: close.from, text: `${label}\n\n` });
      return;
    }
    if (kind === "lst" && attrs.id) {
      const number = next("lst");
      targets.set(attrs.id, { kind: "lst", number });
      const cap = attrs.kv["lst-cap"];
      edits.push({ from: open.to, to: open.to, text: `\n\n${title("lst")} ${number}${cap ? `${delim}${cap}` : ""}\n` });
      sequence(inner, sub);
      return;
    }
    sequence(inner, sub);
  };

  const visit = (node: SyntaxNode, sub?: { parent: string; counter: { n: number } }) => {
    const h = /^(?:ATXHeading|SetextHeading)(\d)$/.exec(node.name);
    if (h) return heading(node, Number(h[1]));
    switch (node.name) {
      case "FencedCode":
      case "CodeBlock":
        return code(node);
      case "InlineCode":
      case "InlineMath":
        skip.push([node.from, node.to]);
        return;
      case "MathBlock": {
        skip.push([node.from, node.to]);
        const m = /^\$\$([\s\S]*?)\$\$\s*\{([^}]*)\}\s*$/.exec(text(node));
        const id = idOf(m?.[2]);
        if (!m || !id) return;
        const number = next("eq");
        targets.set(id, { kind: "eq", number });
        edits.push({ from: node.from, to: node.to, text: `[$$${(m[1] ?? "").trimEnd()} \\qquad (${number})$$]{#${id}}` });
        return;
      }
      case "Paragraph": {
        const raw = text(node).trim();
        const code_ = /^\{\{<\s*([\s\S]*?)\s*>\}\}$/.test(raw) ? shortcode(raw) : undefined;
        if (code_?.name === "pagebreak") {
          edits.push({ from: node.from, to: node.to, text: PAGE_BREAK });
          return;
        }
        if (sub && imageParagraph(node)) {
          figure(node, { parent: sub.parent, index: ++sub.counter.n });
          return;
        }
        if (figure(node, undefined)) return;
        if (tableCaption(node, sub ? { parent: sub.parent, index: ++sub.counter.n } : undefined)) return;
        break;
      }
      case "Table":
        break;
    }
    const children: SyntaxNode[] = [];
    for (let c = node.firstChild; c; c = c.nextSibling) children.push(c);
    sequence(children);
  };
  const top: SyntaxNode[] = [];
  for (let c = tree.topNode.firstChild; c; c = c.nextSibling) top.push(c);
  sequence(top);

  // {{< meta key >}} anywhere outside code, and escaped shortcodes as text.
  const shortcodes: TextEdit[] = [];
  const overlapsCode = overlapScan([...skip]);
  for (const m of markdown.matchAll(/\{\{\{?<\s*([\s\S]*?)\s*>\}\}\}?/g)) {
    const from = m.index ?? 0;
    const to = from + m[0].length;
    if (overlapsCode(from, to)) continue;
    const parsed = shortcode(m[0]);
    if (!parsed) continue;
    if (parsed.escaped) shortcodes.push({ from, to, text: m[0].slice(1, -1) });
    else if (parsed.name === "meta" && parsed.args[0]) shortcodes.push({ from, to, text: metaText(metaValue(metadata, parsed.args[0])) });
  }
  // Conditional spans.
  for (const m of markdown.matchAll(/\[([^[\]]*)\]\{([^{}]*\.content-(?:visible|hidden)[^{}]*)\}/g)) {
    const from = m.index ?? 0;
    if (overlapsCode(from, from + m[0].length)) continue;
    const visible = conditionalVisibility(parseAttributes(m[2] ?? ""), "docx", (key) => metaTruthy(metadata, key));
    if (visible === false) shortcodes.push({ from, to: from + m[0].length, text: "" });
  }
  const resolvedEdits = [...edits, ...shortcodes.filter((s) => !edits.some((e) => e.from < s.to && s.from < e.to))];

  // Without labelled targets, only the heading number and block edits apply.
  if (targets.size === 0) return { markdown: applyTextEdits(markdown, resolvedEdits), targets };

  const resolve = (key: string): { id: string; target: CrossRefTarget; capital: boolean } | undefined => {
    const exact = targets.get(key);
    if (exact) return { id: key, target: exact, capital: false };
    const lower = key.replace(/^\p{Lu}/u, (c) => c.toLowerCase());
    const t = lower !== key ? targets.get(lower) : undefined;
    return t ? { id: lower, target: t, capital: true } : undefined;
  };
  const reference = (key: string, prefix?: string, numberOnly = false) => {
    const r = resolve(key);
    if (!r) return undefined;
    const { id, target, capital } = r;
    if (!target.number) return `[${id}](#${id})`;
    let name = numberOnly ? "" : prefix ?? supplement(target.kind, lang, crossref);
    if (!numberOnly && !prefix && target.kind === "sec" && options.chapterNames && !target.number.includes(".")) {
      name = quartoTerm(/^[A-Z]+$/.test(target.number) ? "crossref-apx-prefix" : "crossref-ch-prefix", lang);
    }
    if (capital && name) name = capitalize(name);
    return `[${name ? `${name} ` : ""}${target.number}](#${id})`;
  };
  // References: bracketed clusters made only of labels, then bare @label.
  // Scan the text so references inside footnotes are included. Protected
  // ranges keep code, math and content already being rewritten intact.
  for (const { from, to } of resolvedEdits) if (to > from) skip.push([from, to]);
  const overlapsBlock = overlapScan(skip);
  const clusters: [number, number][] = [];
  const cluster = new RegExp(`\\[([^\\[\\]]*?-?@${CITEKEY.source}[^\\[\\]]*)\\](?![({])`, "gu");
  for (const m of markdown.matchAll(cluster)) {
    const from = m.index ?? 0;
    const to = from + m[0].length;
    if (overlapsBlock(from, to)) continue;
    const items = parseCluster(m[1] ?? "");
    // Keep a citation (or mixed cluster) whole and avoid rewriting a resolved
    // cluster again in the bare-reference pass.
    clusters.push([from, to]);
    if (!items.length || !items.every((i) => resolve(i.key))) continue;
    resolvedEdits.push({
      from,
      to,
      text: items.map((i) => `${reference(i.key, i.prefix || undefined, i.suppressAuthor)}${i.suffix}`).join(", "),
    });
  }
  const overlapsProtected = overlapScan([...skip, ...clusters]);
  const bare = new RegExp(`(^|[^\\p{L}\\p{N}_@\\[-])@(${CITEKEY.source})`, "gu");
  for (const m of markdown.matchAll(bare)) {
    const from = (m.index ?? 0) + (m[1]?.length ?? 0);
    const key = m[2] ?? "";
    const to = from + 1 + key.length;
    const link = reference(key);
    if (!link || overlapsProtected(from, to)) continue;
    resolvedEdits.push({ from, to, text: link });
  }

  return { markdown: applyTextEdits(markdown, resolvedEdits), targets };
}
