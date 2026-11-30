// Quarto's Markdown conventions, shared by the Typst translator, the
// assembler and the Word export: cross-reference kinds and their names,
// `crossref:` options, conditional content, code cell options and
// shortcode arguments. See docs/quarto-compatibility.md.
import { QUARTO_LANGUAGES, type QuartoLanguageKey } from "./quarto-language.js";

export type FloatKind = "fig" | "tbl" | "lst";
export type TheoremKind = "thm" | "lem" | "cor" | "prp" | "cnj" | "def" | "exm" | "exr" | "sol" | "rem";
export type CalloutKind = "nte" | "tip" | "wrn" | "imp" | "cau";
/** The kind of a cross-reference target, named by its label prefix as in Quarto. */
export type RefKind = "sec" | "eq" | FloatKind | TheoremKind | CalloutKind;

interface KindInfo {
  /** The Typst figure kind it is typeset as (sections and equations have none). */
  readonly typst?: string;
  /** Quarto's language key for its name. */
  readonly term: QuartoLanguageKey;
}

export const REF_KINDS: Readonly<Record<RefKind, KindInfo>> = {
  sec: { term: "crossref-sec-prefix" },
  eq: { term: "crossref-eq-prefix" },
  fig: { typst: "quarto-float-fig", term: "crossref-fig-title" },
  tbl: { typst: "quarto-float-tbl", term: "crossref-tbl-title" },
  lst: { typst: "quarto-float-lst", term: "crossref-lst-title" },
  thm: { typst: "writer-thm", term: "crossref-thm-title" },
  lem: { typst: "writer-lem", term: "crossref-lem-title" },
  cor: { typst: "writer-cor", term: "crossref-cor-title" },
  prp: { typst: "writer-prp", term: "crossref-prp-title" },
  cnj: { typst: "writer-cnj", term: "crossref-cnj-title" },
  def: { typst: "writer-def", term: "crossref-def-title" },
  exm: { typst: "writer-exm", term: "crossref-exm-title" },
  exr: { typst: "writer-exr", term: "crossref-exr-title" },
  sol: { typst: "writer-sol", term: "environment-solution-title" },
  rem: { typst: "writer-rem", term: "environment-remark-title" },
  nte: { typst: "quarto-callout-Note", term: "callout-note-title" },
  tip: { typst: "quarto-callout-Tip", term: "callout-tip-title" },
  wrn: { typst: "quarto-callout-Warning", term: "callout-warning-title" },
  imp: { typst: "quarto-callout-Important", term: "callout-important-title" },
  cau: { typst: "quarto-callout-Caution", term: "callout-caution-title" },
};

export const THEOREM_KINDS: readonly TheoremKind[] = ["thm", "lem", "cor", "prp", "cnj", "def", "exm", "exr", "sol", "rem"];
export const FLOAT_KINDS: readonly FloatKind[] = ["fig", "tbl", "lst"];
export const CALLOUT_TYPES = ["note", "tip", "warning", "important", "caution"] as const;
export type CalloutType = (typeof CALLOUT_TYPES)[number];
export const CALLOUT_KIND: Readonly<Record<CalloutType, CalloutKind>> = { note: "nte", tip: "tip", warning: "wrn", important: "imp", caution: "cau" };
/** Unnumbered environments (`::: {.proof}`) and the language key of their name. */
export const ENVIRONMENTS = { proof: "environment-proof-title", remark: "environment-remark-title", solution: "environment-solution-title" } as const;
export type EnvironmentClass = keyof typeof ENVIRONMENTS;

/** The kind a label names, from its prefix (`fig-x` → fig), or undefined for any other label. */
export function refKindOf(label: string): RefKind | undefined {
  const prefix = /^([a-z]+)-/.exec(label)?.[1];
  return prefix && prefix in REF_KINDS ? (prefix as RefKind) : undefined;
}

/** A term in the document's language, falling back to the language without its region, then English. */
export function quartoTerm(key: QuartoLanguageKey, lang: string): string {
  const tag = lang.replace(/_/g, "-");
  const lower = tag.toLowerCase();
  const exact = Object.keys(QUARTO_LANGUAGES).find((l) => l.toLowerCase() === lower);
  const base = Object.keys(QUARTO_LANGUAGES).find((l) => l.toLowerCase() === lower.split("-")[0]);
  return (exact && QUARTO_LANGUAGES[exact]?.[key]) ?? (base && QUARTO_LANGUAGES[base]?.[key]) ?? QUARTO_LANGUAGES["en"]?.[key] ?? key;
}

/** Quarto's `crossref:` options, as far as Writer applies them. */
export interface CrossrefOptions {
  /** Number floats, theorems and equations within chapters (level-1 headings): "Figure 2.1". */
  readonly chapters: boolean;
  /** Between a caption's label and its text. */
  readonly titleDelim: string;
  /** Caption names (`fig-title`), by kind. */
  readonly titles: Readonly<Partial<Record<RefKind, string>>>;
  /** Reference names (`fig-prefix`), by kind. */
  readonly prefixes: Readonly<Partial<Record<RefKind, string>>>;
  /** Typst numbering patterns (`fig-labels: roman` → "i"), by kind. */
  readonly labels: Readonly<Partial<Record<RefKind, string>>>;
  /** Subfigure labels: "a" unless `subref-labels` says otherwise. */
  readonly subrefLabels: string;
}

/** Quarto's label styles (`arabic`, `roman`, `Roman`, `alpha x`, `ALPHA X`) as a Typst numbering character. */
export function labelPattern(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  if (v === "arabic") return "1";
  if (v === "roman") return "i";
  if (v === "Roman") return "I";
  if (/^alpha\b/.test(v)) return "a";
  if (/^ALPHA\b/.test(v)) return "A";
  return undefined;
}

export function crossrefOptions(value: unknown, defaults: { chapters: boolean }): CrossrefOptions {
  const o = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const titles: Partial<Record<RefKind, string>> = {};
  const prefixes: Partial<Record<RefKind, string>> = {};
  const labels: Partial<Record<RefKind, string>> = {};
  for (const kind of Object.keys(REF_KINDS) as RefKind[]) {
    const title = o[`${kind}-title`];
    const prefix = o[`${kind}-prefix`];
    if (typeof title === "string") titles[kind] = title;
    if (typeof prefix === "string") prefixes[kind] = prefix;
    const pattern = labelPattern(o[`${kind}-labels`]);
    if (pattern) labels[kind] = pattern;
  }
  return {
    chapters: typeof o["chapters"] === "boolean" ? o["chapters"] : defaults.chapters,
    titleDelim: typeof o["title-delim"] === "string" ? o["title-delim"] : ":",
    titles,
    prefixes,
    labels,
    subrefLabels: labelPattern(o["subref-labels"]) ?? "a",
  };
}

/** A kind's caption name (`Figure`), honouring `crossref: fig-title`. */
export function kindTitle(kind: RefKind, lang: string, options?: CrossrefOptions): string {
  return options?.titles[kind] ?? quartoTerm(REF_KINDS[kind].term, lang);
}

/** A kind's reference name (`Figure` in "Figure 2"), honouring `crossref: fig-prefix` (or the title). */
export function kindPrefix(kind: RefKind, lang: string, options?: CrossrefOptions): string {
  return options?.prefixes[kind] ?? options?.titles[kind] ?? quartoTerm(REF_KINDS[kind].term, lang);
}

/** Capitalises a reference name for `@Fig-x`. */
export const capitalize = (s: string) => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase());

/** Pandoc attributes `{#id .class key=value key="quoted value"}`, plus `-` for `.unnumbered`. */
export interface Attributes {
  id?: string;
  classes: string[];
  kv: Record<string, string>;
}

export function parseAttributes(body: string): Attributes {
  const attrs: Attributes = { classes: [], kv: {} };
  for (const m of body.matchAll(/#([^\s}]+)|\.([^\s}]+)|([\w:-]+)=("(?:[^"\\]|\\.)*"|'[^']*'|\S+)|(?:^|\s)-(?=\s|$)/g)) {
    if (m[1]) attrs.id = m[1];
    else if (m[2]) attrs.classes.push(m[2]);
    else if (m[3]) attrs.kv[m[3]] = unquote(m[4] ?? "");
    else attrs.classes.push("unnumbered");
  }
  return attrs;
}

const unquote = (v: string) => (/^"[\s\S]*"$/.test(v) ? v.slice(1, -1).replace(/\\(.)/g, "$1") : /^'[\s\S]*'$/.test(v) ? v.slice(1, -1) : v);

/** The output formats Writer produces, as Quarto names them for `when-format`. */
export type OutputFormat = "typst" | "docx";

/**
 * Whether Quarto's `.content-visible` / `.content-hidden` keeps an element
 * for this format. `metaTruthy` answers `when-meta`/`unless-meta`; when it is
 * absent the condition depends on metadata and `undefined` is returned.
 */
export function conditionalVisibility(attrs: Attributes, format: OutputFormat, metaTruthy?: (key: string) => boolean): boolean | "meta" | undefined {
  const visible = attrs.classes.includes("content-visible");
  const hidden = attrs.classes.includes("content-hidden");
  if (!visible && !hidden) return undefined;
  const formats = (v: string | undefined) => (v ?? "").split(/[\s,]+/).filter(Boolean);
  const matches = (v: string | undefined) => formats(v).some((f) => formatMatches(f, format));
  let condition = true;
  const when = attrs.kv["when-format"];
  const unless = attrs.kv["unless-format"];
  if (when !== undefined) condition &&= matches(when);
  if (unless !== undefined) condition &&= !matches(unless);
  const whenMeta = attrs.kv["when-meta"];
  const unlessMeta = attrs.kv["unless-meta"];
  if (whenMeta !== undefined || unlessMeta !== undefined) {
    if (!metaTruthy) return condition ? "meta" : hidden;
    if (whenMeta !== undefined) condition &&= metaTruthy(whenMeta);
    if (unlessMeta !== undefined) condition &&= !metaTruthy(unlessMeta);
  }
  return visible ? condition : !condition;
}

/** Quarto's `isFormat`: the format's own name; `pdf`/`latex` only match LaTeX output, so not Typst. */
function formatMatches(name: string, format: OutputFormat): boolean {
  const n = name.toLowerCase();
  if (n === format) return true;
  if (format === "docx") return n === "docx";
  return false;
}

/** Whether a frontmatter value at a dotted path is truthy, as Quarto reads `when-meta`. */
export function metaTruthy(frontmatter: Readonly<Record<string, unknown>>, key: string): boolean {
  const value = metaValue(frontmatter, key);
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value !== "" && value !== "false";
  return Boolean(value);
}

/** A frontmatter value at a dotted path (`author.name`). */
export function metaValue(frontmatter: Readonly<Record<string, unknown>>, key: string): unknown {
  let value: unknown = frontmatter;
  for (const part of key.split(".")) {
    if (!value || typeof value !== "object") return undefined;
    value = Array.isArray(value) ? value[Number(part)] : (value as Record<string, unknown>)[part];
  }
  return value;
}

/** The plain text of a metadata value, for `{{< meta key >}}`. */
export function metaText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (Array.isArray(value)) return value.map(metaText).join(", ");
  if (typeof value === "object") {
    const name = (value as Record<string, unknown>)["name"];
    return name !== undefined ? metaText(name) : "";
  }
  return String(value);
}

/** Languages whose fenced code Quarto executes: `{python}`, `{r}`, … and diagrams it renders. */
export const EXECUTABLE = /^\{([A-Za-z][\w-]*)(?:[\s,}]|$)/;
const ENGINE_LANGUAGES = new Set(["python", "r", "julia", "ojs", "bash", "sql", "mermaid", "dot", "observable", "javascript", "sh"]);

export interface CodeCell {
  /** The cell's language (`python`), from `{python}`. */
  readonly language: string;
  /** `#|` options, YAML values kept as text. */
  readonly options: Readonly<Record<string, string>>;
  /** The code without its option lines. */
  readonly code: string;
}

/** A Quarto executable cell, or undefined for ordinary fenced code. */
export function codeCell(info: string, body: string): CodeCell | undefined {
  const m = EXECUTABLE.exec(info.trim());
  const language = m?.[1]?.toLowerCase();
  if (!language || !ENGINE_LANGUAGES.has(language)) return undefined;
  const options: Record<string, string> = {};
  const lines = body.split("\n");
  let i = 0;
  for (; i < lines.length; i++) {
    const option = /^\s*(?:#\||\/\/\||--\|)\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(lines[i] ?? "");
    if (!option) break;
    options[option[1] ?? ""] = yamlScalar(option[2] ?? "");
  }
  return { language, options, code: lines.slice(i).join("\n") };
}

/** A YAML scalar as text: quotes removed. */
function yamlScalar(v: string): string {
  return /^"[\s\S]*"$/.test(v) ? v.slice(1, -1).replace(/\\(.)/g, "$1") : /^'[\s\S]*'$/.test(v) ? v.slice(1, -1).replace(/''/g, "'") : v;
}

export const optionFalse = (v: string | undefined) => v !== undefined && /^(false|no)$/i.test(v.trim());

/** A shortcode's name and arguments: `{{< include "a b.qmd" >}}` → include, ["a b.qmd"]. */
export function shortcode(raw: string): { name: string; args: string[]; escaped: boolean } | undefined {
  const escaped = raw.startsWith("{{{<");
  const inner = /^\{\{\{?<\s*([\s\S]*?)\s*>\}\}\}?$/.exec(raw)?.[1];
  if (inner === undefined) return undefined;
  const parts = [...inner.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  const [name = "", ...args] = parts;
  return { name, args, escaped };
}

/** Quarto's Typst `section-numbering` when `number-sections` is on and none is given: 1, 1.1, 1.1.a. */
export const DEFAULT_SECTION_NUMBERING = "1.1.a";
