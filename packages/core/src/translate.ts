// Markdown record body → Typst markup.
//
// Translation is per record and independent of every other record, so results
// can be cached by text. Anything that needs the whole manuscript — which
// @-keys are cross-references, citation formatting, note numbering, which
// embeds and images exist — is emitted as a placeholder and resolved during
// assembly. Every emitted run records an anchor (Typst offset → body offset)
// so diagnostics and preview clicks map back to the Markdown.
import type { SyntaxNode } from "@lezer/common";

import { parseCluster, type CiteItem } from "./cite-items.js";
import { escapeMarkup, typstLabel, typstString } from "./escape.js";
import { lintMath, normalizeBars } from "./latex.js";
import { divFenceAttributes, isFigureParagraph, markdownParser } from "./markdown.js";
import {
  CALLOUT_KIND,
  CALLOUT_TYPES,
  ENVIRONMENTS,
  REF_KINDS,
  codeCell,
  conditionalVisibility,
  optionFalse,
  parseAttributes,
  refKindOf,
  shortcode,
  type Attributes,
  type CalloutType,
  type EnvironmentClass,
  type FloatKind,
  type RefKind,
} from "./quarto.js";
import { IMAGE_EXTENSION } from "./records.js";

export interface Cluster {
  readonly bracketed: boolean;
  readonly items: readonly CiteItem[];
  readonly from: number;
  readonly to: number;
}

export type TranslationEvent =
  | { readonly t: "fn-open" }
  | { readonly t: "fn-close" }
  | { readonly t: "cluster"; readonly index: number };

export interface ImageRef {
  /** The target as written (relative to the record, or collection-absolute). */
  readonly target: string;
  readonly wikilink: boolean;
  readonly from: number;
  readonly to: number;
  readonly width?: string;
}

export interface IncludeRef {
  readonly target: string;
  /** Written as a wikilink embed (`![[target]]`); otherwise a Quarto `{{< include >}}`, read like a Markdown destination. */
  readonly wikilink: boolean;
  readonly from: number;
  readonly to: number;
}

export interface RawBlock {
  /** Offsets in the placeholder Typst (before assembly substitutes placeholders). */
  readonly typstFrom: number;
  readonly typstTo: number;
  readonly from: number;
  readonly to: number;
}

import type { DiagnosticCopy } from "./diagnostics.js";

export interface Diagnostic {
  readonly from: number;
  readonly to: number;
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly copy?: DiagnosticCopy;
}

/** A labelled cross-reference target, and what kind of thing it labels. */
export interface LabelTarget {
  readonly label: string;
  readonly kind: RefKind;
  /** A heading's level. */
  readonly level?: number;
  /** Set when the target is inside content shown only when a metadata condition holds (an index into `metas`). */
  readonly condition?: number;
}

/** Content that depends on the manuscript's metadata: `{{< meta key >}}`, or `when-meta` conditions. */
export type MetaRef =
  | { readonly use: "text"; readonly key: string; readonly from: number; readonly to: number }
  | { readonly use: "condition"; readonly attrs: Attributes; readonly from: number; readonly to: number };

export interface TranslatedRecord {
  readonly typst: string;
  /** Flat pairs [typstOffset, bodyOffset, …], increasing. */
  readonly anchors: readonly number[];
  readonly clusters: readonly Cluster[];
  readonly events: readonly TranslationEvent[];
  readonly labels: readonly string[];
  readonly targets: readonly LabelTarget[];
  readonly metas: readonly MetaRef[];
  readonly includes: readonly IncludeRef[];
  readonly images: readonly ImageRef[];
  readonly rawBlocks: readonly RawBlock[];
  readonly diagnostics: readonly Diagnostic[];
  /** The record places the bibliography (`::: {#refs}`). */
  readonly refs: boolean;
}

export const PLACEHOLDER = {
  cluster: ["", ""],
  image: ["", ""],
  include: ["", ""],
  meta: ["", ""],
} as const;
export const HEADER = `#import "/writer/lib.typ": *\n`;

type Attrs = Attributes;
const ATTR_TAIL = /\s*\{([^{}]*)\}\s*$/;
const parseAttrs = parseAttributes;
const NO_ATTRS = (): Attrs => ({ classes: [], kv: {} });

const placeholder = (kind: keyof typeof PLACEHOLDER, index: number) => `${PLACEHOLDER[kind][0]}${index}${PLACEHOLDER[kind][1]}`;

/** The index of the fence closing the div opened at `open`, counting nested divs, or -1. */
function matchingFence(nodes: readonly SyntaxNode[], open: number, isOpening: (n: SyntaxNode) => boolean): number {
  let depth = 0;
  for (let i = open; i < nodes.length; i++) {
    const n = nodes[i] as SyntaxNode;
    if (n.name !== "DivFence") continue;
    if (isOpening(n)) depth++;
    else if (--depth === 0) return i;
  }
  return -1;
}

/** Columns for Quarto's `layout-ncol` / `layout-nrow` / `layout="[[1,1],[1]]"` (the widest row). */
function layoutColumns(attrs: Attrs, cells: number): number {
  const ncol = Number.parseInt(attrs.kv["layout-ncol"] ?? "", 10);
  if (ncol > 0) return ncol;
  const nrow = Number.parseInt(attrs.kv["layout-nrow"] ?? "", 10);
  if (nrow > 0) return Math.max(1, Math.ceil(cells / nrow));
  const layout = attrs.kv["layout"];
  if (layout) {
    try {
      const rows = JSON.parse(layout) as unknown;
      if (Array.isArray(rows)) return Math.max(1, ...rows.map((r) => (Array.isArray(r) ? r.length : 1)));
    } catch {
      // Not a layout Writer understands: one column.
    }
  }
  return 1;
}

/** `lang: "fr", region: "ca"` for a BCP 47 tag. */
function typstLang(tag: string): string {
  const [language = "en", ...rest] = tag.toLowerCase().replace(/_/g, "-").split("-");
  const region = rest.find((p) => /^[a-z]{2}$/.test(p));
  return `lang: ${typstString(/^[a-z]{2,3}$/.test(language) ? language : "en")}${region ? `, region: ${typstString(region)}` : ""}`;
}

function typstLength(value: string): string {
  return /^\d+(\.\d+)?$/.test(value) ? `${value}pt` : value;
}

class Emitter {
  parts: string[] = [];
  length = 0;
  anchors: number[] = [];
  atLineStart = true;
  lastChar = "\n";
  /** Source marker for the next block: placed directly before its content so it adds no layout. */
  pendingMarker = "";

  anchor(src: number): void {
    const n = this.anchors.length;
    if (n && this.anchors[n - 2] === this.length) this.anchors[n - 1] = src;
    else this.anchors.push(this.length, src);
  }

  write(s: string): void {
    if (!s) return;
    if (this.pendingMarker) {
      s = s.startsWith("\n") ? `\n${this.pendingMarker}${s.slice(1)}` : this.pendingMarker + s;
      this.pendingMarker = "";
    }
    this.parts.push(s);
    this.length += s.length;
    this.atLineStart = s.endsWith("\n");
    this.lastChar = s[s.length - 1] ?? this.lastChar;
  }

  text(s: string, src: number): void {
    if (!s) return;
    let out = escapeMarkup(s);
    if (this.atLineStart) out = out.replace(/^(\s*)([=+\-/])/, "$1\\$2").replace(/^(\s*\d+)\./, "$1\\.");
    this.anchor(src);
    this.write(out);
  }

  toString(): string {
    return this.parts.join("");
  }
}

const SKIP_MARKS = new Set([
  "EmphasisMark", "CodeMark", "LinkMark", "QuoteMark", "ListMark", "HeaderMark", "StrikethroughMark", "TableDelimiter",
]);
/** Blocks that emit nothing, or raw Typst the author controls, get no source marker. */
const NO_MARKER = new Set([
  "FootnoteDefinition", "LinkReference", "CommentBlock", "HTMLBlock", "ProcessingInstructionBlock", "FencedCode", "EmbedBlock", "DivFence",
]);

interface Shared {
  out: Emitter;
  clusters: Cluster[];
  events: TranslationEvent[];
  labels: string[];
  targets: LabelTarget[];
  metas: MetaRef[];
  /** Metadata conditions enclosing the content being translated, innermost last. */
  conditions: number[];
  includes: IncludeRef[];
  images: ImageRef[];
  rawBlocks: RawBlock[];
  diagnostics: Diagnostic[];
  footnotes: Map<string, SyntaxNode>;
  footnoteText: string;
  refs: boolean;
  usedFootnotes: Set<string>;
  /** Offset in footnoteText → the offset reported (the identity, or an embed's). */
  bodyOffset: (offset: number) => number;
}

/** Where a block is being translated: inside a float div, its figures and tables are subfloats. */
interface Context {
  readonly float?: FloatKind | undefined;
  /** Nested inside a div, list or quotation: page breaks are not allowed there. */
  readonly nested: boolean;
}

class BodyTranslator {
  readonly consumed = new Set<number>();
  context: Context = { nested: false };

  constructor(
    readonly text: string,
    readonly offset: (local: number) => number,
    readonly shared: Shared,
    readonly markers: boolean,
  ) {}

  get out(): Emitter {
    return this.shared.out;
  }
  src(pos: number): number {
    return this.offset(pos);
  }
  slice(from: number, to: number): string {
    return this.text.slice(from, to);
  }
  diag(from: number, to: number, message: string, severity: Diagnostic["severity"] = "warning", copy?: DiagnosticCopy): void {
    this.shared.diagnostics.push({ from: this.src(from), to: this.src(to), severity, message, ...(copy ? { copy } : {}) });
  }

  document(): void {
    const top = markdownParser.parse(this.text).topNode;
    for (let c = top.firstChild; c; c = c.nextSibling) {
      if (c.name === "FootnoteDefinition") {
        const id = /^\[\^([^\]]+)\]/.exec(this.slice(c.from, c.to))?.[1];
        if (id) this.shared.footnotes.set(id, c);
      }
    }
    this.shared.footnoteText = this.text;
    this.blocks(top);
    for (const [id, node] of this.shared.footnotes) {
      if (!this.shared.usedFootnotes.has(id)) this.diag(node.from, node.to, `Footnote [^${id}] is never referenced.`, "warning", { code: "footnote-unused", values: [id] });
    }
  }

  blocks(parent: SyntaxNode): void {
    const children: SyntaxNode[] = [];
    for (let c = parent.firstChild; c; c = c.nextSibling) children.push(c);
    this.sequence(children, parent.name === "Document");
  }

  /** Sibling blocks in order; a fenced div's content is the siblings between its fences. */
  sequence(nodes: readonly SyntaxNode[], top: boolean): void {
    for (let i = 0; i < nodes.length; i++) {
      const c = nodes[i] as SyntaxNode;
      if (this.consumed.has(c.from) || SKIP_MARKS.has(c.name)) continue;
      if (c.name === "DivFence") {
        const attributes = divFenceAttributes(this.slice(c.from, c.to));
        if (attributes === null) {
          this.diag(c.from, c.to, "This ::: closes no fenced div.", "warning", { code: "div-unopened" });
          continue;
        }
        const close = matchingFence(nodes, i, (n) => divFenceAttributes(this.slice(n.from, n.to)) !== null);
        if (close < 0) this.diag(c.from, c.to, "This fenced div has no closing :::.", "warning", { code: "div-unclosed" });
        const inner = nodes.slice(i + 1, close < 0 ? nodes.length : close);
        if (top && this.markers) this.out.pendingMarker = `#metadata((md-file, ${this.src(c.from)}))<md-src>`;
        this.div(c, parseAttrs(attributes), inner, top);
        this.out.pendingMarker = "";
        if (close < 0) return;
        i = close;
        continue;
      }
      if (top && this.markers && !NO_MARKER.has(c.name)) {
        this.out.pendingMarker = `#metadata((md-file, ${this.src(c.from)}))<md-src>`;
      }
      this.block(c);
      this.out.pendingMarker = "";
    }
  }

  /** Runs `body` with a different context, restoring the current one afterwards. */
  within(context: Partial<Context>, body: () => void): void {
    const saved = this.context;
    this.context = { ...saved, ...context };
    try {
      body();
    } finally {
      this.context = saved;
    }
  }

  block(node: SyntaxNode): void {
    const out = this.out;
    const name = node.name;
    if (/^(ATX|Setext)Heading\d$/.test(name)) return this.heading(node, Number(name.slice(-1)));
    switch (name) {
      case "Paragraph":
        if (this.shortcodeParagraph(node)) return;
        if (this.figureParagraph(node)) return;
        out.write("\n");
        this.inline(node, node.from, node.to);
        out.write("\n");
        return;
      case "Blockquote":
        out.anchor(this.src(node.from));
        out.write("\n#quote(block: true)[\n");
        this.within({ nested: true }, () => this.blocks(node));
        out.write("];\n");
        return;
      case "BulletList":
      case "OrderedList":
        return this.within({ nested: true }, () => this.list(node));
      case "FencedCode":
      case "CodeBlock":
        return this.code(node);
      case "MathBlock":
        return this.mathBlock(node);
      case "Table":
        return this.table(node);
      case "HorizontalRule":
        out.write("\n#line(length: 100%);\n");
        return;
      case "EmbedBlock":
        return this.embed(node);
      case "FootnoteDefinition":
      case "LinkReference":
      case "CommentBlock":
        return;
      case "HTMLBlock":
      case "ProcessingInstructionBlock":
        this.diag(node.from, node.to, "Raw HTML is not rendered in PDF output.", "warning", { code: "html-unsupported" });
        return;
      default:
        this.diag(node.from, node.to, `Unsupported Markdown block: ${name}.`, "warning", { code: "block-unsupported", values: [name] });
    }
  }

  /** Ends a block's body so its last paragraph runs on to what follows (a proof's QED mark). */
  closeBody(): void {
    if (!this.out.atLineStart) this.out.write("\n");
  }

  /** A Quarto fenced div: conditional content, a callout, a theorem, a proof, a float or a listing. */
  div(fence: SyntaxNode, attrs: Attrs, inner: readonly SyntaxNode[], top: boolean): void {
    const out = this.out;
    const last = inner[inner.length - 1];
    const range = { from: this.src(fence.from), to: this.src(last ? last.to : fence.to) };
    const visibility = conditionalVisibility(attrs, "typst");
    if (visibility === false) return;
    if (visibility === "meta") {
      const index = this.metaRef({ use: "condition", attrs, ...range });
      out.anchor(this.src(fence.from));
      out.write(`\n#if ${placeholder("meta", index)} [`);
      this.shared.conditions.push(index);
      try {
        this.within({ nested: true }, () => this.sequence(inner, top));
      } finally {
        this.shared.conditions.pop();
      }
      out.write("\n]\n");
      return;
    }
    out.anchor(this.src(fence.from));
    // ::: {#refs} ::: places the bibliography, as in Pandoc.
    if (attrs.id === "refs") {
      this.shared.refs = true;
      out.write("\n#writer-references()\n");
      return;
    }
    const kind = attrs.id ? refKindOf(attrs.id) : undefined;
    const callout = attrs.classes.map((c) => /^callout-(\w+)$/.exec(c)?.[1]).find((t): t is CalloutType => (CALLOUT_TYPES as readonly string[]).includes(t ?? ""));
    if (callout) return this.callout(callout, attrs, inner, top);
    if (kind && REF_KINDS[kind].typst?.startsWith("writer-")) return this.theorem(kind, attrs, inner, top);
    const environment = attrs.classes.find((c): c is EnvironmentClass => c in ENVIRONMENTS);
    if (environment) return this.environment(environment, attrs, inner, top);
    if (kind === "fig" || kind === "tbl") return this.floatDiv(kind, attrs, inner, top);
    if (kind === "lst") return this.listing(attrs, () => this.within({ nested: true }, () => this.sequence(inner, top)));
    const lang = attrs.kv["lang"];
    if (lang) {
      out.write(`\n#text(${typstLang(lang)})[`);
      this.within({ nested: true }, () => this.sequence(inner, top));
      out.write("\n]\n");
      return;
    }
    this.sequence(inner, top);
  }

  /** A title from an attribute (Markdown), or from a heading opening the div, which is then left out of its body. */
  divTitle(attrs: Attrs, key: string, inner: readonly SyntaxNode[]): { title: string; body: readonly SyntaxNode[] } {
    const out = this.out;
    const attribute = attrs.kv[key];
    if (attribute !== undefined) return { title: `[${translateInline(attribute)}]`, body: inner };
    const first = inner[0];
    if (first && /^(ATX|Setext)Heading\d$/.test(first.name)) {
      const marks = first.getChildren("HeaderMark");
      let from = marks[0] && marks[0].from === first.from ? marks[0].to : first.from;
      let to = marks.length > 1 ? (marks[marks.length - 1]?.from ?? first.to) : first.to;
      if (first.name.startsWith("Setext")) {
        from = first.from;
        to = marks[0]?.from ?? first.to;
      }
      // Translate the heading's text, then lift it out of the output into
      // the title argument (citations in it keep their placeholders).
      const saved = { parts: out.parts.length, length: out.length, anchors: out.anchors.length, atLineStart: out.atLineStart, lastChar: out.lastChar, marker: out.pendingMarker };
      out.pendingMarker = "";
      this.inline(first, from, to, true);
      const written = out.parts.splice(saved.parts).join("");
      out.length = saved.length;
      out.anchors.length = saved.anchors;
      out.atLineStart = saved.atLineStart;
      out.lastChar = saved.lastChar;
      out.pendingMarker = saved.marker;
      return { title: `[${written}]`, body: inner.slice(1) };
    }
    return { title: "none", body: inner };
  }

  callout(type: CalloutType, attrs: Attrs, inner: readonly SyntaxNode[], top: boolean): void {
    const { title, body } = this.divTitle(attrs, "title", inner);
    const appearance = ["default", "simple", "minimal"].includes(attrs.kv["appearance"] ?? "") ? attrs.kv["appearance"] : "default";
    const kind = CALLOUT_KIND[type];
    const typstKind = REF_KINDS[kind].typst as string;
    this.out.write(`\n#writer-callout-figure(${typstString(typstKind)}, ${attrs.id ? typstString(kind) : "none"}, type: ${typstString(type)}, title: ${title}, appearance: ${typstString(appearance ?? "default")})[`);
    this.within({ nested: true, float: undefined }, () => this.sequence(body, top));
    this.closeBody();
    this.out.write("]");
    this.label(attrs.id, kind);
    this.out.write("\n");
  }

  theorem(kind: RefKind, attrs: Attrs, inner: readonly SyntaxNode[], top: boolean): void {
    const { title, body } = this.divTitle(attrs, "name", inner);
    this.out.write(`\n#writer-theorem(${typstString(REF_KINDS[kind].typst as string)}, title: ${title})[`);
    this.within({ nested: true, float: undefined }, () => this.sequence(body, top));
    this.closeBody();
    this.out.write("]");
    this.label(attrs.id, kind);
    this.out.write("\n");
  }

  environment(name: EnvironmentClass, attrs: Attrs, inner: readonly SyntaxNode[], top: boolean): void {
    const { title, body } = this.divTitle(attrs, "name", inner);
    this.out.write(`\n#writer-environment(${typstString(name)}, title: ${title}, qed: ${name === "proof"})[`);
    this.within({ nested: true, float: undefined }, () => this.sequence(body, top));
    this.closeBody();
    this.out.write("]\n");
  }

  /** `::: {#fig-x}` / `::: {#tbl-x}`: content (subfigures, laid out by `layout-ncol`), captioned by its last paragraph. */
  floatDiv(kind: "fig" | "tbl", attrs: Attrs, inner: readonly SyntaxNode[], top: boolean): void {
    const out = this.out;
    const last = inner[inner.length - 1];
    const caption = last && last.name === "Paragraph" && !this.isFigureParagraph(last) ? last : undefined;
    const cells = caption ? inner.slice(0, -1) : inner;
    const columns = layoutColumns(attrs, cells.length);
    out.write(`\n#figure(kind: ${typstString(REF_KINDS[kind].typst as string)}, numbering: ${attrs.id ? `writer-number(${typstString(kind)})` : "none"}`);
    if (caption) {
      out.write(`, caption: figure.caption(position: ${kind === "tbl" ? "top" : "bottom"})[`);
      this.inline(caption, caption.from, caption.to, true);
      out.write("]");
    }
    out.write(", [");
    this.within({ nested: true, float: kind }, () => {
      if (cells.length > 1 || columns > 1) {
        out.write(`\n#writer-subfloats(columns: ${columns}`);
        for (const cell of cells) {
          out.write(", [");
          this.sequence([cell], top);
          out.write("\n]");
        }
        out.write(")\n");
      } else this.sequence(cells, top);
    });
    out.write("])");
    this.label(attrs.id, kind);
    out.write("\n");
  }

  /** A listing: code with a caption above it (`lst-cap`), numbered when labelled. */
  listing(attrs: Attrs, content: () => void): void {
    const out = this.out;
    const cap = attrs.kv["lst-cap"];
    out.write(`\n#figure(kind: "quarto-float-lst", numbering: ${attrs.id ? `writer-number("lst")` : "none"}`);
    if (cap !== undefined) out.write(`, caption: figure.caption(position: top)[${translateInline(cap)}]`);
    out.write(", [");
    content();
    out.write("\n])");
    this.label(attrs.id, "lst");
    out.write("\n");
  }

  metaRef(ref: MetaRef): number {
    this.shared.metas.push(ref);
    return this.shared.metas.length - 1;
  }

  heading(node: SyntaxNode, level: number): void {
    const marks = node.getChildren("HeaderMark");
    let from = marks[0] && marks[0].from === node.from ? marks[0].to : node.from;
    let to = marks.length > 1 ? (marks[marks.length - 1]?.from ?? node.to) : node.to;
    if (node.name.startsWith("Setext")) {
      from = node.from;
      to = marks[0]?.from ?? node.to;
    }
    const attr = ATTR_TAIL.exec(this.slice(from, to));
    const attrs = attr ? parseAttrs(attr[1] ?? "") : { classes: [], kv: {} };
    if (attr) to = from + attr.index;
    this.out.anchor(this.src(node.from));
    // The source marker goes inside the heading: templates may start a new
    // page in a heading's show rule, and the marker must land on that page.
    const marker = this.out.pendingMarker;
    this.out.pendingMarker = "";
    // `{.appendix}` starts the appendices: chapters are lettered from here.
    if (attrs.classes.includes("appendix")) this.out.write("\n#writer-appendix-start()");
    const numbering = attrs.classes.includes("unnumbered") ? ", numbering: none" : "";
    const outlined = attrs.classes.includes("unlisted") ? ", outlined: false" : "";
    this.out.write(`\n#heading(level: ${level}${numbering}${outlined})[${marker}`);
    this.inline(node, from, to, true);
    this.out.write("]");
    this.label(attrs.id, "sec", level);
    this.out.write("\n");
  }

  label(id: string | undefined, kind: RefKind, level?: number): void {
    if (!id) return;
    this.out.write(` <${typstLabel(id)}>`);
    this.shared.labels.push(id);
    const condition = this.shared.conditions[this.shared.conditions.length - 1];
    this.shared.targets.push({ label: id, kind, ...(level !== undefined ? { level } : {}), ...(condition !== undefined ? { condition } : {}) });
  }

  list(node: SyntaxNode): void {
    const out = this.out;
    out.anchor(this.src(node.from));
    let start = "";
    if (node.name === "OrderedList") {
      const mark = node.firstChild?.getChild("ListMark");
      const n = mark ? Number.parseInt(this.slice(mark.from, mark.to), 10) : 1;
      if (n !== 1) start = `start: ${n}, `;
    }
    out.write(`\n#${node.name === "BulletList" ? "list" : "enum"}(${start}\n`);
    for (let item = node.firstChild; item; item = item.nextSibling) {
      if (item.name !== "ListItem") continue;
      out.write("[");
      out.atLineStart = true;
      for (let c = item.firstChild; c; c = c.nextSibling) {
        if (c.name === "ListMark" || c.name === "Task") continue;
        if (c.name === "Paragraph") this.inline(c, c.from, c.to);
        else this.block(c);
      }
      out.write("],\n");
    }
    out.write(");\n");
  }

  code(node: SyntaxNode): void {
    const info = node.getChild("CodeInfo");
    const code = node.getChild("CodeText");
    const lang = info ? this.slice(info.from, info.to).trim() : "";
    const body = code ? this.slice(code.from, code.to) : "";
    const out = this.out;
    if (lang === "{=typst}") {
      out.write("\n");
      if (code) out.anchor(this.src(code.from));
      const typstFrom = out.length;
      out.write(body);
      this.shared.rawBlocks.push({ typstFrom, typstTo: out.length, from: this.src(node.from), to: this.src(node.to) });
      out.write("\n");
      return;
    }
    if (lang.startsWith("{=")) return; // raw block for another output format
    out.anchor(this.src(node.from));
    const cell = codeCell(lang, body);
    if (cell) return this.cell(cell);
    // ```{.python #lst-x lst-cap="Caption"} — attributes, and a listing when labelled lst-.
    const braced = /^\{(.*)\}$/.exec(lang);
    const attrs = braced ? parseAttrs(braced[1] ?? "") : undefined;
    const l = (attrs ? attrs.classes[0] : lang.replace(/^\.?/, "").split(/\s/)[0]) ?? "";
    const raw = `#raw(block: true${l ? `, lang: ${typstString(l)}` : ""}, ${typstString(body)});`;
    if (attrs?.id && refKindOf(attrs.id) === "lst") return this.listing(attrs, () => out.write(`\n${raw}`));
    out.write(`\n${raw}\n`);
  }

  /** A Quarto code cell: its code (unless `echo: false`) and a placeholder for its output, a figure or table when labelled. */
  cell(cell: NonNullable<ReturnType<typeof codeCell>>): void {
    const out = this.out;
    const o = cell.options;
    if (optionFalse(o["include"])) return;
    const diagram = cell.language === "mermaid" || cell.language === "dot";
    const echo = o["echo"] !== undefined ? !optionFalse(o["echo"]) : !diagram;
    if (echo && cell.code.trim()) out.write(`\n#raw(block: true, lang: ${typstString(cell.language)}, ${typstString(cell.code.replace(/\n+$/, ""))});\n`);
    if (optionFalse(o["eval"]) || optionFalse(o["output"])) return;
    const output = `writer-cell-output(${typstString(cell.language)})`;
    const label = o["label"];
    const kind = label ? refKindOf(label) : undefined;
    if (label && (kind === "fig" || kind === "tbl")) {
      const caption = o[`${kind}-cap`];
      out.write(`\n#figure(kind: ${typstString(REF_KINDS[kind].typst as string)}, numbering: writer-number(${typstString(kind)})`);
      if (caption !== undefined) out.write(`, caption: figure.caption(position: ${kind === "tbl" ? "top" : "bottom"})[${translateInline(caption)}]`);
      out.write(`, ${output})`);
      this.label(label, kind);
      out.write("\n");
      return;
    }
    out.write(`\n#${output}\n`);
  }

  math(latex: string, at: number): string {
    for (const p of lintMath(latex)) this.diag(at + p.offset, at + p.offset + 1, `Math: ${p.message}`, "warning", p.copy);
    return typstString(normalizeBars(latex));
  }

  mathBlock(node: SyntaxNode): void {
    const raw = this.slice(node.from, node.to);
    const m = /^\$\$([\s\S]*?)\$\$\s*(?:\{([^}]*)\})?\s*$/.exec(raw);
    if (!m) {
      this.diag(node.from, node.to, "Unclosed $$ math block.", "error", { code: "math-unclosed" });
      return;
    }
    const inner = m[1] ?? "";
    const attrs = m[2] ? parseAttrs(m[2]) : undefined;
    const lead = inner.length - inner.trimStart().length;
    this.out.anchor(this.src(node.from));
    const latex = this.math(inner.trim(), node.from + 2 + lead);
    this.out.write(`\n#mitex(${latex}${attrs?.id ? ", numbering: writer-equation-number" : ""})`);
    this.label(attrs?.id, "eq");
    this.out.write("\n");
  }

  image(target: string, wikilink: boolean, from: number, to: number, width?: string): string {
    const index = this.shared.images.length;
    this.shared.images.push({
      target,
      wikilink,
      from: this.src(from),
      to: this.src(to),
      ...(width !== undefined ? { width: typstLength(width) } : {}),
    });
    return `${PLACEHOLDER.image[0]}${index}${PLACEHOLDER.image[1]}`;
  }

  /** Whether a paragraph holds only an image (plus attributes). */
  isFigureParagraph(node: SyntaxNode): boolean {
    return isFigureParagraph(node, (from, to) => this.slice(from, to));
  }

  /**
   * A paragraph holding only an image (plus attributes) becomes a figure;
   * inside a figure div, a subfigure when it has a caption or label.
   */
  figureParagraph(node: SyntaxNode): boolean {
    if (!this.isFigureParagraph(node)) return false;
    const img = node.firstChild as SyntaxNode;
    const tail = this.slice(img.to, node.to);
    const attrs = tail.trim() ? parseAttrs(tail.trim().slice(1, -1)) : NO_ATTRS();
    const marks = img.getChildren("LinkMark");
    const url = img.getChild("URL");
    const altFrom = marks[0]?.to ?? img.from;
    const altTo = marks[1]?.from ?? altFrom;
    const path = url ? this.slice(url.from, url.to).replace(/^<|>$/g, "") : "";
    const out = this.out;
    out.anchor(this.src(node.from));
    const image = this.image(path, false, img.from, img.to, attrs.kv["width"]);
    const sub = this.context.float === "fig";
    if (sub && !attrs.id && altTo <= altFrom) {
      out.write(`\n#box(${image})\n`);
      return true;
    }
    const kind = sub ? "\"quarto-subfloat-fig\"" : "\"quarto-float-fig\"";
    const numbering = sub ? "" : attrs.id ? `, numbering: writer-number("fig")` : ", numbering: none";
    if (altTo > altFrom) {
      out.write(`\n#figure(kind: ${kind}, box(${image}), caption: [`);
      this.inline(img, altFrom, altTo, true);
      out.write(`]${numbering})`);
    } else {
      out.write(`\n#figure(kind: ${kind}, box(${image})${numbering})`);
    }
    this.label(attrs.id, "fig");
    out.write("\n");
    return true;
  }

  /** A paragraph holding only `{{< pagebreak >}}` or `{{< include file >}}`. */
  shortcodeParagraph(node: SyntaxNode): boolean {
    const only = node.firstChild;
    if (!only || only.name !== "Shortcode" || only.nextSibling || this.slice(node.from, node.to).trim() !== this.slice(only.from, only.to)) return false;
    const code = shortcode(this.slice(only.from, only.to));
    if (!code || code.escaped) return false;
    if (code.name === "pagebreak") {
      if (this.context.nested) this.diag(node.from, node.to, "A page break cannot be inside a div, list or quotation; it is left out.", "warning", { code: "pagebreak-nested" });
      else this.out.write("\n#pagebreak(weak: true)\n");
      return true;
    }
    if (code.name === "include") {
      const target = (code.args[0] ?? "").replace(/\.qmd$/i, "");
      this.out.anchor(this.src(node.from));
      const index = this.shared.includes.length;
      this.shared.includes.push({ target, wikilink: false, from: this.src(node.from), to: this.src(node.to) });
      this.out.write(`\n${placeholder("include", index)}\n`);
      return true;
    }
    return false;
  }

  embed(node: SyntaxNode): void {
    const raw = this.slice(node.from, node.to);
    const m = /^!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\](?:\{([^}]*)\})?/.exec(raw);
    const target = (m?.[1] ?? "").trim();
    const out = this.out;
    out.anchor(this.src(node.from));
    if (IMAGE_EXTENSION.test(target)) {
      const attrs = m?.[3] ? parseAttrs(m[3]) : { classes: [], kv: {} };
      // Obsidian's ![[img.png|300]] sets a width in pixels.
      const width = attrs.kv["width"] ?? (/^\d+$/.test(m?.[2] ?? "") ? `${m?.[2]}pt` : undefined);
      const image = this.image(target, true, node.from, node.to, width);
      if (this.context.float === "fig") out.write(`\n#figure(kind: "quarto-subfloat-fig", box(${image}))`);
      else out.write(`\n#figure(kind: "quarto-float-fig", box(${image})${attrs.id ? `, numbering: writer-number("fig")` : ", numbering: none"})`);
      this.label(attrs.id, "fig");
      out.write("\n");
      return;
    }
    const index = this.shared.includes.length;
    this.shared.includes.push({ target, wikilink: true, from: this.src(node.from), to: this.src(node.to) });
    out.write(`\n${PLACEHOLDER.include[0]}${index}${PLACEHOLDER.include[1]}\n`);
  }

  table(node: SyntaxNode): void {
    const out = this.out;
    const rows = node.getChildren("TableRow");
    const header = node.getChild("TableHeader");
    const delimiter = node.getChildren("TableDelimiter").find((d) => /-/.test(this.slice(d.from, d.to)));
    const aligns = delimiter
      ? this.slice(delimiter.from, delimiter.to)
          .replace(/^\s*\||\|\s*$/g, "")
          .split("|")
          .map((cell) => {
            const s = cell.trim();
            return s.startsWith(":") && s.endsWith(":") ? "center" : s.endsWith(":") ? "right" : "left";
          })
      : [];
    const cols = header ? this.cellRanges(header).length : aligns.length;
    let caption: SyntaxNode | null = null;
    const next = node.nextSibling;
    if (next?.name === "Paragraph" && /^(:|Table:)\s/.test(this.slice(next.from, next.to))) {
      caption = next;
      this.consumed.add(next.from);
    }
    out.anchor(this.src(node.from));
    const alignList = (aligns.length ? aligns : Array<string>(cols).fill("left")).slice(0, cols);
    const args = `columns: ${cols}, align: (${alignList.join(", ")},), stroke: none`;
    const sub = this.context.float === "tbl";
    out.write(caption ? `\n#figure(kind: ${sub ? "\"quarto-subfloat-tbl\"" : "\"quarto-float-tbl\""}, table(${args},\n` : `\n#table(${args},\n`);
    out.write("table.hline(),\n");
    if (header) {
      out.write("table.header(");
      this.cells(header, cols);
      out.write("),\ntable.hline(stroke: 0.5pt),\n");
    }
    for (const row of rows) {
      this.cells(row, cols);
      out.write("\n");
    }
    out.write("table.hline(),\n)");
    if (caption) {
      const lead = /^(:|Table:)\s*/.exec(this.slice(caption.from, caption.to))?.[0].length ?? 0;
      const capFrom = caption.from + lead;
      let capTo = caption.to;
      let attrs: Attrs | undefined;
      const a = ATTR_TAIL.exec(this.slice(capFrom, capTo));
      if (a) {
        attrs = parseAttrs(a[1] ?? "");
        capTo = capFrom + a.index;
      }
      out.write(", caption: figure.caption(position: top)[");
      this.inline(caption, capFrom, capTo, true);
      out.write(`]${sub ? "" : attrs?.id ? `, numbering: writer-number("tbl")` : ", numbering: none"})`);
      this.label(attrs?.id, "tbl");
    }
    out.write("\n");
  }

  cellRanges(row: SyntaxNode): [number, number][] {
    const pipes = row.getChildren("TableDelimiter").map((d) => d.from);
    const bounds = [row.from - 1, ...pipes, row.to];
    const ranges: [number, number][] = [];
    for (let i = 0; i + 1 < bounds.length; i++) {
      const from = (bounds[i] ?? 0) + 1;
      const to = bounds[i + 1] ?? from;
      if (to <= from && (i === 0 || i === bounds.length - 2)) continue; // leading/trailing pipe
      ranges.push([from, to]);
    }
    return ranges;
  }

  cells(row: SyntaxNode, cols: number): void {
    const ranges = this.cellRanges(row).slice(0, cols);
    while (ranges.length < cols) ranges.push([row.to, row.to]);
    for (const [from, to] of ranges) {
      this.out.write("[");
      this.inline(row, from, to, true);
      this.out.write("], ");
    }
  }

  /** Translates the inline content of `node` within [from, to). */
  inline(node: SyntaxNode, from: number, to: number, trim = false): void {
    let pos = from;
    const gap = (a: number, b: number) => {
      if (b <= a) return;
      let s = this.slice(a, b).replace(/[ \t]*\n[ \t>]*/g, " ");
      if (trim) {
        if (a === from) s = s.replace(/^\s+/, "");
        if (b === to) s = s.replace(/\s+$/, "");
      }
      if (this.out.lastChar === " " || this.out.lastChar === "\n") s = s.replace(/^ +/, "");
      this.out.text(s, this.src(a));
    };
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.to <= from || c.from >= to) continue;
      if (SKIP_MARKS.has(c.name)) {
        gap(pos, c.from);
        pos = c.to;
        continue;
      }
      gap(pos, Math.max(pos, c.from));
      this.inlineNode(c);
      pos = c.to;
    }
    gap(pos, to);
  }

  /** Content between the first and last mark children (emphasis and the like). */
  inner(node: SyntaxNode, mark: string): void {
    const marks = node.getChildren(mark);
    const from = marks[0]?.to ?? node.from;
    const to = marks.length > 1 ? (marks[marks.length - 1]?.from ?? node.to) : node.to;
    this.inline(node, from, to);
  }

  inlineNode(node: SyntaxNode): void {
    const out = this.out;
    const text = () => this.slice(node.from, node.to);
    out.anchor(this.src(node.from));
    switch (node.name) {
      case "Emphasis":
        out.write("#emph[");
        this.inner(node, "EmphasisMark");
        out.write("];");
        return;
      case "StrongEmphasis":
        out.write("#strong[");
        this.inner(node, "EmphasisMark");
        out.write("];");
        return;
      case "Strikethrough":
        out.write("#strike[");
        this.inner(node, "StrikethroughMark");
        out.write("];");
        return;
      case "InlineCode":
        out.write(`#raw(${typstString(text().replace(/^`+\s?|\s?`+$/g, ""))});`);
        return;
      case "InlineMath":
        out.write(`#mi(${this.math(text().slice(1, -1), node.from + 1)});`);
        return;
      case "HardBreak":
        out.write(" \\\n");
        return;
      case "Escape":
        out.text(text().slice(1), this.src(node.from + 1));
        return;
      case "Entity": {
        const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&quot;": '"' };
        out.text(entities[text()] ?? text(), this.src(node.from));
        return;
      }
      case "Link": {
        const marks = node.getChildren("LinkMark");
        const url = node.getChild("URL");
        const open = marks[0];
        const close = marks[1];
        if (!url || !open || !close) {
          out.text(text(), this.src(node.from));
          return;
        }
        out.write(`#link(${typstString(this.slice(url.from, url.to).replace(/^<|>$/g, ""))})[`);
        this.inline(node, open.to, close.from);
        out.write("];");
        return;
      }
      case "Autolink":
      case "URL":
        out.write(`#link(${typstString(text().replace(/^<|>$/g, ""))});`);
        return;
      case "Image": {
        const url = node.getChild("URL");
        out.write(`#box(${this.image(url ? this.slice(url.from, url.to).replace(/^<|>$/g, "") : "", false, node.from, node.to)});`);
        return;
      }
      case "Wikilink": {
        const [target = "", alias] = text().slice(2, -2).split("|");
        out.text((alias ?? target.split("/").pop() ?? target).trim(), this.src(node.from + 2));
        return;
      }
      case "FootnoteReference":
        return this.footnote(node);
      case "Citation":
        return this.cluster(node, true);
      case "AtReference":
        return this.cluster(node, false);
      case "HTMLTag": {
        // lezer is more lenient than CommonMark ("a < b > c" parses as a tag).
        // Real tags are dropped (their content stays); anything else is text.
        const tag = text();
        if (/^<br\s*\/?>$/i.test(tag)) out.write(" \\\n");
        else if (!/^<\/?[A-Za-z][A-Za-z0-9-]*(\s[^<>]*)?\/?>$/.test(tag)) out.text(tag, this.src(node.from));
        return;
      }
      case "Comment":
        return;
      case "Span":
        return this.span(node);
      case "Shortcode":
        return this.inlineShortcode(node);
      default:
        if (node.firstChild) this.inline(node, node.from, node.to);
        else out.text(text(), this.src(node.from));
    }
  }

  /** `[text]{.smallcaps}`, `{.underline}`, `{.mark}`, `{lang=fr}`, and conditional spans. */
  span(node: SyntaxNode): void {
    const out = this.out;
    const marks = node.getChildren("SpanMark");
    const attrNode = node.getChild("SpanAttributes");
    const from = marks[0]?.to ?? node.from;
    const to = marks[1]?.from ?? node.to;
    const attrs = attrNode ? parseAttrs(this.slice(attrNode.from + 1, attrNode.to - 1)) : NO_ATTRS();
    const visibility = conditionalVisibility(attrs, "typst");
    if (visibility === false) return;
    const wrappers: string[] = [];
    if (visibility === "meta") {
      const index = this.metaRef({ use: "condition", attrs, from: this.src(node.from), to: this.src(node.to) });
      wrappers.push(`if ${placeholder("meta", index)} `);
    }
    if (attrs.kv["lang"]) wrappers.push(`text(${typstLang(attrs.kv["lang"])})`);
    if (attrs.classes.includes("smallcaps")) wrappers.push("smallcaps");
    if (attrs.classes.includes("underline") || attrs.classes.includes("ul")) wrappers.push("underline");
    if (attrs.classes.includes("mark")) wrappers.push("highlight");
    if (!wrappers.length) return this.inline(node, from, to);
    out.write(`#${wrappers.map((w) => `${w}[`).join("#")}`);
    this.inline(node, from, to);
    out.write(`${"]".repeat(wrappers.length)};`);
  }

  /** `{{< meta key >}}` (resolved at assembly); other shortcodes are block-level or unknown. */
  inlineShortcode(node: SyntaxNode): void {
    const raw = this.slice(node.from, node.to);
    const code = shortcode(raw);
    if (!code) return this.out.text(raw, this.src(node.from));
    if (code.escaped) return this.out.text(raw.slice(1, -1), this.src(node.from + 1));
    if (code.name === "meta" && code.args[0]) {
      const index = this.metaRef({ use: "text", key: code.args[0], from: this.src(node.from), to: this.src(node.to) });
      this.out.write(placeholder("meta", index));
      return;
    }
    if (code.name === "pagebreak" || code.name === "include") {
      this.diag(node.from, node.to, `{{< ${code.name} >}} must be on a line of its own.`, "warning", { code: "shortcode-inline", values: [code.name] });
      return;
    }
    this.diag(node.from, node.to, `Writer does not support the {{< ${code.name} >}} shortcode; it is left out.`, "warning", { code: "shortcode-unsupported", values: [code.name] });
  }

  cluster(node: SyntaxNode, bracketed: boolean): void {
    const raw = this.slice(node.from, node.to);
    const index = this.shared.clusters.length;
    this.shared.clusters.push({
      bracketed,
      items: parseCluster(bracketed ? raw.slice(1, -1) : raw),
      from: this.src(node.from),
      to: this.src(node.to),
    });
    this.shared.events.push({ t: "cluster", index });
    this.out.write(`${PLACEHOLDER.cluster[0]}${index}${PLACEHOLDER.cluster[1]}`);
  }

  footnote(node: SyntaxNode): void {
    const id = this.slice(node.from + 2, node.to - 1);
    const def = this.shared.footnotes.get(id);
    if (!def) {
      this.diag(node.from, node.to, `Footnote [^${id}] has no definition.`, "error", { code: "footnote-missing", values: [id] });
      return;
    }
    if (this.shared.usedFootnotes.has(id)) this.diag(node.from, node.to, `Footnote [^${id}] is referenced more than once.`, "warning", { code: "footnote-duplicate", values: [id] });
    this.shared.usedFootnotes.add(id);
    // De-indent the definition and translate it in place. Definitions always
    // live at the top level of the record body, whose text is footnoteText.
    const source = this.shared.footnoteText;
    const raw = source.slice(def.from, def.to);
    const head = /^\[\^[^\]]+\]:[ \t]?/.exec(raw)?.[0].length ?? 0;
    const lines = raw.slice(head).split("\n");
    let body = "";
    const starts: [number, number][] = [];
    let srcPos = def.from + head;
    lines.forEach((line, i) => {
      const strip = i === 0 ? 0 : Math.min(4, /^ */.exec(line)?.[0].length ?? 0);
      starts.push([body.length, srcPos + strip]);
      body += line.slice(strip) + (i < lines.length - 1 ? "\n" : "");
      srcPos += line.length + 1;
    });
    const map = (local: number) => {
      let at: [number, number] = starts[0] ?? [0, def.from];
      for (const s of starts) if (s[0] <= local) at = s;
      return at[1] + (local - at[0]);
    };
    this.shared.events.push({ t: "fn-open" });
    this.out.write("#footnote[");
    const sub = new BodyTranslator(body, (local) => this.shared.bodyOffset(map(local)), this.shared, false);
    let first = true;
    for (let c = markdownParser.parse(body).topNode.firstChild; c; c = c.nextSibling) {
      if (c.name === "Paragraph") {
        if (!first) sub.out.write(" \\ ");
        sub.inline(c, c.from, c.to, true);
      } else sub.block(c);
      first = false;
    }
    this.out.write("];");
    this.shared.events.push({ t: "fn-close" });
  }
}

/**
 * Translates a record body (no frontmatter). With `at`, every offset maps to
 * that one body offset: Markdown standing in for an embed (a quotation) maps
 * to the embed in the record that holds it.
 */
export function translateRecord(body: string, options: { markers?: boolean; at?: number } = {}): TranslatedRecord {
  const shared: Shared = {
    out: new Emitter(),
    clusters: [],
    events: [],
    labels: [],
    targets: [],
    metas: [],
    conditions: [],
    includes: [],
    images: [],
    rawBlocks: [],
    diagnostics: [],
    footnotes: new Map(),
    footnoteText: body,
    usedFootnotes: new Set(),
    refs: false,
    bodyOffset: options.at === undefined ? (x) => x : () => options.at ?? 0,
  };
  shared.out.write(HEADER);
  new BodyTranslator(body, shared.bodyOffset, shared, options.markers ?? true).document();
  return {
    typst: shared.out.toString(),
    anchors: shared.out.anchors,
    clusters: shared.clusters,
    events: shared.events,
    labels: shared.labels,
    targets: shared.targets,
    metas: shared.metas,
    includes: shared.includes,
    images: shared.images,
    rawBlocks: shared.rawBlocks,
    diagnostics: shared.diagnostics,
    refs: shared.refs,
  };
}

/** Translates short inline Markdown (titles, author names, abstracts) to Typst markup. */
export function translateInline(markdown: string): string {
  const opens = Object.values(PLACEHOLDER).map((p) => p[0]).join("");
  const closes = Object.values(PLACEHOLDER).map((p) => p[1]).join("");
  const placeholders = new RegExp(`[${opens}]\\d+[${closes}]`, "g");
  return translateRecord(markdown, { markers: false }).typst.slice(HEADER.length).trim().replace(placeholders, "");
}
