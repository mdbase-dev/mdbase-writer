// Exports a manuscript as a Quarto project that `quarto render` builds to
// the same document Writer shows: the layout ships as a Quarto Typst format
// extension under `_extensions/`, the manuscript as `.qmd` files (embedded
// records inlined, or each in its own file brought in with
// `{{< include >}}`), the cited sources as CSL-JSON beside any bibliography
// files the manuscript names, the citation style and the images. A
// manuscript in the thesis layout becomes a Quarto book: each record
// embedded at the top level of the main record is a chapter. A bundled
// layout's extension carries the Typst Universe packages it imports (under
// `typst/packages/`, where Quarto looks for them) and the fonts it uses that
// Typst does not embed.
import type { SyntaxNode } from "@lezer/common";
import { stringify as yamlStringify } from "yaml";

import { isAnnotation } from "./annotations.js";
import { parseBibliography } from "./bibliography.js";
import { BUNDLED_LAYOUTS, LAYOUT_PACKAGES } from "./bundled-layouts.js";
import { exportMarkdownParser } from "./export-markdown.js";
import { formatOptions, LAYOUT_FONTS, parseExtension } from "./layouts.js";
import { citedReferences, createExpander, manuscriptSettings, qmdName, quartoNumbering, type MaterializeInput } from "./materialize.js";
import type { Author, ManuscriptMeta } from "./meta.js";
import { LinkLookup, linkOccurrence } from "./links.js";
import { joinPath } from "./records.js";

export interface QuartoProjectOptions {
  /** Each embedded record in its own .qmd file, brought in with `{{< include >}}` (a book's chapters always are). */
  readonly includes?: boolean;
  /**
   * The bundled Typst packages' files (`loadBundledPackages` in
   * bundled-packages.ts), for a layout that imports some. Passed in so that the app loads them only
   * to export; without them the project names the packages, and Quarto
   * downloads them from Typst Universe.
   */
  readonly packages?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface QuartoProject {
  /** Project path → text. */
  readonly files: ReadonlyMap<string, string>;
  /** Collection path → project path, for the images. */
  readonly media: ReadonlyMap<string, string>;
  /** Collection path → project path, for bibliography files copied as they are. */
  readonly bibliographies: ReadonlyMap<string, string>;
  /** Writer's font file (apps/writer/public/fonts) → project path, for the fonts the layout uses. */
  readonly fonts: ReadonlyMap<string, string>;
  readonly problems: readonly string[];
  /** The project is a Quarto book (the thesis layout). */
  readonly book: boolean;
  /** The file to render, or the project for a book. */
  readonly main: string;
}

/** Frontmatter keys that are Writer's or mdbase's own, rewritten or dropped on export. */
const OWN_KEYS = new Set(["type", "types", "template", "csl", "citation_style", "bibliography", "format", "authors", "author", "affiliations"]);

/** Quarto's author schema, written out in full. */
export function quartoAuthors(authors: readonly Author[]): unknown[] {
  return authors.map((a) => {
    const plain = !a.affiliations.length && !a.email && !a.orcid && !a.url && !a.corresponding && !a.equalContributor;
    if (plain) return a.name;
    return {
      name: a.name,
      ...(a.affiliations.length ? { affiliations: a.affiliations.map((x) => ({ ...x })) } : {}),
      ...(a.email ? { email: a.email } : {}),
      ...(a.orcid ? { orcid: a.orcid } : {}),
      ...(a.url ? { url: a.url } : {}),
      ...(a.corresponding ? { corresponding: true } : {}),
      ...(a.equalContributor ? { "equal-contributor": true } : {}),
    };
  });
}

interface LayoutFiles {
  readonly format: string;
  readonly files: [string, string][];
  /** Font file → project path. */
  readonly fonts: Map<string, string>;
  /** The folder holding the fonts, for `font-paths`. */
  readonly fontDir?: string;
}

/** The format name and extension files for the manuscript's layout. */
function layoutFiles(input: MaterializeInput, meta: ManuscriptMeta, problems: string[], options: QuartoProjectOptions): LayoutFiles {
  const texts = input.texts;
  const problem = input.formatProblem ?? ((message: string) => message);
  const layout = meta.layout;
  if (layout.kind === "bundled") {
    const name = `writer-${layout.name}`;
    const files: [string, string][] = Object.entries(BUNDLED_LAYOUTS[layout.name] ?? {}).map(([file, text]) => [`_extensions/${name}/${file}`, text]);
    for (const id of LAYOUT_PACKAGES[layout.name] ?? []) {
      for (const [file, text] of Object.entries(options.packages?.[id] ?? {})) files.push([`_extensions/${name}/typst/packages/${id}/${file}`, text]);
    }
    const fontDir = `_extensions/${name}/fonts`;
    const fonts = new Map((LAYOUT_FONTS[layout.name] ?? []).map((file) => [file, `${fontDir}/${file}`]));
    return { format: `${name}-typst`, files, fonts, ...(fonts.size ? { fontDir } : {}) };
  }
  if (layout.kind === "extension") {
    const manifestPath = [joinPath(layout.dir, "_extension.yml"), joinPath(layout.dir, "_extension.yaml")].find((p) => texts?.has(p)) ?? joinPath(layout.dir, "_extension.yml");
    const manifest = texts?.get(manifestPath) ?? "";
    const files: [string, string][] = [[`_extensions/${layout.name}/${manifestPath.slice(layout.dir.length + 1)}`, manifest]];
    for (const partial of parseExtension(manifest)?.partials ?? []) {
      const text = texts?.get(joinPath(layout.dir, partial));
      if (text !== undefined) files.push([`_extensions/${layout.name}/${partial}`, text]);
    }
    problems.push(problem(`The ${layout.name} extension's manifest and template partials are included; copy any other files it needs (filters, fonts) from ${layout.dir}.`, { code: "export-extension-files", values: [layout.name, layout.dir] }));
    return { format: `${layout.name}-typst`, files, fonts: new Map() };
  }
  problems.push(problem(`The .typ layout ${layout.path} is not a Quarto extension; the project uses Quarto's own Typst format.`, { code: "export-legacy-layout", values: [layout.path] }));
  return { format: "typst", files: [], fonts: new Map() };
}

/** Document settings for Quarto: the manuscript's own, with Writer's rewritten. */
function documentSettings(meta: ManuscriptMeta, frontmatter: Readonly<Record<string, unknown>>, bibliography: readonly string[], book: boolean, fontDir?: string): Record<string, unknown> {
  // The manuscript's own settings: the layout's defaults come back from its extension.
  const own: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(frontmatter)) if (!OWN_KEYS.has(key) && value !== undefined) own[key] = value;
  const settings: Record<string, unknown> = {
    ...own,
    ...(meta.authors.length ? { author: quartoAuthors(meta.authors) } : {}),
    lang: meta.lang,
    ...quartoNumbering(meta),
    bibliography: [...bibliography],
    csl: "style.csl",
    // Pandoc's citeproc formats citations with the CSL style, as Writer does
    // (Typst's own bibliography reads neither CSL-JSON nor every CSL style).
    citeproc: true,
    "link-citations": true,
  };
  // Typst finds the layout's fonts beside the extension (paths are relative to the document).
  if (fontDir) {
    const own = settings["font-paths"];
    settings["font-paths"] = [...(Array.isArray(own) ? own : typeof own === "string" ? [own] : []), fontDir];
  }
  // Writer heads the bibliography "Bibliography" unless told otherwise (the
  // layout's extension may: IEEE's says "References"); Pandoc adds no heading.
  if (typeof meta.options["reference-section-title"] !== "string") settings["reference-section-title"] = "Bibliography";
  if (book) {
    // A book's title, authors and date go under `book:`.
    for (const key of ["title", "subtitle", "author", "date", "abstract"]) delete settings[key];
  }
  return settings;
}

const yaml = (value: unknown) => yamlStringify(value, { lineWidth: 0 }).trimEnd();
const frontmatter = (value: Record<string, unknown>) => `---\n${yaml(value)}\n---\n\n`;

/** Chapters and nested includes share the project root. The book owns index.qmd. */
class ProjectDocumentNames {
  private readonly used = new Set<string>();
  private readonly includes = new Map<string, string>();

  constructor(book: boolean) {
    if (book) this.used.add("index.qmd");
  }

  allocate(path: string, included = false): string {
    const preferred = qmdName(path, included);
    let name = preferred;
    for (let n = 2; this.used.has(name.toLowerCase()); n++) name = preferred.replace(/\.qmd$/, `-${n}.qmd`);
    this.used.add(name.toLowerCase());
    return name;
  }

  readonly includeName = (path: string): string => {
    const existing = this.includes.get(path);
    if (existing) return existing;
    const name = this.allocate(path, true);
    this.includes.set(path, name);
    return name;
  };
}

export function quartoProject(input: MaterializeInput, options: QuartoProjectOptions = {}): QuartoProject {
  const { meta, library } = manuscriptSettings(input);
  const book = meta.template === "thesis";
  const names = new ProjectDocumentNames(book);
  const expander = createExpander({ ...input, library }, { validateFigures: true, files: book || Boolean(options.includes), includeName: names.includeName });
  const problems = expander.problems;
  const files = new Map<string, string>();
  const layout = layoutFiles(input, meta, problems, options);
  for (const [path, text] of layout.files) files.set(path, text);

  // Bibliography files travel as they are; references.json holds the Reader sources.
  const bibliographies = new Map<string, string>();
  const fromFiles = new Set<string>();
  for (const path of meta.bibliography) {
    bibliographies.set(path, `bibliography/${path}`);
    const text = input.texts?.get(path);
    if (text !== undefined) for (const item of parseBibliography(path, text).items) fromFiles.add(item.id);
  }
  const bibliography = ["references.json", ...bibliographies.values()];
  const mainFrontmatter = input.records.get(input.main)?.frontmatter ?? {};
  const formatSettings = formatOptions(mainFrontmatter["format"]);
  const format = { [layout.format]: Object.keys(formatSettings).length ? { ...formatSettings } : "default" };

  let main: string;
  if (book) {
    const chapters = bookChapters(input, expander, names);
    for (const [name, text] of chapters.files) files.set(name, text);
    files.set("_quarto.yml", `${yaml({
      project: { type: "book" },
      book: {
        ...(meta.title ? { title: meta.title } : {}),
        ...(meta.subtitle ? { subtitle: meta.subtitle } : {}),
        ...(meta.authors.length ? { author: quartoAuthors(meta.authors) } : {}),
        ...(meta.options["date"] !== undefined ? { date: dateValue(meta.options["date"]) } : {}),
        ...(meta.abstract ? { abstract: meta.abstract } : {}),
        chapters: chapters.chapters,
        ...(chapters.appendices.length ? { appendices: chapters.appendices } : {}),
      },
      ...documentSettings(meta, mainFrontmatter, bibliography, true, layout.fontDir),
      format,
    })}\n`);
    main = ".";
  } else {
    const body = expander.expand(input.main, []).trim();
    files.set("manuscript.qmd", `${frontmatter({ ...documentSettings(meta, mainFrontmatter, bibliography, false, layout.fontDir), format })}${body}\n`);
    for (const [name, text] of expander.files) files.set(name, text);
    files.set("_quarto.yml", `${yaml({ project: { type: "default", render: ["manuscript.qmd"] } })}\n`);
    main = "manuscript.qmd";
  }
  const cited = new Set([...expander.cited].filter((key) => !fromFiles.has(key)));
  const references = citedReferences({ library }, { ...meta, nocite: meta.nocite.filter((k) => !fromFiles.has(k)) }, cited).filter((item) => !fromFiles.has(item.id));
  files.set("references.json", `${JSON.stringify(references, null, 2)}\n`);
  files.set("style.csl", input.styles.get(meta.style) ?? input.texts?.get(meta.style) ?? "");
  files.set("README.md", projectReadme(book, main));
  return { files, media: expander.media, bibliographies, fonts: layout.fonts, problems, book, main };
}

function dateValue(value: unknown): unknown {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value;
}

/**
 * A book's chapters: the main record's own text before its first embed is
 * `index.qmd`; each record embedded at its top level is a chapter (its own
 * file), followed by any text up to the next embed. A chapter whose first
 * heading is `{.appendix}` and every one after it are appendices.
 */
function bookChapters(input: MaterializeInput, expander: ReturnType<typeof createExpander>, names: ProjectDocumentNames) {
  const main = input.records.get(input.main);
  const body = main?.body ?? "";
  const tree = exportMarkdownParser.parse(body);
  const segments: { embed?: string; text: string }[] = [{ text: "" }];
  const links = new LinkLookup(input.links);
  let pos = 0;
  for (let c: SyntaxNode | null = tree.topNode.firstChild; c; c = c.nextSibling) {
    if (c.name !== "EmbedBlock") continue;
    const target = /^!\[\[([^\]|#]+)/.exec(body.slice(c.from, c.to))?.[1]?.trim() ?? "";
    const resolved = links.record(input.main, linkOccurrence(target, true));
    if (!resolved) continue;
    const record = input.records.get(resolved);
    // Leave highlights in the surrounding text for the ordinary quotation expander.
    if (!record || isAnnotation(record, input.annotationPaths)) continue;
    (segments[segments.length - 1] as { text: string }).text += body.slice(pos, c.from);
    segments.push({ embed: resolved, text: "" });
    pos = c.to;
  }
  (segments[segments.length - 1] as { text: string }).text += body.slice(pos);
  const files = new Map<string, string>();
  const chapters: string[] = [];
  const appendices: string[] = [];
  // Each piece of the main record is expanded as the main record's text (its links resolve from there).
  const expandText = (text: string) => {
    const record = { path: input.main, body: text, frontmatter: {} };
    const sub = createExpander({ ...input, records: new Map([...input.records, [input.main, record]]) }, { validateFigures: true, files: true, includeName: names.includeName });
    const out = sub.expand(input.main, []);
    for (const [k, v] of sub.media) expander.media.set(k, v);
    for (const k of sub.cited) expander.cited.add(k);
    for (const [k, v] of sub.files) files.set(k, v);
    expander.problems.push(...sub.problems);
    return out.trim();
  };
  // A book opens with index.qmd. The main record's own opening text becomes
  // an unnumbered preface; without any, the first chapter is index.qmd.
  const opening = expandText(segments[0]?.text ?? "");
  const chapterSegments = segments.slice(1);
  if (opening) files.set("index.qmd", `${/^#\s/m.test(opening) ? "" : "# Preface {.unnumbered}\n\n"}${opening}\n`);
  let inAppendix = false;
  chapterSegments.forEach((segment, i) => {
    const path = segment.embed as string;
    const chapter = expander.expand(path, [input.main]).trim();
    const after = expandText(segment.text);
    const name = !opening && i === 0 ? "index.qmd" : names.allocate(path);
    files.set(name, `${chapter}${after ? `\n\n${after}` : ""}\n`);
    if (/^#\s[^\n]*\{[^}]*\.appendix/m.test(chapter.split("\n").find((l) => l.startsWith("# ")) ?? "")) inAppendix = true;
    (inAppendix ? appendices : chapters).push(name);
  });
  if (opening) chapters.unshift("index.qmd");
  if (!files.has("index.qmd")) {
    files.set("index.qmd", "# Preface {.unnumbered}\n");
    chapters.unshift("index.qmd");
  }
  for (const [k, v] of expander.files) files.set(k, v);
  return { files, chapters, appendices };
}

function projectReadme(book: boolean, main: string): string {
  return `# Building this manuscript

Exported from mdbase Writer as a Quarto ${book ? "book " : ""}project. The layout is the
Quarto Typst format extension in \`_extensions/\`, so Quarto typesets it as
Writer does.

    quarto render${book ? "" : ` ${main}`}

${book ? "Each chapter is its own .qmd file, listed in `_quarto.yml`." : "The manuscript is `manuscript.qmd`; files starting with `_` are included by it."}
Citations come from \`references.json\` (the cited sources) and any files in
\`bibliography/\`; \`style.csl\` is the citation style.

For Word, add \`docx: default\` under \`format:\` and render again.
`;
}
