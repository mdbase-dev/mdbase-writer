// The generated main Typst file: the layout's Quarto partials evaluated as
// Quarto's Typst template does (template, page settings, then the `#show`
// that calls the layout), Writer's document rules, the body and the
// bibliography.
import type { Bibliography } from "./citeproc.js";
import { escapeMarkup, typstLabel, typstString } from "./escape.js";
import { BUNDLED_LAYOUTS, QUARTO_PARTIALS } from "./bundled-layouts.js";
import { LAYOUT_PARTIALS, parseExtension } from "./layouts.js";
import type { ManuscriptMeta, MetaField } from "./meta.js";
import { typstLanguage } from "./meta.js";
import { renderTemplate, TemplateError, type TemplateValue } from "./pandoc-template.js";
import { QUARTO_LANGUAGES, type QuartoLanguageKey } from "./quarto-language.js";
import { REF_KINDS, kindTitle, quartoTerm, type RefKind } from "./quarto.js";
import { joinPath } from "./records.js";
import { HEADER, translateInline } from "./translate.js";

/** Typst path of a record's generated file. */
const typstPathFor = (recordPath: string) => `/${recordPath.replace(/\.md$/i, "")}.typ`;

/**
 * Source markers, for finding what a click in the preview landed on: one
 * opens a bibliography entry (its key); END_MARKER closes it.
 */
export const entryMarker = (key: string) => `#metadata(("entry", ${typstString(key)}))<md-ref>`;
export const END_MARKER = `#metadata(("end",))<md-ref>`;

export interface MainOptions {
  /** Collection text files (a collection extension's partials). */
  readonly texts?: ReadonlyMap<string, string>;
  /** A record places the bibliography itself (`::: {#refs}`). */
  readonly refs: boolean;
}

export interface MainSource {
  readonly text: string;
  /** Line (0-based) → the setting written on it. */
  readonly fields: Map<number, MetaField>;
  /** Set when a layout partial could not be evaluated. */
  readonly problem?: string;
}

/** Settings whose values Pandoc would pass through as text, not as Markdown. */
const PLAIN = new Set([
  "lang", "region", "section-numbering", "papersize", "fontsize", "mainfont", "mathfont", "codefont", "columns", "linestretch",
  "toc-depth", "toc-indent", "page-numbering", "linkcolor", "citecolor", "filecolor", "margin", "number-depth", "date-format", "keywords",
]);

function templateValue(value: unknown, plain: boolean): TemplateValue {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string") return plain ? value : translateInline(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((v) => templateValue(v, plain));
  if (typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, templateValue(v, plain)]));
  return undefined;
}

/** The variables Quarto gives a Typst template: the metadata, normalized and rendered as Typst markup. */
export function templateVariables(meta: ManuscriptMeta): Record<string, TemplateValue> {
  const v: Record<string, TemplateValue> = {};
  for (const [key, value] of Object.entries(meta.options)) v[key] = templateValue(value, PLAIN.has(key));
  const language = typstLanguage(meta.lang);
  const term = (key: QuartoLanguageKey) => quartoTerm(key, meta.lang);
  // As Quarto normalizes them: each distinct affiliation numbered once, in
  // the order the authors list them, so a layout can mark authors "¹ ²".
  const affiliations: { [key: string]: TemplateValue }[] = [];
  const affiliationKeys: string[] = [];
  const affiliationOf = (x: ManuscriptMeta["authors"][number]["affiliations"][number]) => {
    const key = JSON.stringify(x);
    let index = affiliationKeys.indexOf(key);
    if (index === -1) {
      index = affiliationKeys.push(key) - 1;
      affiliations.push({
        id: `aff-${index + 1}`,
        number: index + 1,
        name: translateInline(x.name),
        ...(x.department ? { department: translateInline(x.department) } : {}),
        ...(x.city ? { city: translateInline(x.city) } : {}),
        ...(x.region ? { region: translateInline(x.region) } : {}),
        ...(x.country ? { country: translateInline(x.country) } : {}),
      });
    }
    return affiliations[index]!;
  };
  const authors = meta.authors.map((a, i) => ({
    name: { literal: translateInline(a.name) },
    number: i + 1,
    affiliations: a.affiliations.map(affiliationOf),
    ...(a.email ? { email: escapeMarkup(a.email) } : {}),
    ...(a.orcid ? { orcid: a.orcid } : {}),
    ...(a.url ? { url: escapeMarkup(a.url) } : {}),
    attributes: { corresponding: a.corresponding, "equal-contributor": a.equalContributor },
  }));
  const crossref = meta.options["crossref"] && typeof meta.options["crossref"] === "object" ? (meta.options["crossref"] as Record<string, unknown>) : {};
  Object.assign(v, {
    title: meta.title ? translateInline(meta.title) : undefined,
    subtitle: meta.subtitle ? translateInline(meta.subtitle) : undefined,
    abstract: meta.abstract ? translateInline(meta.abstract) : undefined,
    thanks: meta.thanks ? translateInline(meta.thanks) : undefined,
    date: meta.date ? escapeMarkup(meta.date) : undefined,
    author: authors,
    authors,
    "by-author": authors,
    affiliations,
    "by-affiliation": affiliations,
    lang: language.lang,
    region: language.region?.toUpperCase(),
    keywords: meta.keywords.map((k) => typstString(k).slice(1, -1)),
    labels: { abstract: meta.abstractTitle ? translateInline(meta.abstractTitle) : term("section-title-abstract") },
    quarto: { language: Object.fromEntries(Object.keys(QUARTO_LANGUAGES["en"] ?? {}).map((k) => [k, term(k as QuartoLanguageKey)])) },
    toc: meta.toc || undefined,
    "toc-title": meta.tocTitle ? translateInline(meta.tocTitle) : term("toc-title-document"),
    "toc-depth": meta.tocDepth,
    lof: meta.lof || undefined,
    lot: meta.lot || undefined,
    "section-numbering": meta.sectionNumbering,
    crossref: templateValue({ ...crossref }, false),
  });
  return v;
}

/** The text of one of the layout's partials, or Quarto's default for a partial an extension leaves out. */
function partialText(meta: ManuscriptMeta, name: string, texts: ReadonlyMap<string, string> | undefined): string | undefined {
  const layout = meta.layout;
  if (layout.kind === "bundled") return BUNDLED_LAYOUTS[layout.name]?.[name] ?? QUARTO_PARTIALS[name];
  if (layout.kind === "extension") {
    const manifest = texts?.get(joinPath(layout.dir, "_extension.yml")) ?? texts?.get(joinPath(layout.dir, "_extension.yaml")) ?? "";
    const listed = parseExtension(manifest)?.partials ?? [];
    const own = listed.find((p) => p === name || p.endsWith(`/${name}`));
    if (own) return texts?.get(joinPath(layout.dir, own));
    return QUARTO_PARTIALS[name];
  }
  return undefined;
}

/** Evaluates the layout's partials: [text, field] lines for the main file. */
export function renderLayout(meta: ManuscriptMeta, texts?: ReadonlyMap<string, string>): { lines: [string, MetaField?][]; problem?: string } {
  const variables = templateVariables(meta);
  const partial = (name: string) => partialText(meta, name, texts);
  const lines: [string, MetaField?][] = [];
  try {
    for (const name of LAYOUT_PARTIALS) {
      const source = partial(name);
      if (source === undefined) continue;
      const rendered = renderTemplate(source, { variables, partial }).replace(/\n+$/, "");
      if (name === "typst-show.typ") lines.push(...showLines(rendered));
      else lines.push([rendered, "template"]);
    }
    return { lines };
  } catch (e) {
    const problem = e instanceof TemplateError ? e.message : String(e);
    return { lines: [], problem };
  }
}

/** The `#show` call's argument lines, each attributed to the setting it passes. */
function showLines(rendered: string): [string, MetaField?][] {
  const fields: Readonly<Record<string, MetaField>> = {
    title: "title", subtitle: "subtitle", authors: "authors", author: "authors", abstract: "abstract", "abstract-title": "abstract", date: "date", lang: "lang", region: "lang",
  };
  let current: MetaField = "template";
  return rendered.split("\n").map((line): [string, MetaField?] => {
    const key = /^\s{1,4}([\w-]+):/.exec(line)?.[1];
    if (key) current = fields[key] ?? "template";
    else if (!/^\s/.test(line)) current = "template";
    return [line, current];
  });
}

const SUPPLEMENT_KINDS = (Object.keys(REF_KINDS) as RefKind[]).filter((k) => REF_KINDS[k].typst);

export function mainSource(mainPath: string, meta: ManuscriptMeta, bib: Bibliography, options: MainOptions): MainSource {
  const language = typstLanguage(meta.lang);
  const lines: [string, MetaField?][] = [[HEADER.trimEnd()]];
  let problem: string | undefined;
  if (meta.layout.kind === "legacy") {
    // A collection .typ file defining `template(title:, subtitle:, authors:, abstract:, date:, body)`.
    const authors = meta.authors
      .map((a) => `(name: [${translateInline(a.name)}]${a.affiliation ? `, affiliation: [${translateInline(a.affiliation)}]` : ""})`)
      .join(", ");
    lines.push(
      [`#import ${typstString(`/${meta.layout.path}`)}: template as writer-template`, "template"],
      [`#set text(lang: ${typstString(language.lang)}${language.region ? `, region: ${typstString(language.region)}` : ""})`, "lang"],
      [`#show: writer-template.with(`, "template"],
      meta.title ? [`  title: [${translateInline(meta.title)}],`, "title"] : [""],
      meta.subtitle ? [`  subtitle: [${translateInline(meta.subtitle)}],`, "subtitle"] : [""],
      [`  authors: (${authors}${meta.authors.length === 1 ? "," : ""}),`, "authors"],
      meta.abstract ? [`  abstract: [${translateInline(meta.abstract)}],`, "abstract"] : [""],
      meta.date ? [`  date: ${typstString(meta.date)},`, "date"] : [""],
      [`)`, "template"],
    );
  } else {
    lines.push([`#set text(lang: ${typstString(language.lang)}${language.region ? `, region: ${typstString(language.region)}` : ""})`, "lang"]);
    const layout = renderLayout(meta, options.texts);
    if (layout.problem) problem = layout.problem;
    lines.push(...layout.lines);
  }
  lines.push([writerDocument(meta, options)]);
  if (options.refs && bib.entries.length) lines.push([`#writer-bibliography.update(${bibliographyList(meta, bib)})`, "csl"]);
  lines.push([`#include ${typstString(typstPathFor(mainPath))}`]);
  if (!options.refs && bib.entries.length) lines.push([`#${bibliographyList(meta, bib)}`, "csl"]);
  // Keep preview click targets in one query and omit the horizontal position.
  lines.push([`#context {
  let positions(label) = query(label).map(m => {
    let pos = m.location().position()
    (m.value, (page: pos.page, y: pos.y))
  })
  [#metadata((positions(<md-src>), positions(<md-ref>))) <md-locations>]
}`]);
  const fields = new Map<number, MetaField>();
  const out: string[] = [];
  let line = 0;
  for (const [text, field] of lines) {
    if (!text) continue;
    // Each block contributes its first line plus one per embedded newline.
    let newline = -1;
    do {
      if (field) fields.set(line, field);
      line++;
      newline = text.indexOf("\n", newline + 1);
    } while (newline !== -1);
    out.push(text);
  }
  return { text: `${out.join("\n")}\n`, fields, ...(problem ? { problem } : {}) };
}

function bibliographyList(meta: ManuscriptMeta, bib: Bibliography): string {
  const entries = bib.entries.map((e) => {
    const anchor = `#metadata(none)<ref-${typstLabel(e.key)}>${entryMarker(e.key)}`;
    return bib.secondFieldAlign && e.label !== undefined ? `([${anchor}${e.label}], [${e.body}${END_MARKER}])` : `[${anchor}${e.body}${END_MARKER}]`;
  });
  const title = meta.options["reference-section-title"];
  return `bibliography-list(${typeof title === "string" && title.trim() ? `title: [${translateInline(title)}], ` : ""}hanging: ${bib.hangingIndent}, (\n${entries.join(",\n")},\n))`;
}

/** Writer's document rules: caption names, numbering, environment names. */
function writerDocument(meta: ManuscriptMeta, options: MainOptions): string {
  const lang = meta.lang;
  const content = (s: string) => `[${escapeMarkup(s)}]`;
  const supplements = SUPPLEMENT_KINDS.map((k) => `${typstString(REF_KINDS[k].typst as string)}: ${content(kindTitle(k, lang, meta.crossref))}`);
  const patterns = Object.entries(meta.crossref.labels).map(([k, p]) => `${k}: ${typstString(p)}`);
  const terms = [
    `proof: ${content(quartoTerm("environment-proof-title", lang))}`,
    `remark: ${content(quartoTerm("environment-remark-title", lang))}`,
    `solution: ${content(quartoTerm("environment-solution-title", lang))}`,
  ];
  // Headings: a layout numbers them itself (from `section-numbering`);
  // Writer turns numbering off only for a .typ layout, which has no such setting.
  const numbering = !meta.numberSections && meta.layout.kind === "legacy" ? "none" : "auto";
  return [
    "#show: writer-document.with(",
    `  supplements: (${supplements.join(", ")}),`,
    `  patterns: (${patterns.length ? patterns.join(", ") : ":"}),`,
    `  chapters: ${meta.crossref.chapters},`,
    `  subref: ${typstString(meta.crossref.subrefLabels)},`,
    `  title-delim: [${escapeMarkup(meta.crossref.titleDelim)} ],`,
    `  number-depth: ${meta.numberDepth ?? "none"},`,
    `  terms: (${terms.join(", ")}),`,
    `  section-numbering: ${numbering},`,
    ")",
  ].join("\n");
}
