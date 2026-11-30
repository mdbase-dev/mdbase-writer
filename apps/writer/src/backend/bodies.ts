// Lazy hydration on top of classified metadata. No discovery or watch ownership.
import type { JsonObject } from "@mdbase-dev/sdk";
import { annotationFromBody } from "@mdbase-writer/core/annotations";
import { commentFromRecord, type CommentRecord } from "@mdbase-dev/ui/comments";
import { CollectionCache } from "./cache.js";
import type { AnnotationMetadata, CollectionStore } from "./collection.js";
import { ok, type Result, type SourceAnnotation } from "./types.js";

export interface WriterBodyRow { readonly path: string; readonly types: readonly string[]; readonly contractFields: JsonObject; readonly body?: string }
type ReadSelected = (metadata: ReadonlyMap<string, { readonly type: string }>) => Promise<Result<WriterBodyRow[]>>;
/** The bodies of these annotations, by path. `everything` says the request is
 * for the whole collection's annotations, which a reader may fetch in pages. */
export type ReadAnnotationBodies = (wanted: ReadonlyMap<string, AnnotationMetadata>, everything: boolean) => Promise<Result<ReadonlyMap<string, string>>>;

/**
 * Bodies for one loaded snapshot of the collection. Its owner replaces it when
 * the collection changes, so what it has read stays good for as long as it lives.
 */
export class CollectionBodies {
  /** Parsed annotations by path; null for one with neither a quotation nor a note. */
  private readonly highlights = new Map<string, SourceAnnotation | null>();
  private readonly sources = new Map<string, CollectionCache<SourceAnnotation[]>>();
  private readonly everything = new CollectionCache<ReadonlyMap<string, SourceAnnotation[]>>();
  constructor(private readonly store: () => CollectionStore, private readonly read: ReadSelected, private readonly readAnnotations: ReadAnnotationBodies) {}

  /** Reads the bodies still missing, and nothing when there are none. */
  private async hydrate(wanted: ReadonlyMap<string, AnnotationMetadata>, everything: boolean): Promise<Result<void>> {
    const missing = new Map([...wanted].filter(([path]) => !this.highlights.has(path)));
    if (!missing.size) return ok(undefined);
    const bodies = await this.readAnnotations(missing, everything);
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
  async commentsForScope(scope?: readonly string[]): Promise<Result<CommentRecord[]>> {
    const store = this.store();
    const wanted = new Map([...store.commentScope(scope)].map((p) => [p, store.comments.get(p)!]));
    const bodies = await this.read(wanted);
    if (!bodies.ok) return bodies;
    return ok(bodies.value.flatMap((row) => {
      const comment = wanted.has(row.path) ? commentFromRecord(row.path, row.contractFields, row.body ?? "") : null;
      return comment ? [comment] : [];
    }));
  }
}
