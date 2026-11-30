// Lazy hydration on top of classified metadata. No discovery or watch ownership.
import { annotationFromBody } from "@mdbase-writer/core/annotations";
import { commentFromRecord, type CommentRecord } from "@mdbase-dev/ui/comments";
import { CollectionCache } from "./cache.js";
import type { AnnotationMetadata, CollectionStore, CommentMetadata } from "./collection.js";
import { ok, type Result, type SourceAnnotation } from "./types.js";

/** The bodies of these annotations or comments, by path, each read as the
 * type its metadata names. `everything` says the request is for all of the
 * collection's records of the kind, which a reader may fetch in pages. */
export type ReadBodies = (wanted: ReadonlyMap<string, { readonly type: string }>, everything: boolean) => Promise<Result<ReadonlyMap<string, string>>>;

/**
 * Bodies for one loaded snapshot of the collection. Its owner replaces it when
 * the collection changes, so what it has read stays good for as long as it lives.
 */
export class CollectionBodies {
  /** Parsed annotations by path; null for one with neither a quotation nor a note. */
  private readonly highlights = new Map<string, SourceAnnotation | null>();
  private readonly sources = new Map<string, CollectionCache<SourceAnnotation[]>>();
  private readonly everything = new CollectionCache<ReadonlyMap<string, SourceAnnotation[]>>();
  /** Parsed comments by path; null for a record that is not a usable comment. */
  private readonly comments = new Map<string, CommentRecord | null>();
  /** Comment reads take turns, so two that overlap read each body once. */
  private commentReads: Promise<unknown> = Promise.resolve();
  constructor(private readonly store: () => CollectionStore, private readonly read: ReadBodies) {}

  /** Reads the bodies still missing, and nothing when there are none. */
  private async hydrate(wanted: ReadonlyMap<string, AnnotationMetadata>, everything: boolean): Promise<Result<void>> {
    const missing = new Map([...wanted].filter(([path]) => !this.highlights.has(path)));
    if (!missing.size) return ok(undefined);
    const bodies = await this.read(missing, everything);
    if (!bodies.ok) return bodies;
    for (const [path, entry] of missing) {
      const body = bodies.value.get(path);
      if (body !== undefined) this.highlights.set(path, annotationFromBody(path, entry.source, entry.locator, body));
    }
    return ok(undefined);
  }
  private loaded(group: ReadonlyMap<string, AnnotationMetadata>): SourceAnnotation[] {
    return [...group.keys()].flatMap((path) => { const a = this.highlights.get(path); return a ? [a] : []; });
  }

  annotationsForSource(path: string): Promise<Result<SourceAnnotation[]>> {
    let cache = this.sources.get(path);
    if (!cache) this.sources.set(path, cache = new CollectionCache());
    return cache.load(async () => {
      const group = new Map(this.store().annotationsForSource(path));
      const read = await this.hydrate(group, false);
      return read.ok ? ok(this.loaded(group)) : read;
    });
  }
  /** Every annotated source's annotations, by the source's path. */
  allAnnotations(): Promise<Result<ReadonlyMap<string, SourceAnnotation[]>>> {
    return this.everything.load(async () => {
      const groups = [...this.store().annotationsBySource].map(([source, group]) => [source, new Map(group)] as const);
      const read = await this.hydrate(new Map(groups.flatMap(([, group]) => [...group])), true);
      if (!read.ok) return read;
      const all = new Map<string, SourceAnnotation[]>();
      for (const [source, group] of groups) {
        const annotations = this.loaded(group);
        if (annotations.length) all.set(source, annotations);
      }
      return ok(all);
    });
  }
  /**
   * A comment's fields were projected with the collection, so its body is all
   * that is read here, and only for a comment this snapshot has not read yet.
   */
  commentsForScope(scope?: readonly string[]): Promise<Result<CommentRecord[]>> {
    const store = this.store();
    const wanted = new Map([...store.commentScope(scope)].map((p) => [p, store.comments.get(p)!]));
    const read = this.commentReads.then(() => this.hydrateComments(wanted, !scope));
    this.commentReads = read.catch(() => undefined);
    return read.then((result) => result.ok
      ? ok([...wanted.keys()].flatMap((path) => { const comment = this.comments.get(path); return comment ? [comment] : []; }))
      : result);
  }
  private async hydrateComments(wanted: ReadonlyMap<string, CommentMetadata>, everything: boolean): Promise<Result<void>> {
    const missing = new Map([...wanted].filter(([path]) => !this.comments.has(path)));
    if (!missing.size) return ok(undefined);
    const bodies = await this.read(missing, everything);
    if (!bodies.ok) return bodies;
    for (const [path, entry] of missing) {
      const body = bodies.value.get(path);
      if (body !== undefined) this.comments.set(path, commentFromRecord(path, entry.projected, body));
    }
    return ok(undefined);
  }
}
