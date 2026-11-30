// What the Sources panel shows of a source beyond its title, and how it
// searches the highlights and notes made on sources in Reader.
import type { LibraryEntry, SourceAnnotation } from "../backend/types.js";

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");

interface Name { readonly family?: string; readonly given?: string; readonly literal?: string }

/** Everyone a source is by, in full: "Charles Darwin" or "Ada Stone, Ben Reed". Editors when it has no authors. */
export function sourceNames(entry: LibraryEntry): string {
  const list = (entry.item["author"] ?? entry.item["editor"]) as Name[] | undefined;
  if (!Array.isArray(list)) return "";
  return list.map((name) => name.literal ?? [name.given, name.family].filter(Boolean).join(" ")).filter(Boolean).join(", ");
}

/**
 * Where a source was published, as far as its record says: the journal or
 * book it is in with volume, issue and pages, then publisher and place.
 * "Geological Magazine 12(3), 45–67" or "John Murray, London".
 */
export function sourceImprint(entry: LibraryEntry): string {
  const item = entry.item;
  const container = text(item["container-title"]);
  const volume = text(item["volume"]), issue = text(item["issue"]), pages = text(item["page"]);
  const numbering = `${volume}${issue ? `(${issue})` : ""}`;
  const within = container ? [[container, numbering].filter(Boolean).join(" "), pages].filter(Boolean).join(", ") : "";
  const publisher = [text(item["publisher"]), text(item["publisher-place"]) || text(item["event-place"])].filter(Boolean).join(", ");
  return [within, publisher].filter(Boolean).join(" · ");
}

export interface HighlightHit {
  readonly entry: LibraryEntry;
  readonly annotation: SourceAnnotation;
}

/** The words of a query, folded as the highlights are for matching. */
export const queryWords = (query: string): string[] => fold(query).split(/\s+/).filter(Boolean);

/**
 * Highlights and notes that contain every word of the query, in the order of
 * `entries` and then as Reader lists them: every match on a source, not only
 * its first.
 */
export function searchHighlights(entries: readonly LibraryEntry[], loaded: ReadonlyMap<string, readonly SourceAnnotation[]>, query: string, limit = 60): HighlightHit[] {
  const words = queryWords(query);
  if (!words.length) return [];
  const hits: HighlightHit[] = [];
  for (const entry of entries) {
    for (const annotation of loaded.get(entry.path) ?? []) {
      const haystack = fold(`${annotation.quote ?? ""} ${annotation.note}`);
      if (!words.every((word) => haystack.includes(word))) continue;
      hits.push({ entry, annotation });
      if (hits.length >= limit) return hits;
    }
  }
  return hits;
}

export interface SnippetPart {
  readonly text: string;
  /** A word of the query, to set apart. */
  readonly match: boolean;
}

/**
 * A passage cut to about `length` characters around the first word of the
 * query in it, with the query's words marked. A passage that holds none of
 * them is cut from its start.
 */
export function snippet(passage: string, words: readonly string[], length = 150): SnippetPart[] {
  const flat = passage.replace(/\s+/g, " ").trim();
  // Folding can change a string's length (ligatures, decomposed letters); positions are then unreliable.
  const folded = fold(flat);
  const marks: [number, number][] = [];
  if (folded.length === flat.length) {
    for (const word of words) {
      if (!word) continue;
      for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) marks.push([at, at + word.length]);
    }
    marks.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  }
  let from = 0;
  const first = marks[0]?.[0] ?? 0;
  if (flat.length > length && first > length / 3) {
    from = Math.max(0, first - Math.floor(length / 3));
    const space = flat.indexOf(" ", from);
    if (space >= 0 && space < first) from = space + 1;
  }
  let to = Math.min(flat.length, from + length);
  if (to < flat.length) { const space = flat.lastIndexOf(" ", to); if (space > from + length / 2) to = space; }
  const parts: SnippetPart[] = [];
  const push = (value: string, match: boolean) => { if (value) parts.push({ text: value, match }); };
  let at = from;
  if (from > 0) push("…", false);
  for (const [start, end] of marks) {
    if (end <= at || start >= to) continue;
    push(flat.slice(at, Math.max(at, start)), false);
    push(flat.slice(Math.max(at, start), Math.min(end, to)), true);
    at = Math.min(end, to);
  }
  push(flat.slice(at, to), false);
  if (to < flat.length) push("…", false);
  return parts;
}
