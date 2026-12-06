// Materialises a manuscript into standalone Pandoc/Quarto Markdown: embedded
// records are inlined, images point into a media folder, and the cited
// sources become a CSL-JSON bibliography. With Quarto cross-references kept
// it builds with `quarto render manuscript.md --to docx`; with them resolved
// (the in-browser Word export) plain `pandoc --citeproc` builds it.
import type { DiagnosticCopy } from "./diagnostics.js";
import type { SyntaxNode } from "@lezer/common";
import { stringify as yamlStringify } from "yaml";

import { embeddedQuotation, isAnnotation } from "./annotations.js";
import { withBibliographies } from "./bibliography.js";
import { resolveCrossReferences } from "./crossref.js";
import { manuscriptMeta, type ManuscriptMeta } from "./meta.js";
import { shortcode } from "./quarto.js";
import type { CslItem } from "./citeproc.js";
import { CITEKEY } from "./markdown.js";
import { exportMarkdownParser, hasExpandableLink } from "./export-markdown.js";
import { applyTextEdits, type TextEdit } from "./text-edits.js";
import { LinkLookup, linkOccurrence, type LinkAnswers } from "./links.js";
import { IMAGE_EXTENSION, missingImageMessage, type WriterRecord } from "./records.js";

export interface MaterializeInput {
  /** Presentation-only warnings; never applied to materialized manuscript text. */
  readonly formatProblem?: (message: string, copy?: DiagnosticCopy) => string;
  readonly main: string;
  readonly records: ReadonlyMap<string, WriterRecord>;
  /** Where the links written in the records lead, as the collection answered. */
  readonly links: LinkAnswers;
  readonly filePaths: ReadonlySet<string>;
  readonly library: ReadonlyMap<string, CslItem>;
  /** Bundled citation styles by id. */
  readonly styles: ReadonlyMap<string, string>;
  /** CSL locales by tag, to settle the document language as the preview does. */
  readonly locales?: ReadonlyMap<string, string>;
  /** Collection text files loaded so far (a .csl style the settings name). */
  readonly texts?: ReadonlyMap<string, string>;
  /**
   * "quarto" keeps `{#fig-x}`/`@fig-x` for Quarto to number; "resolved"
   * writes the numbers into the text and captions for plain Pandoc.
   */
  readonly crossReferences?: "quarto" | "resolved";
  /** Records the collection lists as Reader annotations (embedding one quotes it). */
  readonly annotationPaths?: ReadonlySet<string>;
  /** Source record path → citekey, for citing embedded annotations. */
  readonly sourceKeys?: ReadonlyMap<string, string>;
}

export interface MaterializedManuscript {
  readonly markdown: string;
  /** CSL-JSON for every cited source, cleaned for strict processors (Pandoc). */
  readonly references: readonly CslItem[];
  readonly style: string;
  /** The style's CSL XML. */
  readonly styleXml: string;
  /** The document language (BCP 47). */
  readonly lang: string;
  /** Collection file path → path inside the bundle. */
  readonly media: ReadonlyMap<string, string>;
  readonly problems: readonly string[];
}

export const BUNDLE_MEDIA = "media";
const CITED_KEY = new RegExp(`(?:^|[^\\p{L}\\p{N}_])-?@(${CITEKEY.source})`, "gu");

/**
 * A Quarto `.qmd` file name for a record: its path with folders joined by
 * "-", so every file sits beside `media/`. An included file's name starts
 * with "_", so Quarto does not render it on its own.
 */
export const qmdName = (recordPath: string, included = false) => `${included ? "_" : ""}${recordPath.replace(/\.md$/i, "").replace(/\//g, "-")}.qmd`;

export class MalformedFigureError extends Error {
  constructor(readonly recordPath: string) {
    super(`${recordPath}: Repair the figure Markdown before exporting.`);
  }
}

export interface Expander {
  /**
   * A record's body with embeds expanded: inlined, or (with `files`) written
   * to their own .qmd file and included with `{{< include >}}`.
   */
  expand(path: string, stack: readonly string[]): string;
  readonly media: Map<string, string>;
  readonly cited: Set<string>;
  readonly problems: string[];
  /** .qmd files for included records, by name. */
  readonly files: Map<string, string>;
}

export function createExpander(input: MaterializeInput, options: { validateFigures?: boolean; files?: boolean; includeName?: (path: string) => string } = {}): Expander {
  const problems: string[] = [];
  const problem = input.formatProblem ?? ((message: string) => message);
  const media = new Map<string, string>();
  const cited = new Set<string>();
  const files = new Map<string, string>();
  const usedFootnotes = new Set<string>();
  let reservedFootnotes: Set<string> | undefined;
  let chapterNumber = 0;
  const mediaPath = (collectionPath: string) => {
    const bundled = `${BUNDLE_MEDIA}/${collectionPath}`;
    media.set(collectionPath, bundled);
    // Markdown destinations need URL escaping; the bundle retains the actual
    // collection filename so Pandoc can open the decoded path.
    return encodeURI(bundled).replace(/[()#?]/g, char => `%${char.charCodeAt(0).toString(16)}`);
  };

  const links = new LinkLookup(input.links);
  const embed = (node: SyntaxNode, target: string, wikilink: boolean, path: string, stack: readonly string[], edits: TextEdit[]) => {
    const resolved = links.record(path, linkOccurrence(target, wikilink));
    if (!resolved || resolved === path || stack.includes(resolved)) {
      problems.push(problem(`The embed ![[${target}]] in ${path} was left out.`, { code: "embed-omitted", values: [target, path] }));
      edits.push({ from: node.from, to: node.to, text: "" });
      return;
    }
    const embedded = input.records.get(resolved);
    if (embedded && isAnnotation(embedded, input.annotationPaths)) {
      const quotation = embeddedQuotation(embedded, input.sourceKeys ?? new Map(), links);
      if (quotation.problem) problems.push(`${path}: ${problem(quotation.problem.message, quotation.problem.copy)}`);
      if (quotation.key && input.library.has(quotation.key)) cited.add(quotation.key);
      edits.push({ from: node.from, to: node.to, text: quotation.markdown });
      return;
    }
    const expanded = expand(resolved, [...stack, path]).trim();
    if (!options.files || !input.records.has(resolved)) {
      edits.push({ from: node.from, to: node.to, text: expanded });
      return;
    }
    const name = options.includeName?.(resolved) ?? qmdName(resolved, true);
    files.set(name, `${expanded}\n`);
    edits.push({ from: node.from, to: node.to, text: `{{< include ${name} >}}` });
  };

  const expand = (path: string, stack: readonly string[]): string => {
    const record = input.records.get(path);
    if (!record) {
      problems.push(problem(`${path} is not loaded; it was left out.`, { code: "record-unloaded", values: [path] }));
      return "";
    }
    const body = record.body;
    const chapter = stack.length ? ++chapterNumber : 0;
    const edits: TextEdit[] = [];
    const labels = new Map<string, string>();
    const tree = hasExpandableLink(body) || (options.validateFigures && body.includes("#fig-")) || body.includes("{{<") || (!options.files && body.includes("[^"))
      ? exportMarkdownParser.parse(body) : undefined;
    if (!options.files && tree && body.includes("[^")) {
      // Allocate labels before expanding child records, including definitions
      // written after an embed or after their first reference.
      tree.iterate({ enter(node) {
        if (node.name !== "FootnoteDefinition") return;
        const label = body.slice(node.from + 2, body.indexOf("]", node.from + 2));
        if (labels.has(label)) return;
        let assigned = label;
        if (usedFootnotes.has(label)) {
          // Reserve source spellings as well, including a user's own ch02-1.
          reservedFootnotes ??= new Set([...input.records.values()].flatMap(record =>
            Array.from(record.body.matchAll(/\[\^([^\]\s]+)\]/g), match => match[1]!)));
          const base = `ch${String(chapter).padStart(2, "0")}-${label}`;
          assigned = base;
          for (let suffix = 2; reservedFootnotes.has(assigned) || usedFootnotes.has(assigned); suffix++) assigned = `${base}-${suffix}`;
        }
        labels.set(label, assigned);
        usedFootnotes.add(assigned);
      } });
    }
    const visit = (node: SyntaxNode) => {
      switch (node.name) {
        case "FootnoteDefinition":
        case "FootnoteReference": {
          const from = node.from + 2, to = body.indexOf("]", from);
          const label = body.slice(from, to);
          const assigned = labels.get(label);
          if (assigned && assigned !== label) edits.push({ from, to, text: assigned });
          break;
        }
        case "EmbedBlock": {
          const raw = body.slice(node.from, node.to);
          const m = /^!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\](\{[^}]*\})?/.exec(raw);
          const target = (m?.[1] ?? "").trim();
          if (IMAGE_EXTENSION.test(target)) {
            const file = links.file(path, linkOccurrence(target, true));
            edits.push({ from: node.from, to: node.to, text: file ? `![](${mediaPath(file)})${m?.[3] ?? ""}` : raw });
            if (!file) problems.push(`${path}: ${problem(missingImageMessage(target), { code: "image-missing", values: [target] })}`);
          } else {
            embed(node, target, true, path, stack, edits);
          }
          return;
        }
        case "Paragraph": {
          // {{< include file.qmd >}} on a line of its own: an embed, as Quarto reads it.
          const raw = body.slice(node.from, node.to).trim();
          if (options.validateFigures) {
            const image = node.firstChild;
            const startsImage = /^!\[(?!\[)/.test(raw);
            const unfinishedCaption = startsImage && !raw.includes("]");
            const unfinishedDestination = /^!\[[^\]]*\]\((?!\s*\))/.test(raw) && !image?.getChild("URL");
            const detachedDestination = /^\]\([^\n]*\)\s*\{[^}]*#fig-[^}]*\}\s*$/.test(raw);
            if (unfinishedCaption || unfinishedDestination || detachedDestination) throw new MalformedFigureError(path);
          }
          const code = /^\{\{<\s*include\s/.test(raw) ? shortcode(raw) : undefined;
          if (code?.name === "include" && code.args[0]) {
            embed(node, code.args[0].replace(/\.qmd$/i, ""), false, path, stack, edits);
            return;
          }
          break;
        }
        case "Image": {
          const url = node.getChild("URL");
          if (!url) return;
          const target = body.slice(url.from, url.to).replace(/^<|>$/g, "");
          if (/^[a-z]+:\/\//i.test(target)) return;
          const file = links.file(path, linkOccurrence(target, false));
          if (file) edits.push({ from: url.from, to: url.to, text: mediaPath(file) });
          else problems.push(`${path}: ${problem(missingImageMessage(target), { code: "image-missing", values: [target] })}`);
          return;
        }
        case "Wikilink": {
          const [target = "", alias] = body.slice(node.from + 2, node.to - 2).split("|");
          edits.push({ from: node.from, to: node.to, text: (alias ?? target.split("/").pop() ?? target).trim() });
          return;
        }
      }
      for (let c = node.firstChild; c; c = c.nextSibling) visit(c);
    };
    if (tree) visit(tree.topNode);
    // Citekeys anywhere in the body, including footnote definitions (whose
    // inline content the block parser leaves unparsed). A stray match only
    // adds an unused entry to the bibliography file.
    for (const m of body.matchAll(CITED_KEY)) if (m[1] && input.library.has(m[1])) cited.add(m[1]);
    return applyTextEdits(body, edits);
  };
  return { expand, media, cited, problems, files };
}

/** The manuscript's settings, and the library with its bibliography files. */
export function manuscriptSettings(input: MaterializeInput): { meta: ManuscriptMeta; library: ReadonlyMap<string, CslItem> } {
  const main = input.records.get(input.main);
  const { meta } = manuscriptMeta(main?.frontmatter ?? {}, {
    styles: input.styles,
    main: input.main,
    filePaths: input.filePaths,
    ...(input.locales ? { locales: new Set(input.locales.keys()) } : {}),
    ...(input.texts ? { texts: input.texts } : {}),
  });
  return { meta, library: withBibliographies(input.library, meta.bibliography, input.texts) };
}

export function materialize(input: MaterializeInput): MaterializedManuscript {
  const { meta, library } = manuscriptSettings(input);
  const { expand, media, cited, problems } = createExpander({ ...input, library });
  const expanded = expand(input.main, []);
  const body = input.crossReferences === "resolved"
    ? resolveCrossReferences(expanded, {
        lang: meta.lang,
        crossref: meta.crossref,
        numberSections: meta.numberSections,
        ...(meta.sectionNumbering ? { sectionNumbering: meta.sectionNumbering } : {}),
        ...(meta.numberDepth ? { numberDepth: meta.numberDepth } : {}),
        metadata: meta.options,
        chapterNames: meta.template === "thesis",
      }).markdown
    : expanded;
  const front: Record<string, unknown> = {
    ...(meta.title ? { title: meta.title } : {}),
    ...(meta.subtitle ? { subtitle: meta.subtitle } : {}),
    ...(meta.authors.length ? { author: meta.authors.map((a) => (a.affiliation ? { name: a.name, affiliation: a.affiliation } : a.name)) } : {}),
    ...(meta.date ? { date: meta.date } : {}),
    ...(meta.abstract ? { abstract: meta.abstract } : {}),
    ...(meta.keywords.length ? { keywords: [...meta.keywords] } : {}),
    lang: meta.lang,
    // Resolved output has the numbers written in.
    ...(input.crossReferences === "resolved" ? {} : quartoNumbering(meta)),
    bibliography: "references.json",
    csl: "style.csl",
    "link-citations": true,
    "reference-section-title": "Bibliography",
  };
  const references = citedReferences({ library }, meta, cited);
  return {
    markdown: `---\n${yamlStringify(front).trimEnd()}\n---\n\n${body.trim()}\n`,
    references,
    style: meta.style,
    styleXml: input.styles.get(meta.style) ?? input.texts?.get(meta.style) ?? "",
    lang: meta.lang,
    media,
    problems,
  };
}

/** Quarto settings that reproduce Writer's heading and float numbering. */
export function quartoNumbering(meta: ManuscriptMeta): Record<string, unknown> {
  return {
    "number-sections": meta.numberSections,
    ...(meta.numberSections && meta.sectionNumbering ? { "section-numbering": meta.sectionNumbering } : {}),
    ...(meta.numberDepth ? { "number-depth": meta.numberDepth } : {}),
  };
}

/** The cited sources (and `nocite` ones) from the library, for references.json. */
export function citedReferences(input: Pick<MaterializeInput, "library">, meta: ManuscriptMeta, cited: ReadonlySet<string>): CslItem[] {
  const keys = new Set(cited);
  for (const key of meta.nocite) {
    if (key === "*") for (const k of input.library.keys()) keys.add(k);
    else if (input.library.has(key)) keys.add(key);
  }
  return [...keys].sort().map((key) => cleanForPandoc(input.library.get(key) as CslItem));
}

/**
 * Pandoc's CSL-JSON reader is strict where citeproc-js is lenient: it rejects
 * a whole library for one mistyped field. Drops the shapes found in real
 * Reader data (array keywords, empty literal names).
 */
export function cleanForPandoc(item: CslItem): CslItem {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    if ((k === "keyword" || k === "note" || k === "language") && typeof v !== "string") continue;
    if (Array.isArray(v) && v.every((n) => n && typeof n === "object" && !Array.isArray(n))) {
      out[k] = v.map((n: Record<string, unknown>) => {
        const name = { ...n };
        if (name["literal"] === "") delete name["literal"];
        return name;
      });
      continue;
    }
    out[k] = v;
  }
  return out as CslItem;
}
