import { labelTargets, referenceKeys, type LabelTarget } from "../editor/insight.js";
import { recordWordCount } from "../words.js";
import type { LibraryEntry } from "../backend/types.js";
import type { RecordView } from "../workspace/workspace.js";

function sameCounts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, count] of a) if (b.get(key) !== count) return false;
  return true;
}

function sameLabels(a: ReadonlyMap<string, LabelTarget>, b: ReadonlyMap<string, LabelTarget>): boolean {
  if (a.size !== b.size) return false;
  const previous = b.entries();
  for (const [key, label] of a) {
    const other = previous.next().value;
    if (!other || other[0] !== key) return false;
    const target = other[1];
    if (target !== label && (target.record !== label.record || target.offset !== label.offset || target.text !== label.text)) return false;
  }
  return true;
}
export class ManuscriptStats {
  private rows = new Map<string, { body: string; words: number; labels: Map<string, LabelTarget>; keys: string[] }>();
  private previous: { words: number; labels: Map<string, LabelTarget>; cited: Map<string, number> } | undefined;
  private library: readonly LibraryEntry[] | undefined;
  private keys = new Set<string>();
  private order: readonly string[] | undefined;
  derive(order: readonly string[], records: ReadonlyMap<string, RecordView>, library: readonly LibraryEntry[]) {
    let changed = this.library !== library || this.order !== order;
    if (this.library !== library) { this.library = library; this.keys = new Set(library.map((e) => e.key)); }
    this.order = order;
    for (const path of order) {
      const view = records.get(path);
      const body = view?.snapshot.state === "deleted" ? undefined : view?.snapshot.body;
      if (!view || body === undefined) { if (this.rows.delete(path)) changed = true; continue; }
      if (this.rows.get(path)?.body === body) continue;
      changed = true;
      this.rows.set(path, { body, words: recordWordCount(view), labels: new Map(labelTargets(path, body)), keys: referenceKeys(body) });
    }
    if (!changed && this.previous) return this.previous;
    const present = new Set(order);
    for (const path of this.rows.keys()) if (!present.has(path)) this.rows.delete(path);
    let words = 0;
    let labels = new Map<string, LabelTarget>(), cited = new Map<string, number>();
    for (const path of order) {
      const row = this.rows.get(path); if (!row) continue;
      words += row.words;
      for (const [key, target] of row.labels) if (!labels.has(key)) labels.set(key, target);
      for (const key of row.keys) if (this.keys.has(key)) cited.set(key, (cited.get(key) ?? 0) + 1);
    }
    if (this.previous && sameCounts(cited, this.previous.cited)) cited = this.previous.cited;
    if (this.previous && sameLabels(labels, this.previous.labels)) labels = this.previous.labels;
    return this.previous = { words, labels, cited };
  }
}
