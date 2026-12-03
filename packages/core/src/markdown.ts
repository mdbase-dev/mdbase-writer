// The writer's Markdown dialect: CommonMark + GFM tables/strikethrough, plus
// the Pandoc/Quarto conventions for scholarly writing and mdbase embeds.
// The same extensions configure the CodeMirror language, so the editor and
// the translator agree on every offset.
import type { SyntaxNode } from "@lezer/common";
import {
  parser as baseParser,
  GFM,
  type BlockContext,
  type InlineContext,
  type Line,
  type MarkdownConfig,
} from "@lezer/markdown";

/** A standalone image and its optional Pandoc figure attributes occupy one block. */
export function isFigureParagraph(node: SyntaxNode, slice: (from: number, to: number) => string): boolean {
  const image = node.firstChild;
  if (node.name !== "Paragraph" || image?.name !== "Image" || image.from !== node.from || image.nextSibling) return false;
  const tail = slice(image.to, node.to).trim();
  return !tail || /^\{[^}]*\}$/.test(tail);
}

const CHAR_AT = 64;
const CHAR_OPEN_BRACKET = 91;
const CHAR_CLOSE_BRACKET = 93;
const CHAR_DOLLAR = 36;
const CHAR_BANG = 33;
const CHAR_CARET = 94;
const CHAR_BACKSLASH = 92;
const CHAR_PAREN = 40;
const CHAR_OPEN_BRACE = 123;
const CHAR_COLON = 58;

/** Pandoc citekey: starts with a letter, digit or _, may contain internal punctuation. */
export const CITEKEY = /[\p{L}\p{N}_](?:[\p{L}\p{N}_:.#$%&\-+?<>~/]*[\p{L}\p{N}_])?/u;
const CITEKEY_AT_START = new RegExp(`^${CITEKEY.source}`, "u");
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const ITEM_HAS_KEY = /(?:^|[^\p{L}\p{N}_])-?@[\p{L}\p{N}_]/u;

function matchingBracket(cx: InlineContext, open: number): number {
  let depth = 0;
  for (let i = open; i < cx.end; i++) {
    const ch = cx.char(i);
    if (ch === CHAR_BACKSLASH) {
      i++;
      continue;
    }
    if (ch === CHAR_OPEN_BRACKET) depth++;
    else if (ch === CHAR_CLOSE_BRACKET && --depth === 0) return i;
  }
  return -1;
}

/**
 * A fenced div fence line (Pandoc `fenced_divs`, as Quarto uses them): three
 * or more colons, then attributes (or a single class word) on an opening
 * fence, or nothing on a closing one. Trailing colons are allowed.
 */
export const DIV_FENCE = /^ {0,3}(:{3,})[ \t]*(.*?)[ \t]*$/;

/** The attributes of an opening fence line, or null for a closing fence (or not a fence). */
export function divFenceAttributes(line: string): string | null {
  const m = DIV_FENCE.exec(line);
  if (!m) return null;
  const rest = (m[2] ?? "").replace(/[ \t]*:*$/, "");
  if (!rest) return null;
  const braces = /^\{([^{}]*)\}$/.exec(rest);
  if (braces) return braces[1] ?? "";
  // `::: Warning` is shorthand for `::: {.Warning}`; `::: Warning {#id}` adds attributes.
  const word = /^([^\s{}]+)(?:[ \t]+\{([^{}]*)\})?$/.exec(rest);
  return word ? `.${word[1]}${word[2] ? ` ${word[2]}` : ""}` : null;
}

const isDivFence = (text: string) => {
  const m = DIV_FENCE.exec(text);
  if (!m) return false;
  const rest = (m[2] ?? "").replace(/[ \t]*:*$/, "");
  return !rest || divFenceAttributes(text) !== null;
};

/** A Quarto shortcode, `{{< name args >}}`; `{{{< … >}}}` is an escaped one, kept as text. */
export const SHORTCODE = /^\{\{\{?<\s*([\s\S]*?)\s*>\}\}\}?/;

export const writerMarkdown: MarkdownConfig = {
  defineNodes: [
    "Citation",
    "AtReference",
    "InlineMath",
    "FootnoteReference",
    "Wikilink",
    "FootnoteDefinition",
    "MathBlock",
    "EmbedBlock",
    "DivFence",
    "Span",
    "SpanMark",
    "SpanAttributes",
    "Shortcode",
  ],
  parseInline: [
    {
      // {{< pagebreak >}}, {{< meta title >}}, {{< include chapter.qmd >}}
      name: "Shortcode",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== CHAR_OPEN_BRACE || cx.char(pos + 1) !== CHAR_OPEN_BRACE) return -1;
        const m = SHORTCODE.exec(cx.slice(pos, cx.end));
        if (!m) return -1;
        // The escaped form must close with as many braces as it opened with.
        const escaped = m[0].startsWith("{{{");
        if (escaped !== m[0].endsWith("}}}")) return -1;
        return cx.addElement(cx.elt("Shortcode", pos, pos + m[0].length));
      },
    },
    {
      // [text]{.smallcaps}: a bracketed span directly followed by attributes.
      name: "Span",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== CHAR_OPEN_BRACKET || cx.char(pos + 1) === CHAR_OPEN_BRACKET || cx.char(pos + 1) === CHAR_CARET) return -1;
        const close = matchingBracket(cx, pos);
        if (close < 0 || cx.char(close + 1) !== CHAR_OPEN_BRACE) return -1;
        const attrs = /^\{[^{}\n]*\}/.exec(cx.slice(close + 1, cx.end));
        if (!attrs) return -1;
        const end = close + 1 + attrs[0].length;
        return cx.addElement(cx.elt("Span", pos, end, [
          cx.elt("SpanMark", pos, pos + 1),
          ...cx.parser.parseInline(cx.slice(pos + 1, close), pos + 1),
          cx.elt("SpanMark", close, close + 1),
          cx.elt("SpanAttributes", close + 1, end),
        ]));
      },
    },
    {
      name: "FootnoteReference",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== CHAR_OPEN_BRACKET || cx.char(pos + 1) !== CHAR_CARET) return -1;
        const m = /^\[\^[^\]\s]+\]/.exec(cx.slice(pos, cx.end));
        return m ? cx.addElement(cx.elt("FootnoteReference", pos, pos + m[0].length)) : -1;
      },
    },
    {
      name: "Wikilink",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== CHAR_OPEN_BRACKET || cx.char(pos + 1) !== CHAR_OPEN_BRACKET) return -1;
        const m = /^\[\[[^\]\n]+\]\]/.exec(cx.slice(pos, cx.end));
        return m ? cx.addElement(cx.elt("Wikilink", pos, pos + m[0].length)) : -1;
      },
    },
    {
      // [see @a, 12; @b]: every ;-separated item contains a key, and a
      // following ( or [ makes it a link instead.
      name: "Citation",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== CHAR_OPEN_BRACKET) return -1;
        const close = matchingBracket(cx, pos);
        if (close < 0) return -1;
        const after = cx.char(close + 1);
        if (after === CHAR_PAREN || after === CHAR_OPEN_BRACKET) return -1;
        const items = cx.slice(pos + 1, close).split(";");
        if (!items.every((item) => ITEM_HAS_KEY.test(item))) return -1;
        return cx.addElement(cx.elt("Citation", pos, close + 1));
      },
    },
    {
      name: "AtReference",
      parse(cx, next, pos) {
        if (next !== CHAR_AT) return -1;
        if (pos > cx.offset && WORD_CHAR.test(String.fromCharCode(cx.char(pos - 1)))) return -1;
        const m = CITEKEY_AT_START.exec(cx.slice(pos + 1, cx.end));
        return m ? cx.addElement(cx.elt("AtReference", pos, pos + 1 + m[0].length)) : -1;
      },
    },
    {
      // Pandoc tex_math_dollars: the opening $ is not followed by space; the
      // closing $ is not preceded by space nor followed by a digit.
      name: "InlineMath",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== CHAR_DOLLAR || cx.char(pos + 1) === CHAR_DOLLAR) return -1;
        const first = cx.char(pos + 1);
        if (first === 32 || first === 10 || first === -1) return -1;
        for (let i = pos + 1; i < cx.end; i++) {
          const ch = cx.char(i);
          if (ch === CHAR_BACKSLASH) {
            i++;
            continue;
          }
          if (ch === CHAR_DOLLAR) {
            const before = cx.char(i - 1);
            const after = cx.char(i + 1);
            if (before === 32 || (after >= 48 && after <= 57)) return -1;
            return cx.addElement(cx.elt("InlineMath", pos, i + 1));
          }
        }
        return -1;
      },
    },
  ],
  parseBlock: [
    {
      // ::: {#thm-x} … ::: — each fence is its own one-line block, so the
      // div's content stays ordinary sibling blocks; the translator pairs
      // the fences. A fence line also ends a paragraph above it.
      name: "DivFence",
      before: "FencedCode",
      parse(cx: BlockContext, line: Line) {
        if (line.next !== CHAR_COLON || line.indent - line.baseIndent >= 4 || !isDivFence(line.text.slice(line.pos))) return false;
        cx.addElement(cx.elt("DivFence", cx.lineStart + line.pos, cx.lineStart + line.text.length));
        cx.nextLine();
        return true;
      },
      endLeaf(_cx: BlockContext, line: Line) {
        return line.next === CHAR_COLON && line.indent - line.baseIndent < 4 && isDivFence(line.text.slice(line.pos));
      },
    },
    {
      // [^id]: text, continued by lines indented four or more spaces.
      name: "FootnoteDefinition",
      before: "LinkReference",
      parse(cx: BlockContext, line: Line) {
        if (line.indent !== 0 || !/^\[\^[^\]\s]+\]:/.test(line.text)) return false;
        const start = cx.lineStart;
        const marker = /^\[\^[^\]\s]+\]:[ \t]*/.exec(line.text)![0];
        const children = cx.parser.parseInline(line.text.slice(marker.length), start + marker.length);
        let end = start + line.text.length;
        while (cx.nextLine()) {
          if (line.text.trim() === "") continue;
          if (line.indent < 4) break;
          children.push(...cx.parser.parseInline(line.text.slice(line.pos), cx.lineStart + line.pos));
          end = cx.lineStart + line.text.length;
        }
        cx.addElement(cx.elt("FootnoteDefinition", start, end, children));
        return true;
      },
    },
    {
      // $$ … $$ {#eq-x}
      name: "MathBlock",
      before: "FencedCode",
      parse(cx: BlockContext, line: Line) {
        if (!line.text.slice(line.pos).startsWith("$$")) return false;
        const start = cx.lineStart + line.pos;
        if (/\$\$\s*(\{[^}]*\})?\s*$/.test(line.text.slice(line.pos + 2))) {
          cx.addElement(cx.elt("MathBlock", start, cx.lineStart + line.text.length));
          cx.nextLine();
          return true;
        }
        while (cx.nextLine()) {
          if (/^\s*\$\$\s*(\{[^}]*\})?\s*$/.test(line.text)) {
            cx.addElement(cx.elt("MathBlock", start, cx.lineStart + line.text.length));
            cx.nextLine();
            return true;
          }
        }
        cx.addElement(cx.elt("MathBlock", start, cx.lineStart));
        return true;
      },
    },
    {
      // A line holding only ![[target]]: a record to include, or an image.
      name: "EmbedBlock",
      parse(cx: BlockContext, line: Line) {
        if (line.next !== CHAR_BANG) return false;
        if (!/^!\[\[[^\]\n]+\]\](\{[^}]*\})?\s*$/.test(line.text.slice(line.pos))) return false;
        cx.addElement(cx.elt("EmbedBlock", cx.lineStart + line.pos, cx.lineStart + line.text.length));
        cx.nextLine();
        return true;
      },
    },
  ],
};

export const markdownParser = baseParser.configure([GFM, writerMarkdown]);
