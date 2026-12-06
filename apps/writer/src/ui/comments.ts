// Which of the collection's comment threads belong to this manuscript, and
// where each is in its record's current text.
import type { CommentAnchor } from "@mdbase-dev/ui/comment-anchors";
import { commentThreads, locate, type CommentRecord, type CommentThread, type PlacedThread as SharedPlacedThread } from "@mdbase-dev/ui/comments";
import { fieldLinkOccurrence } from "@mdbase-writer/core/links";

/** A thread on one of the manuscript's records. */
export type PlacedThread = SharedPlacedThread & { readonly record: string };

/** A thread shows unless its first comment was withdrawn and nobody replied. */
const shown = (t: CommentThread) => !t.root.deletedAt || t.replies.some((r) => !r.deletedAt);

/**
 * The threads on the manuscript's records, in reading order: by record, then
 * whole-record threads, then by position, then detached threads.
 */
/** Where a comment's document link leads, as the collection answered (undefined until it has). */
export interface CommentLinks {
  /** Changes whenever an answer does. */
  readonly answers: unknown;
  record(from: string, occurrence: string): string | null | undefined;
}
const position = (p: PlacedThread) => p.at === "whole" ? -1 : p.at === null ? Number.MAX_SAFE_INTEGER : p.at.from;

/** Resolve membership only on metadata changes; anchor only changed manuscript bodies. */
export class ThreadPlacement {
  private comments: readonly CommentRecord[] | undefined;
  private answers: unknown;
  private readonly threads = new Map<string, CommentThread[]>();
  private readonly placed = new Map<string, { body: string; value: PlacedThread[] }>();
  private result: PlacedThread[] = [];

  place(comments: readonly CommentRecord[], order: readonly string[], bodies: (path: string) => string | undefined, links: CommentLinks): PlacedThread[] {
    if (comments !== this.comments || links.answers !== this.answers) {
      this.comments = comments;
      this.answers = links.answers;
      this.threads.clear();
      this.placed.clear();
      for (const thread of commentThreads(comments)) {
        if (!shown(thread)) continue;
        const record = links.record(thread.root.path, fieldLinkOccurrence(thread.root.document));
        if (!record) continue;
        let threads = this.threads.get(record);
        if (!threads) { threads = []; this.threads.set(record, threads); }
        threads.push(thread);
      }
    }
    const rank = new Map(order.map((path, i) => [path, i]));
    const result: PlacedThread[] = [];
    for (const record of rank.keys()) {
      const threads = this.threads.get(record);
      if (!threads) continue;
      const body = bodies(record);
      if (body === undefined) continue;
      let known = this.placed.get(record);
      if (known?.body !== body) {
        const previous = new Map(known?.value.map((p) => [p.thread, p]));
        const value = threads.map((thread): PlacedThread => {
          const at = thread.root.target ? locate(body, thread.root.target) : "whole";
          const old = previous.get(thread);
          return old && JSON.stringify(old.at) === JSON.stringify(at) ? old : { thread, record, at };
        }).sort((a, b) => position(a) - position(b));
        known = { body, value };
        this.placed.set(record, known);
      }
      result.push(...known.value);
    }
    result.sort((a, b) => rank.get(a.record)! - rank.get(b.record)!);
    if (result.length !== this.result.length || result.some((p, i) => p !== this.result[i])) this.result = result;
    return this.result;
  }
}

export function placeThreads(comments: readonly CommentRecord[], order: readonly string[], bodies: (path: string) => string | undefined, links: CommentLinks): PlacedThread[] {
  return new ThreadPlacement().place(comments, order, bodies, links);
}

/** The editor's anchors for a record: its open, placed threads. */
export function anchorsFor(placed: readonly PlacedThread[], record: string): CommentAnchor[] {
  return placed
    .filter((p) => p.record === record && p.at !== null && p.at !== "whole" && p.thread.root.status === "open" && p.thread.root.target)
    .map(({ thread: { root } }) => ({
      id: root.path,
      target: root.target!,
      ...(root.motivation === "editing" && root.suggestion ? { replacement: root.suggestion.replacement } : {}),
    }));
}
