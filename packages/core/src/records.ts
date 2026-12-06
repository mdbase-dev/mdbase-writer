// Records as the writer sees them: a Markdown body plus frontmatter, and the
// links between them.
import { parse as parseYaml } from "yaml";

export type Frontmatter = Readonly<Record<string, unknown>>;

export interface WriterRecord {
  readonly path: string;
  /** Set on assembly inputs whose body is restricted to the quotation, or omitted. */
  readonly annotation?: "quotation" | "unavailable";
  readonly body: string;
  readonly frontmatter: Frontmatter;
}

/** Splits a Markdown file with optional YAML frontmatter (for fixtures and imports). */
export function splitFrontmatter(text: string): { body: string; frontmatter: Frontmatter; error?: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)(?<=\n)---(?:\r?\n|$)/.exec(text);
  if (!m) return { body: text, frontmatter: {} };
  const body = text.slice(m[0].length);
  try {
    const parsed: unknown = parseYaml((m[1] ?? "").replace(/\r?\n$/, ""));
    const frontmatter = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Frontmatter) : {};
    return { body, frontmatter };
  } catch (e) {
    return { body, frontmatter: {}, error: e instanceof Error ? e.message : String(e) };
  }
}

export const IMAGE_EXTENSION = /\.(png|jpe?g|gif|svg|webp)$/i;
/** Collection files read as text: styles, layouts and their manifests, and bibliographies. */
export const TEXT_FILE_EXTENSION = /\.(csl|typ|bib|bibtex|json|ya?ml)$/i;

/** Shared missing-image guidance for the preview and every export format. */
export function missingImageMessage(target: string): string {
  return `Image “${target}” is missing. Add it to the collection or correct its path.`;
}

/** An image link earlier Writer versions wrote from the collection root, without the leading `/`. */
export function rootedImageMessage(target: string, rooted: string): string {
  return `Image paths are read from the document’s folder, so other apps will not find “${target}”. Write “${rooted}” to name it from the collection root.`;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** Joins a relative link onto a directory, resolving `.` and `..`. */
export function joinPath(dir: string, rel: string): string {
  const parts = (rel.startsWith("/") ? rel.slice(1) : dir ? `${dir}/${rel}` : rel).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

/** Immutable collection-generation index. Null means the basename is ambiguous. */
export class PathIndex implements ReadonlySet<string> {
  private readonly paths: Set<string>;
  private basenames?: Map<string, string | null>;
  readonly [Symbol.toStringTag] = "PathIndex";

  constructor(paths: Iterable<string>) {
    this.paths = new Set(paths);
  }

  get size(): number { return this.paths.size; }
  has(path: string): boolean { return this.paths.has(path); }
  uniqueBasename(name: string): string | null {
    if (!this.basenames) {
      this.basenames = new Map();
      for (const path of this.paths) {
        const basename = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
        this.basenames.set(basename, this.basenames.has(basename) ? null : path);
      }
    }
    return this.basenames.get(name) ?? null;
  }
  entries() { return this.paths.entries(); }
  keys() { return this.paths.keys(); }
  values() { return this.paths.values(); }
  [Symbol.iterator]() { return this.paths[Symbol.iterator](); }
  forEach(callback: (value: string, key: string, set: ReadonlySet<string>) => void, thisArg?: unknown): void {
    for (const path of this.paths) callback.call(thisArg, path, path, this);
  }
}

const pathIndexes = new WeakMap<readonly string[], PathIndex>();
/** Share an index only for immutable collection-generation arrays. Never mutate the input. */
export function pathIndex(paths: readonly string[]): PathIndex {
  let index = pathIndexes.get(paths);
  if (!index) { index = new PathIndex(paths); pathIndexes.set(paths, index); }
  return index;
}
