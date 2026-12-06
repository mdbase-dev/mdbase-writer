// Assembles a manuscript — a main record plus the records it embeds — into a
// Typst project.
//
// Records are translated independently and cached by body. Assembly is
// global: it decides which @-keys are cross-references and which are
// citations, runs citeproc over every cluster in document order (so ibid,
// disambiguation and note numbers are right across chapters), resolves
// embeds and images against the collection, substitutes placeholders and
// shifts source maps to match.
import { embeddedQuotation, isAnnotation } from "./annotations.js";
import { parseBibliography, type BibliographyResult } from "./bibliography.js";
import type { CiteItem } from "./cite-items.js";
import { Citeproc, type Bibliography, type CitationRequest, type CiteprocMode, type CslItem } from "./citeproc.js";
import { escapeMarkup, typstLabel, typstString } from "./escape.js";
import { END_MARKER, mainSource, type MainSource } from "./main-source.js";
import {
  capitalize,
  conditionalVisibility,
  kindPrefix,
  metaText,
  metaTruthy,
  metaValue,
  quartoTerm,
  refKindOf,
} from "./quarto.js";
import { LinkLookup, linkOccurrence, type LinkAnswers } from "./links.js";
import { IMAGE_EXTENSION, missingImageMessage, rootedImageMessage, type Frontmatter, type WriterRecord } from "./records.js";
import { HEADER, PLACEHOLDER, translateInline, translateRecord, type Diagnostic, type LabelTarget, type TranslatedRecord } from "./translate.js";

import { manuscriptMeta, type ManuscriptMeta, type MetaField } from "./meta.js";

export const MAIN = "/__main__.typ";

/** Collection path of a record → path of its generated Typst file. */
export const typstPathFor = (recordPath: string) => `/${recordPath.replace(/\.md$/i, "")}.typ`;

export interface SourceMap {
  readonly record: string;
  /** Flat pairs [typstOffset, bodyOffset, …]. */
  readonly anchors: readonly number[];
}

export interface AssemblyDiagnostic extends Diagnostic {
  readonly record: string;
  /** Set when the problem is in a manuscript setting (frontmatter) rather than the body. */
  readonly field?: MetaField;
  /** Missing collection data is not definitive until this discovery domain is ready. */
  readonly metadata?: "index" | "library" | "annotations";
  /** Set when a citation names a citekey or label that does not exist, for suggesting others. */
  readonly unknown?: { readonly kind: "citekey" | "label"; readonly key: string };
  /** A fix that rewrites a link inside the problem's range: `text` becomes `replacement`. */
  readonly rewrite?: { readonly text: string; readonly replacement: string };
}


export interface AssemblyInput {
  readonly main: string;
  /** Records loaded so far, by collection path. */
  readonly records: ReadonlyMap<string, WriterRecord>;
  /** Where the links written in the records lead, as the collection answered (embeds and images). */
  readonly links: LinkAnswers;
  /** Every non-record file path in the collection (for the files the settings name, and layout extensions). */
  readonly filePaths: ReadonlySet<string>;
  readonly library: ReadonlyMap<string, CslItem>;
  /** Bundled citation styles by id. */
  readonly styles: ReadonlyMap<string, string>;
  /** CSL locales by tag (en-US, en-GB, …). */
  readonly locales: ReadonlyMap<string, string>;
  /** Collection text files loaded so far (a .csl style or .typ template the settings name), by path. */
  readonly texts?: ReadonlyMap<string, string>;
  /** Records the collection lists as Reader annotations (embedding one quotes it). */
  readonly annotationPaths?: ReadonlySet<string>;
  /** Source record path → citekey, for citing embedded annotations. */
  readonly sourceKeys?: ReadonlyMap<string, string>;
}

export interface Assembly {
  readonly meta: ManuscriptMeta;
  /** Typst path → source. */
  readonly sources: ReadonlyMap<string, string>;
  readonly maps: ReadonlyMap<string, SourceMap>;
  /** Records in include order (main first); embedded annotations are not among them. */
  readonly order: readonly string[];
  /** Embedded records that exist in the collection but are not loaded yet. */
  readonly unloaded: readonly string[];
  /** Links the collection has not answered yet, by the record they are written in: ask, then assemble again. */
  readonly unanswered: ReadonlyMap<string, ReadonlySet<string>>;
  /** Collection files the document uses: images, and a style or template the settings name. */
  readonly assets: readonly string[];
  /** Line (0-based) of the main Typst file → the setting written on it. */
  readonly mainFields: ReadonlyMap<number, MetaField>;
  /** Raw Typst blocks per Typst path, as [from, to, record, bodyFrom] after substitution. */
  readonly rawBlocks: ReadonlyMap<string, readonly (readonly [number, number, number])[]>;
  readonly diagnostics: readonly AssemblyDiagnostic[];
  readonly labels: ReadonlySet<string>;
  readonly citations: { readonly mode: CiteprocMode; readonly ms: number; readonly clusters: number };
  /** Rendered clusters in document order (for tests) and bibliography entries (for tests and the editor's hovers). */
  readonly debug: { readonly citations: readonly string[]; readonly bibliography: readonly { key: string; text: string }[] };
}

export type AssemblyInspection = Pick<Assembly, "meta" | "order" | "unloaded" | "unanswered" | "assets" | "diagnostics">;

type Plan =
  | { kind: "text"; text: string }
  | {
      kind: "cite";
      request: number;
      narrative?: CiteItem;
      first?: boolean;
      footnote: boolean;
      inNote: boolean;
      bracketed: boolean;
      /** The cited keys and where the citation is in its record's body. */
      keys: readonly string[];
      from: number;
    };

interface Rendered {
  text: string;
  /** A generated note: moves after following punctuation (Pandoc's notes-after-punctuation). */
  note?: boolean;
}

export class ManuscriptAssembler {
  private readonly translations = new Map<string, { body: string; at?: number; tr: TranslatedRecord }>();
  private readonly engines = new Map<string, Citeproc>();

  private previousMain?: {
    path: string;
    metaKey: string;
    bibliography: Bibliography;
    source: MainSource;
  };
  /** Parsed bibliography files, by path. */
  private readonly bibliographies = new Map<string, { text: string; result: BibliographyResult }>();

  private renderMain(path: string, meta: ManuscriptMeta, bibliography: Bibliography, options: { texts?: ReadonlyMap<string, string>; refs: boolean }): MainSource {
    // Metadata is normalized to strings and author records. Citeproc reuses
    // the immutable bibliography object until its formatted entries change.
    // A collection layout's partials are part of the key.
    const partials = meta.layout.kind === "extension" ? [...(options.texts ?? [])].filter(([p]) => p.startsWith(`${(meta.layout as { dir: string }).dir}/`)) : [];
    const metaKey = JSON.stringify([meta, options.refs, partials]);
    const previous = this.previousMain;
    if (previous && previous.path === path && previous.metaKey === metaKey && previous.bibliography === bibliography) {
      return previous.source;
    }
    const source = mainSource(path, meta, bibliography, options);
    this.previousMain = { path, metaKey, bibliography, source };
    return source;
  }

  /** The Reader library with the manuscript's bibliography files over it. */
  private library(input: AssemblyInput, meta: ManuscriptMeta, diagnostics: AssemblyDiagnostic[]): ReadonlyMap<string, CslItem> {
    if (!meta.bibliography.length) return input.library;
    const merged = new Map(input.library);
    for (const path of meta.bibliography) {
      const text = input.texts?.get(path) ?? "";
      let cached = this.bibliographies.get(path);
      if (!cached || cached.text !== text) {
        cached = { text, result: parseBibliography(path, text) };
        this.bibliographies.set(path, cached);
      }
      for (const item of cached.result.items) merged.set(item.id, item);
      for (const problem of cached.result.problems) {
        diagnostics.push({ record: input.main, from: 0, to: 0, severity: "warning", field: "bibliography", message: `${path}: ${problem}`, copy: { code: "bibliography-unreadable", values: [path, problem] } });
      }
    }
    return merged;
  }

  /** Translates a record's body, or (with `at`) Markdown standing in for an embed at that offset. */
  private translate(path: string, body: string, at?: number): TranslatedRecord {
    const cached = this.translations.get(path);
    if (cached && cached.body === body && cached.at === at) return cached.tr;
    const tr = translateRecord(body, at === undefined ? {} : { at });
    this.translations.set(path, { body, ...(at === undefined ? {} : { at }), tr });
    return tr;
  }

  private engine(input: Pick<AssemblyInput, "styles" | "locales" | "texts" | "library">, meta: ManuscriptMeta, library: ReadonlyMap<string, CslItem> = input.library): Citeproc {
    const styleXml = input.styles.get(meta.style) ?? input.texts?.get(meta.style) ?? "";
    const key = `${meta.style}\u0000${meta.locale}\u0000${meta.forceLocale}\u0000${styleXml.length}`;
    let engine = this.engines.get(key);
    if (!engine) {
      engine = new Citeproc(styleXml, input.locales, library, meta.locale, meta.forceLocale);
      this.engines.set(key, engine);
    }
    engine.updateLibrary(library);
    return engine;
  }

  /** Parse the bundled style while the collection and chapter records load. */
  prepareCitations(frontmatter: Frontmatter, input: Pick<AssemblyInput, "styles" | "locales" | "library">): void {
    const { meta } = manuscriptMeta(frontmatter, { styles: input.styles, locales: new Set(input.locales.keys()) });
    this.engine(input, meta);
  }

  assemble(input: AssemblyInput): Assembly {
    return this.build(input, true);
  }

  /** Discover and validate dependencies for a Markdown export that renders its own citations. */
  inspect(input: AssemblyInput): AssemblyInspection {
    return this.build(input, false);
  }

  private build(input: AssemblyInput, renderTypst: true): Assembly;
  private build(input: AssemblyInput, renderTypst: false): AssemblyInspection;
  private build(input: AssemblyInput, renderTypst: boolean): AssemblyInspection | Assembly {
    const diagnostics: AssemblyDiagnostic[] = [];
    const mainRecord = input.records.get(input.main);
    const { meta, problems, needs } = manuscriptMeta(mainRecord?.frontmatter ?? {}, {
      styles: input.styles,
      locales: new Set(input.locales.keys()),
      main: input.main,
      filePaths: input.filePaths,
      ...(input.texts ? { texts: input.texts } : {}),
    });
    for (const p of problems) diagnostics.push({ record: input.main, from: 0, to: 0, severity: "warning", message: p.message, ...(p.copy ? { copy: p.copy } : {}), field: p.field });
    const library = this.library(input, meta, diagnostics);
    const links = new LinkLookup(input.links);

    // Include order, depth-first as Typst evaluates it. An embedded
    // annotation is included as its quotation, which maps to the embed in the
    // record holding it (its host).
    const order: string[] = [];
    const files = new Set<string>();
    const unloaded = new Set<string>();
    const includeTargets = new Map<string, (string | null)[]>();
    const translated = new Map<string, TranslatedRecord>();
    const hosts = new Map<string, string>();
    const recordOf = (path: string) => hosts.get(path) ?? path;
    const visit = (path: string, stack: readonly string[], embed?: { host: string; from: number; to: number }) => {
      const record = input.records.get(path);
      if (!record) {
        unloaded.add(path);
        return;
      }
      if (files.has(path)) return;
      files.add(path);
      if (embed && isAnnotation(record, input.annotationPaths)) {
        hosts.set(path, embed.host);
        const quotation = embeddedQuotation(record, input.sourceKeys ?? new Map(), links);
        if (quotation.problem) diagnostics.push({ record: embed.host, from: embed.from, to: embed.to, ...quotation.problem });
        translated.set(path, this.translate(path, quotation.markdown, embed.from));
        return;
      }
      order.push(path);
      const tr = this.translate(path, record.body);
      translated.set(path, tr);
      const targets = tr.includes.map((inc) => {
        const occurrence = linkOccurrence(inc.target, inc.wikilink);
        const resolved = links.record(path, occurrence);
        if (!resolved) {
          // Not answered yet: the caller asks the collection and assembles again.
          if (!links.answered(path, occurrence)) return null;
          diagnostics.push({ record: path, from: inc.from, to: inc.to, severity: "error", metadata: "index", message: `No record matches the embed ![[${inc.target}]].`, copy: { code: "embed-missing", values: [inc.target] } });
          return null;
        }
        if (resolved === path || stack.includes(resolved)) {
          diagnostics.push({ record: path, from: inc.from, to: inc.to, severity: "error", message: `Embedding ${resolved} here would include it inside itself.`, copy: { code: "embed-cycle", values: [resolved] } });
          return null;
        }
        return resolved;
      });
      includeTargets.set(path, targets);
      targets.forEach((t, i) => {
        const inc = tr.includes[i];
        if (t && inc) visit(t, [...stack, path], { host: path, from: inc.from, to: inc.to });
      });
    };
    visit(input.main, []);

    for (const [path, tr] of translated) for (const d of tr.diagnostics) diagnostics.push({ record: recordOf(path), ...d });
    // Conditional content (`when-meta`) is in or out by the manuscript's settings.
    const metaHolds = (key: string) => metaTruthy(meta.options, key);
    const conditionHolds = (tr: TranslatedRecord, index: number | undefined) => {
      if (index === undefined) return true;
      const ref = tr.metas[index];
      return ref?.use === "condition" ? conditionalVisibility(ref.attrs, "typst", metaHolds) === true : true;
    };
    const labels = new Set<string>();
    const targets = new Map<string, LabelTarget>();
    for (const [path, tr] of translated) {
      for (const target of tr.targets) {
        if (!conditionHolds(tr, target.condition)) continue;
        const label = target.label;
        if (labels.has(label)) diagnostics.push({ record: recordOf(path), from: 0, to: 0, severity: "warning", message: `The label ${label} is used more than once.`, copy: { code: "label-duplicate", values: [label] } });
        labels.add(label);
        targets.set(label, target);
      }
    }
    // @fig-x, and @Fig-x for a capitalised name.
    const resolveRef = (key: string): { target: LabelTarget; capital: boolean } | undefined => {
      const exact = targets.get(key);
      if (exact) return { target: exact, capital: false };
      const lower = key.replace(/^\p{Lu}/u, (c) => c.toLowerCase());
      const capitalised = lower !== key ? targets.get(lower) : undefined;
      return capitalised ? { target: capitalised, capital: true } : undefined;
    };
    // A book layout's level-1 headings are chapters ("Chapter 2"), as in a Quarto book.
    const chapterNames = meta.template === "thesis";
    const refText = (item: CiteItem): string => {
      const resolved = resolveRef(item.key) as { target: LabelTarget; capital: boolean };
      const { target, capital } = resolved;
      const label = `<${typstLabel(target.label)}>`;
      const name = (s: string) => `[${escapeMarkup(capital ? capitalize(s) : s)}]`;
      // A prefix stands in for the name, and -@ drops it, as in Quarto.
      const fixed = item.prefix ? `[${looseEscape(item.prefix)}]` : item.suppressAuthor ? "[]" : undefined;
      const supplement = fixed ?? name(kindPrefix(target.kind, meta.lang, meta.crossref));
      const call = target.kind === "sec"
        ? `#writer-sec-ref(${label}, supplement: ${supplement}${!fixed && chapterNames ? `, chapter: ${name(quartoTerm("crossref-ch-prefix", meta.lang))}, appendix: ${name(quartoTerm("crossref-apx-prefix", meta.lang))}` : ""});`
        : `#ref(${label}, supplement: ${supplement});`;
      return `${call}${item.suffix ? looseEscape(item.suffix) : ""}`;
    };

    // Citations: walk every record's events in document order.
    const cp = renderTypst ? this.engine(input, meta, library) : undefined;
    const plans = new Map<string, Plan[]>();
    const requests: CitationRequest[] = [];
    let note = 0;
    let inFootnote: number | null = null;
    const seen = new Set<string>();
    for (const path of files) {
      const tr = translated.get(path) as TranslatedRecord;
      const plan: Plan[] = [];
      plans.set(path, plan);
      for (const ev of tr.events) {
        if (ev.t === "fn-open") {
          note++;
          inFootnote = note;
          continue;
        }
        if (ev.t === "fn-close") {
          inFootnote = null;
          continue;
        }
        const cl = tr.clusters[ev.index];
        if (!cl) continue;
        const refs = cl.items.filter((i) => resolveRef(i.key));
        if (refs.length && refs.length === cl.items.length) {
          if (cp) plan[ev.index] = { kind: "text", text: cl.items.map(refText).join(", ") };
          continue;
        }
        for (const m of cl.items.filter((i) => !resolveRef(i.key) && !library.has(i.key))) {
          const looksLikeXref = refKindOf(m.key.replace(/^\p{Lu}/u, (c) => c.toLowerCase())) !== undefined;
          diagnostics.push({
            record: recordOf(path),
            from: cl.from,
            to: cl.to,
            severity: "error",
            message: looksLikeXref ? `Nothing is labelled ${m.key}.` : `No source in the library has the citekey ${m.key}.`,
            copy: { code: looksLikeXref ? "label-missing" : "citekey-missing", values: [m.key] },
            unknown: { kind: looksLikeXref ? "label" : "citekey", key: m.key },
            ...(looksLikeXref ? {} : { metadata: "library" as const }),
          });
        }
        const items = cl.items.filter((i) => library.has(i.key));
        if (!items.length || refs.length) {
          if (refs.length && items.length) {
            diagnostics.push({ record: recordOf(path), from: cl.from, to: cl.to, severity: "error", message: "A citation cannot mix cross-references and citekeys.", copy: { code: "citation-mixed" } });
          }
          if (cp) plan[ev.index] = { kind: "text", text: cl.items.map((i) => `#missing(${typstString(i.key)});`).join(", ") };
          continue;
        }
        if (!cp) continue;
        const inNote = inFootnote !== null;
        const footnote = cp.isNoteStyle && !inNote;
        if (footnote) note++;
        // Narrative @key: the author in the text, the rest with the author
        // suppressed. Inside a footnote of a note style Pandoc renders the full
        // citation inline instead.
        const narrative = !cl.bracketed && !(cp.isNoteStyle && inNote) ? items[0] : undefined;
        const first = narrative ? !seen.has(narrative.key) : undefined;
        for (const i of items) seen.add(i.key);
        requests.push({
          items: narrative ? [{ ...narrative, suppressAuthor: true }] : items,
          noteIndex: cp.isNoteStyle ? (inFootnote ?? note) : (inFootnote ?? 0),
        });
        plan[ev.index] = {
          kind: "cite",
          request: requests.length - 1,
          footnote,
          inNote: cp.isNoteStyle && inNote,
          bracketed: cl.bracketed,
          keys: items.map((i) => i.key),
          from: cl.from,
          ...(narrative ? { narrative } : {}),
          ...(first !== undefined ? { first } : {}),
        };
      }
    }
    // Images: resolve against the collection's files.
    const assets = new Set<string>(needs);
    if (meta.customTemplate) assets.add(meta.template);
    const imageExpression = (path: string, index: number): string => {
      const ref = (translated.get(path) as TranslatedRecord).images[index];
      if (!ref) return "none";
      const remote = /^[a-z]+:\/\//i.test(ref.target);
      const occurrence = linkOccurrence(ref.target, ref.wikilink);
      const target = remote ? null : links.target(path, occurrence);
      const resolved = target?.kind === "file" ? target.path : null;
      if (!remote && !links.answered(path, occurrence)) return `missing-image(${typstString(ref.target)})`;
      if (!resolved || !IMAGE_EXTENSION.test(resolved)) {
        diagnostics.push({
          record: recordOf(path),
          from: ref.from,
          to: ref.to,
          severity: "error",
          ...(remote ? {} : { metadata: "index" as const }),
          message: remote ? `Images must be files in the collection (${ref.target}).` : missingImageMessage(ref.target),
          copy: { code: remote ? "image-remote" : "image-missing", values: [ref.target] },
        });
        return `missing-image(${typstString(ref.target)})`;
      }
      if (target?.fromRoot) {
        const rooted = `/${ref.target}`;
        diagnostics.push({
          record: recordOf(path),
          from: ref.from,
          to: ref.to,
          severity: "warning",
          message: rootedImageMessage(ref.target, rooted),
          copy: { code: "image-root-relative", values: [ref.target, rooted] },
          rewrite: { text: ref.target, replacement: rooted },
        });
      }
      assets.add(resolved);
      return `image(${typstString(`/${resolved}`)}${ref.width ? `, width: ${ref.width}` : ""})`;
    };

    if (!cp) {
      for (const [path, tr] of translated) {
        if (!tr.images.length) continue;
        for (const token of tr.typst.matchAll(PLACEHOLDERS)) {
          if (token[1] === PLACEHOLDER.image[0]) imageExpression(path, Number(token[2]));
        }
      }
      return { meta, order, unloaded: [...unloaded], unanswered: links.pending, assets: [...assets], diagnostics };
    }

    const uncited = meta.nocite.includes("*") ? [...library.keys()] : meta.nocite.filter((k) => library.has(k));
    const result = cp.process(requests, { uncited });

    // Author-only forms depend on the processed manuscript and CSL position.
    // Debug citations and marked Typst share them for this assembly.
    const firstAuthors = new Map<string, string>();
    const subsequentAuthors = new Map<string, string>();
    // `marked` puts source markers in a generated note, so a click on it in the preview finds its sources.
    const render = (p: Plan | undefined, marked = false): Rendered => {
      if (!p) return { text: "" };
      if (p.kind === "text") return { text: p.text };
      const note = (body: string) => (marked ? `${noteMarker(p.keys, p.from)}${body}${END_MARKER}` : body);
      let s = result.strings[p.request] ?? "";
      // Inside a note the surrounding sentence supplies punctuation.
      if (p.inNote) s = s.replace(/\.$/, "");
      if (p.narrative) {
        const authors = p.first ? firstAuthors : subsequentAuthors;
        const key = p.narrative.key;
        let author = authors.get(key);
        if (author === undefined) {
          author = cp.authorOnly(key, p.first ?? false);
          authors.set(key, author);
        }
        if (cp.isNoteStyle) return { text: `${author}#footnote[${note(s)}];` };
        return { text: author ? `${author} ${s}` : s };
      }
      if (p.inNote && p.bracketed) return { text: `(${s})` };
      if (p.footnote) return { text: `#footnote[${note(s.replace(/^[a-z]/, (c) => c.toUpperCase()))}];`, note: true };
      return { text: s };
    };

    const sources = new Map<string, string>();
    const maps = new Map<string, SourceMap>();
    const rawBlocks = new Map<string, (readonly [number, number, number])[]>();
    const debugCitations: string[] = [];
    for (const path of files) {
      const tr = translated.get(path) as TranslatedRecord;
      const plan = plans.get(path) ?? [];
      for (const p of plan) if (p?.kind === "cite") debugCitations.push(render(p).text);
      const targets = includeTargets.get(path) ?? [];
      const substituted = substitute(tr, {
        meta: (i) => {
          const ref = tr.metas[i];
          if (!ref) return "";
          if (ref.use === "condition") return String(conditionHolds(tr, i));
          const value = metaValue(meta.options, ref.key);
          if (value === undefined) {
            diagnostics.push({ record: recordOf(path), from: ref.from, to: ref.to, severity: "warning", message: `The manuscript has no setting ${ref.key}.`, copy: { code: "meta-missing", values: [ref.key] } });
            return `#missing(${typstString(`meta:${ref.key}`)});`;
          }
          return translateInline(metaText(value));
        },
        cluster: (i) => render(plan[i], true),
        image: (i) => imageExpression(path, i),
        include: (i) => {
          const t = targets[i];
          // An embedded record that is still loading is left out until it arrives.
          return t && input.records.has(t) ? `#include ${typstString(typstPathFor(t))}` : "";
        },
      });
      const bound = bindRecordPath(substituted, recordOf(path));
      sources.set(typstPathFor(path), bound.text);
      maps.set(typstPathFor(path), { record: recordOf(path), anchors: bound.anchors });
      rawBlocks.set(
        typstPathFor(path),
        tr.rawBlocks.map((b) => [bound.shift(b.typstFrom), bound.shift(b.typstTo), b.from] as const),
      );
    }
    const main = this.renderMain(input.main, meta, result.bibliography, {
      ...(input.texts ? { texts: input.texts } : {}),
      refs: [...files].some((f) => translated.get(f)?.refs),
    });
    if (main.problem) diagnostics.push({ record: input.main, from: 0, to: 0, severity: "error", field: "template", message: `The layout could not be read: ${main.problem}`, copy: { code: "layout-template-error", values: [main.problem] } });
    sources.set(MAIN, main.text);

    return {
      meta,
      sources,
      maps,
      order,
      unloaded: [...unloaded],
      unanswered: links.pending,
      assets: [...assets],
      mainFields: new Map(main.fields),
      rawBlocks,
      diagnostics,
      labels,
      citations: { mode: result.mode, ms: result.ms, clusters: requests.length },
      debug: {
        citations: debugCitations,
        bibliography: result.bibliography.entries.map((e) => ({ key: e.key, text: (e.label ? `${e.label} ` : "") + e.body })),
      },
    };
  }
}

/** Opens a generated note's source marker (its keys, and the record and body offset of its citation); END_MARKER closes it. */
const noteMarker = (keys: readonly string[], from: number) => `#metadata(("note", md-file, ${from}, (${keys.map(typstString).join(", ")},)))<md-ref>`;

function looseEscape(s: string): string {
  return s.replace(/[\\#*_`$@<>[\]~]/g, "\\$&");
}

interface Substitutions {
  meta(index: number): string;
  cluster(index: number): Rendered;
  image(index: number): string;
  include(index: number): string;
}

const PLACEHOLDERS = new RegExp(
  `(${Object.values(PLACEHOLDER).map((p) => p[0]).join("|")})(\\d+)[${Object.values(PLACEHOLDER).map((p) => p[1]).join("")}]`,
  "g",
);

/** Replaces placeholders; returns the text and a function mapping old offsets to new ones. */
function substitute(tr: TranslatedRecord, subs: Substitutions): { text: string; anchors: number[]; shift: (offset: number) => number } {
  const src = tr.typst;
  const parts: string[] = [];
  const shifts: [number, number][] = []; // [old offset, cumulative delta from there on]
  let last = 0;
  let delta = 0;
  PLACEHOLDERS.lastIndex = 0;
  for (let m = PLACEHOLDERS.exec(src); m; m = PLACEHOLDERS.exec(src)) {
    let before = src.slice(last, m.index);
    const index = Number(m[2]);
    let end = m.index + m[0].length;
    let text: string;
    if (m[1] === PLACEHOLDER.cluster[0]) {
      const r = subs.cluster(index);
      text = r.text;
      if (r.note) {
        const trimmed = before.replace(/[ \t]+$/, "");
        delta -= before.length - trimmed.length;
        before = trimmed;
        const punct = /^[.,;:!?]+/.exec(src.slice(end));
        if (punct) {
          text = punct[0] + text;
          end += punct[0].length;
          delta -= punct[0].length;
        }
      }
    } else if (m[1] === PLACEHOLDER.image[0]) text = subs.image(index);
    else if (m[1] === PLACEHOLDER.meta[0]) text = subs.meta(index);
    else text = subs.include(index);
    parts.push(before, text);
    delta += text.length - m[0].length;
    shifts.push([end, delta]);
    last = end;
    PLACEHOLDERS.lastIndex = end;
  }
  parts.push(src.slice(last));
  // Translation anchors and placeholder ends are both in source order.
  let nextShift = 0;
  let adjustment = 0;
  const anchors = [...tr.anchors];
  for (let i = 0; i < anchors.length; i += 2) {
    const offset = anchors[i]!;
    while (nextShift < shifts.length && shifts[nextShift]![0] <= offset) {
      adjustment = shifts[nextShift++]![1];
    }
    anchors[i] = offset + adjustment;
  }
  const shift = (offset: number) => {
    let low = 0, high = shifts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (shifts[middle]![0] <= offset) low = middle + 1;
      else high = middle;
    }
    return offset + (shifts[low - 1]?.[1] ?? 0);
  };
  return { text: parts.join(""), anchors, shift };
}

/** Binds `md-file` (used by source markers) right after the import header. */
function bindRecordPath(r: { text: string; anchors: number[]; shift: (o: number) => number }, record: string) {
  const line = `#let md-file = ${typstString(record)}\n`;
  const at = HEADER.length;
  for (let i = 0; i < r.anchors.length; i += 2) {
    if (r.anchors[i]! >= at) r.anchors[i]! += line.length;
  }
  const shift = (o: number) => {
    const s = r.shift(o);
    return s >= at ? s + line.length : s;
  };
  return { text: r.text.slice(0, at) + line + r.text.slice(at), anchors: r.anchors, shift };
}

/** Maps an offset in a generated Typst file back to a body offset in its record. */
export function mapToRecord(map: SourceMap, typstOffset: number): number {
  const a = map.anchors;
  let lo = 0;
  let hi = a.length / 2 - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((a[mid * 2] ?? 0) <= typstOffset) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (best < 0) return 0;
  const start = a[best * 2] ?? 0;
  const src = a[best * 2 + 1] ?? 0;
  const nextSrc = best * 2 + 3 < a.length ? (a[best * 2 + 3] ?? Infinity) : Infinity;
  // Escaping makes Typst runs slightly longer; never run past the next anchor.
  return Math.min(src + (typstOffset - start), Math.max(src, nextSrc - 1));
}

/** Converts a Typst "line:col" diagnostic position to an offset in the source. */
export function typstPositionToOffset(source: string, line: number, column: number): number {
  let offset = 0;
  let current = 1;
  for (let i = 0; i < source.length && current < line; i++) {
    if (source[i] === "\n") current++;
    offset = i + 1;
  }
  return offset + Math.max(0, column - 1);
}
