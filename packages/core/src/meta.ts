// Manuscript settings from the main record's frontmatter. Names and shapes
// follow Quarto (see docs/quarto-compatibility.md); a layout's own defaults
// (from its `_extension.yml`) sit under the manuscript's settings, and
// `format: typst: …` options over them.
import { formatDate } from "./dates.js";
import type { DiagnosticCopy } from "./diagnostics.js";
import {
  BUNDLED_LAYOUTS,
} from "./bundled-layouts.js";
import {
  extensionCandidates,
  formatLayoutName,
  LAYOUT_ORDER,
  type BundledLayoutName,
  formatOptions,
  parseExtension,
  type LayoutExtension,
  type LayoutSource,
} from "./layouts.js";
import { crossrefOptions, DEFAULT_SECTION_NUMBERING, type CrossrefOptions } from "./quarto.js";
import { dirname, joinPath, type Frontmatter } from "./records.js";

export const TEMPLATES = LAYOUT_ORDER;
export type TemplateName = BundledLayoutName;
export const DEFAULT_STYLE = "chicago-notes-bibliography";
export const DEFAULT_LOCALE = "en-US";
/** Writer's numbering for manuscripts that predate `number-sections`: numbered, "1.1". */
export const LEGACY_SECTION_NUMBERING = "1.1";

/** Frontmatter fields the settings panel edits; problems point at one of them. */
export type MetaField = "title" | "subtitle" | "authors" | "abstract" | "date" | "csl" | "template" | "lang" | "bibliography";

export interface Affiliation {
  readonly name: string;
  readonly department?: string;
  readonly city?: string;
  readonly region?: string;
  readonly country?: string;
}

export interface Author {
  readonly name: string;
  /** The affiliations' names, joined: what layouts print under the name. */
  readonly affiliation?: string;
  readonly affiliations: readonly Affiliation[];
  readonly email?: string;
  readonly orcid?: string;
  readonly url?: string;
  readonly corresponding: boolean;
  readonly equalContributor: boolean;
}

export interface ManuscriptMeta {
  readonly title?: string;
  readonly subtitle?: string;
  readonly authors: readonly Author[];
  readonly abstract?: string;
  /** Quarto's `abstract-title`; layouts use the language's word when unset. */
  readonly abstractTitle?: string;
  readonly keywords: readonly string[];
  readonly thanks?: string;
  /** The date for display, formatted by `date-format`. */
  readonly date?: string;
  /** A bundled style id, or the collection path of a .csl file. */
  readonly style: string;
  /** A bundled layout name, a collection extension's directory, or the collection path of a .typ file. */
  readonly template: string;
  readonly customTemplate: boolean;
  readonly layout: LayoutSource;
  /** The document language (BCP 47, as written), for hyphenation and Pandoc. */
  readonly lang: string;
  /** The CSL locale citations are formatted with (a key of `locales`). */
  readonly locale: string;
  /** True when the language was set explicitly (it then overrides the style's default-locale). */
  readonly forceLocale: boolean;
  readonly numberSections: boolean;
  /** Typst numbering for headings when they are numbered (`section-numbering`). */
  readonly sectionNumbering?: string;
  readonly numberDepth?: number;
  readonly toc: boolean;
  readonly tocTitle?: string;
  readonly tocDepth: number;
  readonly lof: boolean;
  readonly lot: boolean;
  readonly crossref: CrossrefOptions;
  /** Bibliography files (collection paths): .bib, CSL-JSON or CSL-YAML. */
  readonly bibliography: readonly string[];
  /** Citekeys listed in the bibliography without being cited; "*" for every source. */
  readonly nocite: readonly string[];
  /** Every setting in effect: the layout's defaults, the frontmatter, then its typst format options. */
  readonly options: Readonly<Record<string, unknown>>;
}

export interface MetaProblem {
  readonly field: MetaField;
  readonly message: string;
  readonly copy?: DiagnosticCopy;
}

export interface MetaContext {
  /** Bundled styles by id. */
  readonly styles: ReadonlyMap<string, string>;
  /** CSL locales by tag (en-US, en-GB, …). */
  readonly locales?: ReadonlySet<string>;
  /** The main record's path (collection files resolve relative to it). */
  readonly main?: string;
  /** Every non-record file in the collection. */
  readonly filePaths?: ReadonlySet<string>;
  /** Collection text files loaded so far (styles, layouts, bibliographies), by path. */
  readonly texts?: ReadonlyMap<string, string>;
  /** For `date: today` (tests). */
  readonly now?: Date;
}

export interface MetaResult {
  readonly meta: ManuscriptMeta;
  readonly problems: MetaProblem[];
  /** Collection files the settings name that are not loaded yet. */
  readonly needs: string[];
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined);
const bool = (v: unknown) => v === true || v === "true" || v === "yes";
const int = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number.parseInt(v, 10) : Number.NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
};
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/** Settings layered as Quarto layers them: maps merge key by key, anything else is replaced. */
export function mergeOptions(...layers: readonly Readonly<Record<string, unknown>>[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined) continue;
      const before = merged[key];
      merged[key] = isMap(before) && isMap(value) ? mergeOptions(before, value) : value;
    }
  }
  return merged;
}
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]);

/**
 * The collection file a setting names (`csl`, `bibliography`, a `.typ`
 * template). Settings are Quarto options, not mdbase links: Writer's settings
 * write a collection path, and Quarto reads one from the manuscript's folder.
 * Either is found, and a file name that is unique in the collection.
 */
export function settingFile(value: string, main: string, files: ReadonlySet<string>): string | null {
  const clean = decodeURI(value.trim()).replace(/^\.\//, "");
  const exact = joinPath("", clean);
  if (files.has(exact)) return exact;
  const relative = joinPath(dirname(main), clean);
  if (files.has(relative)) return relative;
  if (clean.includes("/")) return null;
  const name = clean.toLowerCase();
  const matches = [...files].filter((file) => file.toLowerCase() === name || file.toLowerCase().endsWith(`/${name}`));
  return matches.length === 1 ? matches[0]! : null;
}

export function manuscriptMeta(frontmatter: Frontmatter, context: MetaContext): MetaResult {
  const problems: MetaProblem[] = [];
  const needs: string[] = [];
  const main = context.main ?? "";

  /** A collection text file: its path once loaded, or null (with a need or a problem recorded). */
  const textFile = (resolved: string): string | null => {
    if (context.texts?.has(resolved)) return resolved;
    if (!needs.includes(resolved)) needs.push(resolved);
    return null;
  };
  /** A collection file named by a setting, resolved like a link. */
  const collectionFile = (field: MetaField, value: string, kind: string): string | null => {
    let resolved: string | null = null;
    try {
      resolved = context.filePaths ? settingFile(value, main, context.filePaths) : null;
    } catch {
      // A malformed percent escape names no file.
    }
    if (!resolved) {
      problems.push({ field, message: `No file in the collection matches the ${kind} ${value}.`, copy: { code: field === "csl" ? "style-file-missing" : field === "bibliography" ? "bibliography-file-missing" : "template-file-missing", values: [value] } });
      return null;
    }
    return textFile(resolved);
  };

  // The layout: a bundled one, a Quarto extension in the collection, or a .typ file.
  const requestedTemplate = str(frontmatter["template"]) ?? formatLayoutName(frontmatter["format"]) ?? "article";
  let layout: LayoutSource = { kind: "bundled", name: "article" };
  let extension: LayoutExtension | undefined = parseExtension(BUNDLED_LAYOUTS["article"]?.["_extension.yml"] ?? "");
  if (requestedTemplate in BUNDLED_LAYOUTS) {
    layout = { kind: "bundled", name: requestedTemplate };
    extension = parseExtension(BUNDLED_LAYOUTS[requestedTemplate]?.["_extension.yml"] ?? "");
  } else if (/\.typ$/i.test(requestedTemplate)) {
    const file = collectionFile("template", requestedTemplate, "template");
    if (file) layout = { kind: "legacy", name: requestedTemplate, path: file };
  } else {
    const manifest = extensionCandidates(requestedTemplate, main, context.filePaths ?? [])[0];
    if (!manifest) {
      problems.push({ field: "template", message: `Unknown template "${requestedTemplate}"; using article.`, copy: { code: "template-unknown", values: [requestedTemplate] } });
    } else {
      const loaded = textFile(manifest);
      const parsed = loaded ? parseExtension(context.texts?.get(loaded) ?? "") : undefined;
      if (loaded && (!parsed || parsed.fullTemplate)) {
        problems.push({ field: "template", message: `The extension ${requestedTemplate} has no Typst format Writer can use; using article.`, copy: { code: "layout-unusable", values: [requestedTemplate] } });
      } else if (parsed) {
        const dir = dirname(manifest);
        const partials = parsed.partials.map((p) => joinPath(dir, p));
        const missing = partials.filter((p) => !context.filePaths?.has(p));
        if (missing.length) {
          problems.push({ field: "template", message: `The extension ${requestedTemplate} lists ${missing[0]}, which is not in the collection; using article.`, copy: { code: "layout-partial-missing", values: [requestedTemplate, missing[0] ?? ""] } });
        } else if (partials.map(textFile).every((p) => p !== null)) {
          layout = { kind: "extension", name: requestedTemplate, dir };
          extension = parsed;
        }
      }
    }
  }

  // Settings in effect: the layout's defaults, the frontmatter, the typst format options.
  const { format: _format, ...own } = frontmatter;
  const options = mergeOptions(layout.kind === "legacy" ? {} : (extension?.defaults ?? {}), own, formatOptions(frontmatter["format"]));

  const requestedStyle = str(options["csl"]) ?? str(options["citation_style"]) ?? DEFAULT_STYLE;
  let style: string = DEFAULT_STYLE;
  if (context.styles.has(requestedStyle)) style = requestedStyle;
  else if (/\.csl$/i.test(requestedStyle)) style = collectionFile("csl", requestedStyle, "citation style") ?? DEFAULT_STYLE;
  else problems.push({ field: "csl", message: `Unknown citation style "${requestedStyle}"; using ${DEFAULT_STYLE}.`, copy: { code: "style-unknown", values: [requestedStyle, DEFAULT_STYLE] } });

  // Pandoc's order: the lang field, then the style's default-locale, then en-US.
  const explicitLang = str(options["lang"]);
  const styleXml = context.styles.get(style) ?? context.texts?.get(style) ?? "";
  const lang = explicitLang ?? /<style\b[^>]*\bdefault-locale="([^"]+)"/.exec(styleXml)?.[1] ?? DEFAULT_LOCALE;
  const locale = matchLocale(lang, context.locales);
  if (explicitLang && !locale) problems.push({ field: "lang", message: `Citations have no terms for "${explicitLang}"; they use ${DEFAULT_LOCALE}.`, copy: { code: "citation-locale-missing", values: [explicitLang, DEFAULT_LOCALE] } });

  const bibliography = list(options["bibliography"])
    .map(str)
    .filter((b): b is string => b !== undefined)
    .map((b) => collectionFile("bibliography", b, "bibliography"))
    .filter((b): b is string => b !== null);

  // `number-sections` absent: Writer's numbering before it followed Quarto.
  const numberSectionsValue = options["number-sections"];
  const numberSections = numberSectionsValue === undefined ? true : bool(numberSectionsValue);
  const sectionNumbering = numberSections
    ? (str(options["section-numbering"]) ?? (numberSectionsValue === undefined ? LEGACY_SECTION_NUMBERING : DEFAULT_SECTION_NUMBERING))
    : undefined;
  const numberDepth = int(options["number-depth"]);

  const title = str(options["title"]);
  const subtitle = str(options["subtitle"]);
  const abstract = str(options["abstract"]);
  const abstractTitle = str(options["abstract-title"]);
  const thanks = str(options["thanks"]);
  const tocTitle = str(options["toc-title"]);
  const date = formatDate(options["date"], options["date-format"], lang, context.now);
  const keywords = (typeof options["keywords"] === "string" ? options["keywords"].split(",") : list(options["keywords"]))
    .map(str)
    .filter((k): k is string => k !== undefined);
  return {
    meta: {
      authors: normalizeAuthors(options),
      keywords,
      style,
      template: layout.kind === "bundled" ? layout.name : layout.kind === "legacy" ? layout.path : layout.dir,
      customTemplate: layout.kind !== "bundled",
      layout,
      lang,
      locale: locale ?? DEFAULT_LOCALE,
      forceLocale: Boolean(explicitLang && locale),
      numberSections,
      ...(sectionNumbering ? { sectionNumbering } : {}),
      ...(numberDepth ? { numberDepth } : {}),
      toc: bool(options["toc"]),
      tocDepth: int(options["toc-depth"]) ?? 3,
      lof: bool(options["lof"]),
      lot: bool(options["lot"]),
      crossref: crossrefOptions(options["crossref"], { chapters: false }),
      bibliography,
      nocite: nocite(options["nocite"]),
      options,
      ...(title ? { title } : {}),
      ...(subtitle ? { subtitle } : {}),
      ...(abstract ? { abstract } : {}),
      ...(abstractTitle ? { abstractTitle } : {}),
      ...(thanks ? { thanks } : {}),
      ...(tocTitle ? { tocTitle } : {}),
      ...(date ? { date } : {}),
    },
    problems,
    needs,
  };
}

/** `nocite: "@a, @b"` (or a list); `@*` lists every source. */
export function nocite(value: unknown): string[] {
  const text = list(value).map((v) => (typeof v === "string" ? v : "")).join(" ");
  const keys = [...text.matchAll(/@(\*|[\p{L}\p{N}_](?:[\p{L}\p{N}_:.#$%&\-+?<>~/]*[\p{L}\p{N}_])?)/gu)].map((m) => m[1] ?? "");
  return [...new Set(keys)];
}

/**
 * Quarto's author schema: a name (or {given, family, literal}), affiliations
 * (names, objects, or `ref`s to the top-level `affiliations`), email, orcid,
 * url, and the `corresponding` / `equal-contributor` attributes. Writer's
 * earlier `affiliation: "…"` string still works.
 */
export function normalizeAuthors(options: Readonly<Record<string, unknown>>): Author[] {
  const shared = new Map<string, Affiliation>();
  for (const a of list(options["affiliations"])) {
    if (a && typeof a === "object") {
      const o = a as Record<string, unknown>;
      const id = str(o["id"]);
      const aff = affiliation(o);
      if (id && aff) shared.set(id, aff);
    }
  }
  const raw = options["authors"] ?? options["author"];
  return list(raw).flatMap((a): Author[] => {
    if (typeof a === "string") return a.trim() ? [{ name: a.trim(), affiliations: [], corresponding: false, equalContributor: false }] : [];
    if (!a || typeof a !== "object") return [];
    const o = a as Record<string, unknown>;
    const name = authorName(o["name"]);
    if (!name) return [];
    const affiliations = list(o["affiliations"] ?? o["affiliation"]).flatMap((x): Affiliation[] => {
      if (typeof x === "string") return [shared.get(x) ?? { name: x }];
      if (x && typeof x === "object") {
        const ref = str((x as Record<string, unknown>)["ref"]);
        if (ref) return shared.has(ref) ? [shared.get(ref) as Affiliation] : [];
        const aff = affiliation(x as Record<string, unknown>);
        return aff ? [aff] : [];
      }
      return [];
    });
    const attributes = (o["attributes"] && typeof o["attributes"] === "object" ? o["attributes"] : {}) as Record<string, unknown>;
    const email = str(o["email"]);
    const orcid = str(o["orcid"]);
    const url = str(o["url"]);
    const joined = affiliations.map((x) => x.name).join(", ");
    return [{
      name,
      affiliations,
      ...(joined ? { affiliation: joined } : {}),
      ...(email ? { email } : {}),
      ...(orcid ? { orcid } : {}),
      ...(url ? { url } : {}),
      corresponding: bool(o["corresponding"] ?? attributes["corresponding"]),
      equalContributor: bool(o["equal-contributor"] ?? attributes["equal-contributor"]),
    }];
  });
}

function authorName(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim() || undefined;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return str(o["literal"]) ?? ([str(o["given"]), str(o["dropping-particle"]), str(o["non-dropping-particle"]), str(o["family"])].filter(Boolean).join(" ") || undefined);
  }
  return undefined;
}

function affiliation(o: Record<string, unknown>): Affiliation | undefined {
  const name = str(o["name"]);
  if (!name) return undefined;
  const department = str(o["department"]);
  const city = str(o["city"]);
  const region = str(o["region"]) ?? str(o["state"]);
  const country = str(o["country"]);
  return { name, ...(department ? { department } : {}), ...(city ? { city } : {}), ...(region ? { region } : {}), ...(country ? { country } : {}) };
}

/** The locale for a language tag: exact (case-insensitive), then the first with the same language. */
export function matchLocale(lang: string, locales: ReadonlySet<string> | undefined): string | undefined {
  const all = [...(locales ?? [DEFAULT_LOCALE])];
  const lower = lang.toLowerCase().replace(/_/g, "-");
  return all.find((l) => l.toLowerCase() === lower) ?? all.find((l) => l.toLowerCase().split("-")[0] === lower.split("-")[0]);
}

/** Typst's text language and region for a BCP 47 tag ("en-GB" → en, gb). */
export function typstLanguage(lang: string): { lang: string; region?: string } {
  const [language = "en", ...rest] = lang.toLowerCase().replace(/_/g, "-").split("-");
  const region = rest.find((p) => /^[a-z]{2}$/.test(p));
  return { lang: /^[a-z]{2,3}$/.test(language) ? language : "en", ...(region ? { region } : {}) };
}
