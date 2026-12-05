// Imports a Quarto project as Writer records: the document (or a book's
// chapter list) becomes a manuscript, each `.qmd` file it includes a record
// it embeds, and the project's settings its frontmatter. Images,
// bibliography files and extensions stay files, at the same paths relative
// to the manuscript, so links and settings keep working.
//
// Writer runs no code: code cells come across as they are and show as code.
import type { SyntaxNode } from "@lezer/common";
import { parse as parseYaml } from "yaml";

import type { DiagnosticCopy } from "./diagnostics.js";
import { exportMarkdownParser } from "./export-markdown.js";
import { BUNDLED_LAYOUTS } from "./bundled-layouts.js";
import { formatLayoutName } from "./layouts.js";
import { mergeOptions } from "./meta.js";
import { dirname, joinPath, resolveLinkTarget, splitFrontmatter } from "./records.js";

export interface QuartoImportInput {
  /** Every file in the project, by project path (a single top-level folder is removed). */
  readonly paths: Iterable<string>;
  /** The project's YAML settings, Markdown documents and citation styles as text. */
  readonly texts: ReadonlyMap<string, string>;
  /** The collection folder the project goes into ("manuscripts/my-paper"). */
  readonly folder: string;
  /** Bundled citation styles by id: a `.csl` file identical to one is replaced by its id. */
  readonly styles?: ReadonlyMap<string, string>;
  readonly formatProblem?: (message: string, copy?: DiagnosticCopy) => string;
}

export interface ImportedRecord {
  /** Collection path. */
  readonly path: string;
  readonly body: string;
}

export interface QuartoImport {
  readonly manuscript: ImportedRecord & { readonly frontmatter: Record<string, unknown> };
  /** Records the manuscript embeds, in reading order. */
  readonly records: readonly ImportedRecord[];
  /** Project path → collection path, for the files to copy alongside. */
  readonly files: ReadonlyMap<string, string>;
  readonly problems: readonly string[];
}

/** Build output, caches and tooling that never belong in a collection. */
const SKIPPED = /(?:^|\/)(?:\.quarto|_book|_site|_freeze|_manuscript|\.git|\.Rproj\.user|renv|__pycache__|node_modules|\.venv|\.ipynb_checkpoints)(?:\/|$)|(?:^|\/)[^/]+_files\/|(?:^|\/)\.DS_Store$/;
/** Settings that only mean something to Quarto's build. */
/** A book's own settings that describe the document (the rest are for its website). */
const BOOK_KEYS = new Set(["title", "subtitle", "author", "date", "date-format", "abstract", "keywords", "lang"]);
/** Drops the font folders of Writer's bundled layouts from `font-paths`, which a project Writer exported names. */
function dropBundledFontPaths(frontmatter: Record<string, unknown>): void {
  const paths = frontmatter["font-paths"];
  if (paths === undefined) return;
  const kept = (Array.isArray(paths) ? paths : [paths]).filter((p) => {
    const layout = typeof p === "string" ? /^_extensions\/writer-([^/]+)\/fonts\/?$/.exec(p)?.[1] : undefined;
    return !(layout && layout in BUNDLED_LAYOUTS);
  });
  if (kept.length) frontmatter["font-paths"] = kept;
  else delete frontmatter["font-paths"];
}

const BUILD_KEYS = new Set(["project", "book", "website", "manuscript", "execute", "jupyter", "engine", "knitr", "freeze", "citeproc", "link-citations", "filters", "resources", "render"]);

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const yamlMap = (text: string | undefined): Record<string, unknown> => {
  if (text === undefined) return {};
  try {
    const parsed: unknown = parseYaml(text);
    return isMap(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

/** Removes a single top-level folder that holds the whole project (as a zip usually has). */
export function projectRoot(paths: Iterable<string>): string {
  const all = [...paths].filter((p) => !/(?:^|\/)(?:__MACOSX|\.DS_Store)(?:\/|$)/.test(p));
  const first = all[0]?.split("/")[0];
  return first && all.every((p) => p.startsWith(`${first}/`)) && !all.some((p) => p === "_quarto.yml") ? first : "";
}

export function importQuartoProject(input: QuartoImportInput): QuartoImport {
  const problem = input.formatProblem ?? ((message: string) => message);
  const problems: string[] = [];
  const allPaths = [...input.paths].filter((p) => !SKIPPED.test(p) && !/(?:^|\/)__MACOSX\//.test(p));
  const root = projectRoot(allPaths);
  const strip = (p: string) => (root ? p.slice(root.length + 1) : p);
  const paths = allPaths.map(strip).filter(Boolean);
  const text = (p: string) => input.texts.get(root ? `${root}/${p}` : p);
  const documents = paths.filter((p) => /\.(?:qmd|md)$/i.test(p) && !/(?:^|\/)README\.md$/i.test(p));
  const project = yamlMap(text("_quarto.yml") ?? text("_quarto.yaml"));
  const projectMeta = mergeOptions(project, yamlMap(text("_metadata.yml") ?? text("_metadata.yaml")));
  const projectInfo = isMap(project["project"]) ? project["project"] : {};
  const book = projectInfo["type"] === "book" && isMap(project["book"]) ? project["book"] : undefined;

  // Each .qmd becomes a record at the same place in the folder, without the
  // leading underscore Quarto uses for files that are only included.
  const recordPath = new Map<string, string>();
  const taken = new Set<string>();
  for (const p of documents) {
    const dir = dirname(p);
    const base = p.slice(dir ? dir.length + 1 : 0).replace(/\.(?:qmd|md)$/i, "");
    let name = base.replace(/^_+(?=[^_])/, "");
    if (documents.some((other) => other !== p && dirname(other) === dir && other.slice(dir ? dir.length + 1 : 0).replace(/\.(?:qmd|md)$/i, "") === name)) name = base;
    let path = joinPath(input.folder, joinPath(dir, `${name}.md`));
    for (let n = 2; taken.has(path); n++) path = joinPath(input.folder, joinPath(dir, `${name}-${n}.md`));
    taken.add(path);
    recordPath.set(p, path);
  }
  const candidates = new Set(recordPath.values());
  const files = new Map<string, string>();
  for (const p of paths) {
    if (recordPath.has(p) || /^_quarto\.ya?ml$|^_metadata\.ya?ml$/.test(p)) continue;
    // Writer's own layouts are bundled; a project it exported carries copies.
    const writerLayout = /^_extensions\/writer-([^/]+)\//.exec(p)?.[1];
    if (writerLayout && writerLayout in BUNDLED_LAYOUTS) continue;
    if (/\.(?:pdf|html|docx|tex|typ)$/i.test(p) && documents.some((d) => d.replace(/\.(?:qmd|md)$/i, "") === p.replace(/\.[a-z]+$/i, ""))) continue;
    files.set(root ? `${root}/${p}` : p, joinPath(input.folder, p));
  }

  const records: ImportedRecord[] = [];
  const converted = new Set<string>();
  /** Converts a .qmd file (once) and returns its record path. */
  const convert = (p: string, stack: readonly string[]): string | undefined => {
    const target = recordPath.get(p);
    if (!target) return undefined;
    if (converted.has(p) || stack.includes(p)) return target;
    converted.add(p);
    const { body } = splitFrontmatter(text(p) ?? "");
    // In reading order: the record before the ones it includes.
    const index = records.push({ path: target, body: "" }) - 1;
    records[index] = { path: target, body: convertBody(body, p, [...stack, p]) };
    return target;
  };
  /** A link to `target` written in the record at `from`. */
  const linkTo = (target: string, from: string) => {
    const relative = relativePath(dirname(from), target).replace(/\.md$/i, "");
    return resolveLinkTarget(relative, from, candidates) === target ? relative : target.replace(/\.md$/i, "");
  };
  const convertBody = (body: string, from: string, stack: readonly string[]): string => {
    const self = recordPath.get(from) ?? joinPath(input.folder, from);
    const edits: { from: number; to: number; text: string }[] = [];
    const tree = exportMarkdownParser.parse(body);
    // Includes alone on their line, outside code.
    let fence: string | undefined;
    let offset = 0;
    for (const line of body.split("\n")) {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker && (!fence || marker.startsWith(fence))) fence = fence ? undefined : marker;
      const m = fence ? null : /^\s*\{\{<\s*include\s+("?)([^">]+?)\1\s*>\}\}\s*$/.exec(line);
      if (m?.[2]) {
        const included = m[2].startsWith("/") ? m[2].slice(1) : joinPath(dirname(from), m[2]);
        const record = convert(included, stack);
        if (record) edits.push({ from: offset, to: offset + line.length, text: `![[${linkTo(record, self)}]]` });
        else problems.push(problem(`${from}: {{< include ${m[2]} >}} names no file in the project; it was left as it is.`, { code: "import-include-missing", values: [from, m[2]] }));
      }
      offset += line.length + 1;
    }
    const visit = (node: SyntaxNode) => {
      if (node.name === "Link") {
        const source = body.slice(node.from, node.to);
        const m = /^\[([^\]]*)\]\(([^)\s#]+\.(?:qmd|md))(#[^)\s]*)?\)$/.exec(source);
        const target = m?.[2] && !/^[a-z]+:/i.test(m[2]) ? joinPath(dirname(from), m[2]) : undefined;
        const record = target !== undefined ? convert(target, stack) : undefined;
        if (m && record) edits.push({ from: node.from, to: node.to, text: `[[${linkTo(record, self)}${m[3] ?? ""}|${m[1]}]]` });
        return;
      }
      for (let c = node.firstChild; c; c = c.nextSibling) visit(c);
    };
    visit(tree.topNode);
    let out = body;
    for (const e of edits.sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.text + out.slice(e.to);
    return out;
  };

  // The manuscript: a book's chapter list, or the project's document.
  let frontmatter: Record<string, unknown>;
  let mainBody: string;
  let mainPath: string;
  if (book) {
    const chapters = chapterList(book["chapters"], problems, problem);
    const appendices = chapterList(book["appendices"], problems, problem);
    const embeds: string[] = [];
    const add = (file: string, appendix: boolean) => {
      const p = file.replace(/^\//, "");
      if (!recordPath.has(p)) {
        problems.push(problem(`The book lists ${file}, which is not in the project.`, { code: "import-chapter-missing", values: [file] }));
        return;
      }
      // Writer's export opens a book with an empty preface when there is no other.
      if (/^#\s+Preface\s+\{\.unnumbered\}\s*$/.test(splitFrontmatter(text(p) ?? "").body.trim())) return;
      const target = convert(p, []);
      if (!target) return;
      if (appendix && !embeds.some((e) => e.startsWith("appendix:"))) markAppendix(records, target);
      embeds.push(`${appendix ? "appendix:" : ""}${target}`);
    };
    for (const c of chapters) add(c, false);
    for (const c of appendices) add(c, true);
    const bookSettings = Object.fromEntries(Object.entries(book).filter(([key]) => BOOK_KEYS.has(key)));
    frontmatter = mergeOptions(settings(projectMeta), bookSettings);
    dropBundledFontPaths(frontmatter);
    if (!formatLayoutName(frontmatter["format"])) frontmatter["template"] = "thesis";
    const title = typeof frontmatter["title"] === "string" ? frontmatter["title"] : "book";
    mainPath = joinPath(input.folder, `${slug(title) || "book"}.md`);
    for (let n = 2; candidates.has(mainPath); n++) mainPath = joinPath(input.folder, `${slug(title) || "book"}-${n}.md`);
    mainBody = embeds.map((e) => `![[${linkTo(e.replace(/^appendix:/, ""), mainPath)}]]`).join("\n\n") + (embeds.length ? "\n" : "");
  } else {
    const render = Array.isArray(projectInfo["render"]) ? projectInfo["render"].filter((r): r is string => typeof r === "string" && recordPath.has(r)) : [];
    const roots = documents.filter((d) => !d.includes("/") && !/^_/.test(d.split("/").pop() ?? ""));
    const main = render[0] ?? (roots.length === 1 ? roots[0] : roots.find((d) => /^index\.(?:qmd|md)$/i.test(d)) ?? roots.find((d) => d.endsWith(".qmd")) ?? roots[0]);
    if (!main) throw new QuartoImportError("The project has no .qmd document to import.");
    const others = roots.filter((d) => d !== main);
    const { body, frontmatter: own } = splitFrontmatter(text(main) ?? "");
    frontmatter = mergeOptions(settings(projectMeta), own);
    for (const key of BUILD_KEYS) delete frontmatter[key];
    dropBundledFontPaths(frontmatter);
    mainPath = recordPath.get(main) ?? joinPath(input.folder, "manuscript.md");
    converted.add(main);
    mainBody = convertBody(body, main, [main]);
    // Documents the manuscript neither includes nor links to.
    const unused = others.filter((d) => !converted.has(d));
    if (unused.length) problems.push(problem(`Only ${main} was imported as the manuscript; ${unused.join(", ")} became records it does not embed.`, { code: "import-other-documents", values: [main, unused.join(", ")] }));
  }
  // Remaining documents (not included anywhere) still come across as records.
  for (const p of documents) if (!converted.has(p) && recordPath.get(p) !== mainPath) convert(p, []);

  // A style identical to a bundled one is named by its id.
  const csl = frontmatter["csl"];
  if (typeof csl === "string" && /\.csl$/i.test(csl)) {
    const xml = text(csl.replace(/^\//, ""));
    const id = xml !== undefined ? [...(input.styles ?? new Map<string, string>())].find(([, bundled]) => bundled === xml)?.[0] : undefined;
    if (id) {
      frontmatter["csl"] = id;
      files.delete(root ? `${root}/${csl.replace(/^\//, "")}` : csl.replace(/^\//, ""));
    }
  }
  if (typeof frontmatter["title"] !== "string" || !frontmatter["title"].trim()) frontmatter["title"] = titleOf(mainBody) ?? input.folder.split("/").pop() ?? "Imported";
  if (frontmatter["code-fold"] !== undefined || /```\{[a-z]+/.test([mainBody, ...records.map((r) => r.body)].join("\n"))) {
    problems.push(problem("Writer does not run code: code cells show their code, and their output is a placeholder.", { code: "import-code-cells" }));
  }
  return {
    manuscript: { path: mainPath, body: mainBody, frontmatter },
    records: records.filter((r) => r.path !== mainPath),
    files,
    problems,
  };
}

export class QuartoImportError extends Error {}

/** Project-level settings a manuscript keeps. */
function settings(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) if (!BUILD_KEYS.has(key)) out[key] = value;
  return out;
}

/** A book's chapter list, flattened: Writer has no parts. */
function chapterList(value: unknown, problems: string[], problem: (message: string, copy?: DiagnosticCopy) => string): string[] {
  const out: string[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (typeof item === "string") out.push(item);
    else if (isMap(item)) {
      if (typeof item["part"] === "string" && !problems.some((p) => p.includes("parts"))) {
        problems.push(problem("Writer has no book parts; their chapters were kept in order.", { code: "import-book-parts" }));
      }
      if (typeof item["part"] === "string" && /\.(?:qmd|md)$/i.test(item["part"])) out.push(item["part"]);
      out.push(...chapterList(item["chapters"], problems, problem));
    }
  }
  return out;
}

/** Marks the first heading of a book's first appendix with `.appendix`, as Writer marks appendices. */
function markAppendix(records: ImportedRecord[], path: string) {
  const i = records.findIndex((r) => r.path === path);
  const record = records[i];
  if (!record) return;
  const body = record.body.replace(/^(#[ \t]+.*?)(?:[ \t]*\{([^}]*)\})?[ \t]*$/m, (_, heading: string, attrs?: string) =>
    attrs?.split(/\s+/).includes(".appendix") ? `${heading} {${attrs}}` : `${heading} {${[attrs?.trim(), ".appendix"].filter(Boolean).join(" ")}}`);
  records[i] = { ...record, body };
}

function relativePath(fromDir: string, to: string): string {
  const a = fromDir ? fromDir.split("/") : [];
  const b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const titleOf = (body: string) => /^#\s+(.+?)(?:\s*\{[^}]*\})?\s*$/m.exec(body)?.[1]?.trim();
