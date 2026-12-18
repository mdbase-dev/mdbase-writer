// Collection semantics, independent of queries, watches and record sessions.
import type { JsonObject } from "@mdbase-dev/sdk";
import { ANNOTATION_TYPE, annotationLocator, annotationSourceLink } from "@mdbase-writer/core/annotations";
import { commentFromRecord, personKey, type CommentRecord } from "@mdbase-dev/ui/comments";
import { fieldLinkOccurrence, type LinkTarget } from "@mdbase-writer/core/links";
import { fail, libraryEntry, ok, type CollectionDelta, type CollectionIndex, type LibraryEntry, type ManuscriptSummary, type UnavailableType } from "./types.js";

/**
 * Writer's manuscript contract in every version Writer reads, newest first.
 * beta.3 adds Quarto's document options to beta.2's fields. Writer requires
 * beta.3 and writes the version the collection's manuscript type implements:
 * a type the collection kept from before beta.3 still implements beta.2.
 */
export const manuscriptContracts = [
  { id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.3" },
  { id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.2" },
] as const;
export const manuscriptContract = manuscriptContracts[0];
export const sourceContract = { id: "dev.mdbase.reader.source", version: "1.0.0-beta.1" } as const;
/**
 * Reader's annotation contract in every version Writer reads, newest first.
 * Writer uses only `source` and `locator`, which these versions define alike
 * (beta.2 only stopped requiring `document.file_id`). Reader moves a
 * collection's annotation type to its newest version, so a collection
 * implements whichever one its Reader last wrote.
 */
export const annotationContracts = [
  { id: "dev.mdbase.reader.annotation", version: "1.0.0-beta.2" },
  { id: "dev.mdbase.reader.annotation", version: "1.0.0-beta.1" },
] as const;
export const annotationContract = annotationContracts[0];
export const commentContract = { id: "mdbase.comment", version: "1.0.0" } as const;

const domains = {
  manuscript: { contract: manuscriptContract, note: true },
  source: { contract: sourceContract, note: false },
  annotation: { contract: annotationContract, note: false },
  comment: { contract: commentContract, note: false },
  person: { contract: { id: "mdbase.person", version: "2.0.0" }, note: false },
} as const;
export type Domain = keyof typeof domains;
/** A domain's contract in the version Writer writes; a collection's own version comes from `CollectionSchema.contract`. */
export function domainContract(domain: Domain): { readonly id: string; readonly version: string } { return domains[domain].contract; }
/** Domain metadata, not a legacy connection or fabricated legacy catalog. */
export interface WriterSchemaDescription {
  readonly contracts: readonly {
    readonly id: string;
    /** The version this collection implements, when Writer reads more than one. */
    readonly version?: string;
    readonly implementations: readonly { readonly typeName: string; readonly fields: Readonly<Record<string, string>> }[];
  }[];
  /** Types left out of `contracts` because their definition has an error. */
  readonly unavailableTypes?: readonly (UnavailableType & { readonly domain: Domain })[];
  /** Domains whose records this collection keeps only under a contract version Writer does not read. */
  readonly unreadDomains?: readonly Domain[];
}
const DOMAIN_NAMES: Record<Domain, string> = { manuscript: "Manuscripts", source: "Sources", annotation: "Annotations", comment: "Comments", person: "People" };
/** Copy for a Writer type whose definition has an error: only that type is affected. */
export function unavailableTypeMessage(name: string, domain: Domain): string {
  return `Writer can't use the "${name}" type because its definition has an error. ${DOMAIN_NAMES[domain]} that use it are unavailable until the type is fixed; everything else still works.`;
}
export interface Binding { readonly name: string; readonly fields: Readonly<Record<string, string>> }
interface RoleBinding extends Binding { readonly active: boolean }
export interface CollectionRow {
  readonly path: string;
  readonly types: readonly string[];
  /** Logical fields projected by the public SDK, never mapped locally. */
  readonly contractFields?: Partial<Record<Domain, JsonObject>>;
  readonly modified?: string;
}
export interface AnnotationMetadata {
  readonly path: string; readonly type: string; readonly source: string; readonly fields: Readonly<Record<string, string>>;
  /** Reader's locator label ("p. 12"), when the annotation has one. */
  readonly locator?: string;
}
export interface CommentMetadata {
  readonly type: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly comment: Pick<CommentRecord, "document" | "inReplyTo">;
  /** The comment contract's fields as projected, which with the body make the whole comment. */
  readonly projected: JsonObject;
}
export interface StoreDelta extends CollectionDelta {
  /** The sources whose annotations changed; null when any may have. */
  readonly annotationSources?: readonly string[] | null;
}
/** A link written in a field of a record, as the collection is asked about it. */
export interface FieldLink {
  readonly path: string;
  readonly occurrence: string;
}
interface Classified {
  note: boolean;
  untyped: boolean;
  quotation: boolean;
  source?: LibraryEntry;
  manuscript?: ManuscriptSummary;
  annotation?: AnnotationMetadata;
  comment?: CommentMetadata;
  person?: string;
}
const equal = (a: unknown, b: unknown) => a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/** One binding table serves discovery, writes, sessions and incremental classification. */
export class CollectionSchema {
  private readonly byType = new Map<string, Map<Domain, RoleBinding>>();
  private readonly roleCache = new Map<string, ReadonlyMap<Domain, RoleBinding>>();
  constructor(readonly description: WriterSchemaDescription, readonly unreadAnnotationTypes: ReadonlySet<string> = new Set()) {
    for (const domain of Object.keys(domains) as Domain[]) {
      const rule = domains[domain];
      const implementations = description.contracts.find((c) => c.id === rule.contract.id)?.implementations ?? [];
      const bindings = implementations.map((i) => ({ name: i.typeName, fields: i.fields }));
      const loaded = this.bindings(domain, domain === "manuscript");
      const active = new Set(loaded.ok ? loaded.value.map((b) => b.name) : []);
      for (const binding of bindings) {
        let roles = this.byType.get(binding.name);
        if (!roles) this.byType.set(binding.name, roles = new Map());
        const fields = domain === "annotation" ? { source: "source", locator: "locator", ...binding.fields } : binding.fields;
        roles.set(domain, { ...binding, fields, active: active.has(binding.name) });
      }
    }
  }
  /** The domain's contract in the version this collection implements. */
  contract(domain: Domain): { readonly id: string; readonly version: string } {
    const { id, version } = domains[domain].contract;
    return { id, version: this.description.contracts.find((c) => c.id === id)?.version ?? version };
  }
  bindings(domain: Domain, required = false) {
    const rule = domains[domain];
    const contract = this.description.contracts.find((c) => c.id === rule.contract.id);
    const implementations = contract?.implementations ?? [];
    if (implementations.length) return ok(implementations.map((i) => ({ name: i.typeName, fields: i.fields })));
    const unavailable = this.unavailableMessage(domain);
    if (unavailable) return fail<Binding[]>(unavailable);
    if (required || (contract && domain === "annotation")) return fail<Binding[]>(`This collection has no type for ${domain}s. Set it up again from mdbase connect.`);
    return ok<Binding[]>([]);
  }
  get unavailableTypes(): readonly UnavailableType[] {
    return ("unavailableTypes" in this.description ? this.description.unavailableTypes ?? [] : []).map(({ name, message }) => ({ name, message }));
  }
  /** Set only when every type for the domain is unavailable. */
  unavailableMessage(domain: Domain): string | undefined {
    const listed = "unavailableTypes" in this.description ? this.description.unavailableTypes ?? [] : [];
    const contract = this.description.contracts.find((c) => c.id === domains[domain].contract.id);
    if (contract?.implementations.length) return undefined;
    return listed.find((t) => t.domain === domain)?.message;
  }
  isUnavailableType(type: string): boolean {
    return "unavailableTypes" in this.description && !!this.description.unavailableTypes?.some((t) => t.name === type);
  }
  roles(types: readonly string[]): ReadonlyMap<Domain, RoleBinding> {
    const key = types.join("\0"), cached = this.roleCache.get(key);
    if (cached) return cached;
    const roles = new Map<Domain, RoleBinding>();
    for (const type of types) {
      for (const [domain, binding] of this.byType.get(type) ?? []) if (!roles.has(domain)) roles.set(domain, binding);
    }
    this.roleCache.set(key, roles);
    return roles;
  }
  annotationFields(types: readonly string[]): Readonly<Record<string, string>> {
    const binding = this.roles(types).get("annotation");
    return binding?.fields ?? {};
  }
  get setupStatus() {
    const configured = (domain: Domain) => this.description.contracts.some((c) => c.id === domains[domain].contract.id);
    const comments = this.bindings("comment");
    return { sources: configured("source"), annotations: configured("annotation"), comments: comments.ok && comments.value.length > 0,
      annotationsUnread: this.description.unreadDomains?.includes("annotation") ?? false };
  }
}

/** Keeps only domain metadata, not whole query rows/frontmatter or bodies. */
export class CollectionStore {
  private readonly records = new Map<string, Classified>();
  private readonly binaries = new Set<string>();
  readonly annotations = new Map<string, AnnotationMetadata>();
  readonly comments = new Map<string, CommentMetadata>();
  readonly people = new Map<string, string>();
  private readonly sources = new Map<string, LibraryEntry>();
  private readonly papers = new Map<string, ManuscriptSummary>();
  private indexValue: CollectionIndex | undefined;
  private libraryValue: LibraryEntry[] | undefined;
  private manuscriptValue: ManuscriptSummary[] | undefined;
  private annotationGroups: Map<string, Map<string, AnnotationMetadata>> | undefined;
  /** Where the links in annotations' and comments' fields lead, as the collection answered. */
  private readonly fieldLinks = new Map<string, Map<string, LinkTarget | null>>();
  constructor(public schema: CollectionSchema) {}

  get index(): CollectionIndex {
    if (this.indexValue) return this.indexValue;
    const recordPaths: string[] = [], notePaths: string[] = [], untypedPaths: string[] = [], quotationPaths: string[] = [];
    for (const [path, record] of this.records) {
      recordPaths.push(path);
      if (record.note) notePaths.push(path);
      if (record.untyped) untypedPaths.push(path);
      if (record.quotation) quotationPaths.push(path);
    }
    return this.indexValue = { recordPaths, notePaths, untypedPaths, quotationPaths, unavailableTypes: this.schema.unavailableTypes, filePaths: [...this.binaries] };
  }
  get library(): LibraryEntry[] { return this.libraryValue ??= [...this.sources.values()].sort((a, b) => a.path.localeCompare(b.path)); }
  get manuscripts(): ManuscriptSummary[] { return this.manuscriptValue ??= [...this.papers.values()].sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path)); }

  /** The record a field link leads to, once the collection has answered (see {@link answerFieldLinks}). */
  private linkedRecord(path: string, occurrence: string): string | null {
    const target = this.fieldLinks.get(path)?.get(occurrence);
    return target?.kind === "record" ? target.path : null;
  }
  /** The annotations' source links the collection has not answered yet. */
  get unansweredSourceLinks(): FieldLink[] {
    return [...this.annotations.values()].filter((a) => a.source && !this.fieldLinks.get(a.path)?.has(a.source)).map((a) => ({ path: a.path, occurrence: a.source }));
  }
  /** The comments' document and reply links the collection has not answered yet. */
  get unansweredCommentLinks(): FieldLink[] {
    const links: FieldLink[] = [];
    for (const [path, { comment }] of this.comments) {
      for (const link of [comment.document, comment.inReplyTo]) {
        const occurrence = link && fieldLinkOccurrence(link);
        if (occurrence && !this.fieldLinks.get(path)?.has(occurrence)) links.push({ path, occurrence });
      }
    }
    return links;
  }
  /** Records the collection's answers for field links. */
  answerFieldLinks(answers: readonly (readonly [FieldLink, LinkTarget | null])[]): void {
    for (const [{ path, occurrence }, target] of answers) {
      let links = this.fieldLinks.get(path);
      if (!links) this.fieldLinks.set(path, links = new Map());
      links.set(occurrence, target);
    }
    if (answers.length) this.annotationGroups = undefined;
  }

  private classify(row: CollectionRow, previous: Classified | undefined): Classified {
    // A record of an unusable Writer type is not someone's free writing.
    const next: Classified = {
      note: /\.md$/i.test(row.path) && !row.types.some((type) => this.schema.isUnavailableType(type)),
      untyped: row.types.length === 0,
      quotation: row.types.includes(ANNOTATION_TYPE),
    };
    for (const [domain, binding] of this.schema.roles(row.types)) {
      if (!domains[domain].note) next.note = false;
      if (!binding.active) continue;
      // Invalid SDK projections have no fields. Their identities remain
      // listed; a manuscript without a usable title is shown by its path.
      const fields = row.contractFields?.[domain] ?? {};
      switch (domain) {
        case "source": {
          const written = row.modified;
          const source = libraryEntry(row.path, fields, typeof written === "string" ? written : undefined);
          if (source) next.source = equal(previous?.source, source) ? previous!.source! : source;
          break;
        }
        case "manuscript": {
          const modified = row.modified;
          const manuscript = {
            path: row.path, title: typeof fields["title"] === "string" ? fields["title"] : row.path,
            ...(typeof fields["template"] === "string" ? { template: fields["template"] } : {}),
            ...(typeof fields["csl"] === "string" ? { style: fields["csl"] } : {}),
            ...(typeof modified === "string" ? { modified } : {}),
          };
          next.manuscript = equal(previous?.manuscript, manuscript) ? previous!.manuscript! : manuscript;
          break;
        }
        case "annotation": {
          next.quotation = true;
          const target = fields["source"];
          const locator = annotationLocator(fields);
          next.annotation = { path: row.path, type: binding.name, fields: binding.fields, source: typeof target === "string" ? annotationSourceLink(target) ?? "" : "", ...(locator ? { locator } : {}) };
          break;
        }
        case "comment": {
          const comment = commentFromRecord(row.path, fields, "");
          if (comment) {
            const metadata = { type: binding.name, fields: binding.fields, projected: fields,
              comment: { document: comment.document, ...(comment.inReplyTo ? { inReplyTo: comment.inReplyTo } : {}) } };
            next.comment = previous?.comment && equal(previous.comment, metadata) ? previous.comment : metadata;
          }
          break;
        }
        case "person": {
          const name = fields["name"];
          if (typeof name === "string") next.person = name;
          break;
        }
      }
    }
    return next;
  }
  /** Discovery builds one snapshot without publishing cumulative deltas. */
  upsert(rows: readonly CollectionRow[], discovery = false): StoreDelta { return this.apply(rows, [], discovery); }
  remove(paths: readonly string[]): StoreDelta { return this.apply([], paths); }
  reset(): StoreDelta {
    const paths = [...this.records.keys(), ...this.binaries];
    const delta = this.remove(paths);
    const files = this.files([], [...this.binaries]);
    return { ...delta, ...files, paths, reset: true, annotationSources: null };
  }
  /** Binary descriptors belong to the adapter; the store only needs membership. */
  files(paths: readonly string[], removed: readonly string[] = []): StoreDelta {
    let changed = false;
    for (const path of removed) if (this.binaries.delete(path)) changed = true;
    for (const path of paths) if (!/\.md$/i.test(path) && !this.binaries.has(path)) { this.binaries.add(path); changed = true; }
    if (!changed) return { paths: [...paths, ...removed] };
    this.indexValue = undefined;
    return { paths: [...paths, ...removed], index: this.index };
  }
  private apply(rows: readonly CollectionRow[], removed: readonly string[], discovery = false): StoreDelta {
    let index = false, library = false, manuscripts = false, annotations = false, comments = false, membership = false;
    const affected = new Set<string>();
    const changes: [string, CollectionRow | undefined][] = [
      ...rows.map((r): [string, CollectionRow] => [r.path, r]),
      ...removed.map((p): [string, undefined] => [p, undefined]),
    ];
    for (const [path, row] of changes) {
      const old = this.records.get(path);
      const next = row && this.classify(row, old);
      index ||= !!old !== !!next || old?.note !== next?.note || old?.untyped !== next?.untyped || old?.quotation !== next?.quotation;
      if (old?.source || next?.source) library ||= !equal(old?.source, next?.source);
      if (old?.manuscript || next?.manuscript) manuscripts ||= !equal(old?.manuscript, next?.manuscript);
      membership ||= !!old?.source !== !!next?.source;
      if (old?.annotation || next?.annotation) {
        annotations = true;
        const groups = this.annotationGroups;
        if (groups) {
          for (const [a, remove] of [[old?.annotation, true], [next?.annotation, false]] as const) {
            if (!a) continue;
            const target = this.linkedRecord(path, a.source);
            if (!target) continue;
            affected.add(target);
            if (remove) groups.get(target)?.delete(path);
            else {
              if (!groups.has(target)) groups.set(target, new Map());
              groups.get(target)!.set(path, a);
            }
          }
        }
      }
      comments ||= !!old?.comment || !!next?.comment;
      if (next) this.records.set(path, next); else this.records.delete(path);
      if (old?.source || next?.source) this.set(this.sources, path, next?.source);
      if (old?.manuscript || next?.manuscript) this.set(this.papers, path, next?.manuscript);
      // Body-only watch changes still fence any in-flight lazy body read.
      if (next?.annotation) this.annotations.set(path, next.annotation); else if (old?.annotation) this.annotations.delete(path);
      if (next?.comment) this.comments.set(path, next.comment); else if (old?.comment) this.comments.delete(path);
      if (old?.person || next?.person) this.set(this.people, personKey(path), next?.person);
    }
    // Added or removed records can change where any link leads: ask again.
    if (index) { this.indexValue = undefined; this.fieldLinks.clear(); this.annotationGroups = undefined; }
    if (library) this.libraryValue = undefined;
    if (manuscripts) this.manuscriptValue = undefined;
    if (membership) this.annotationGroups = undefined;
    return {
      paths: changes.map(([p]) => p), ...(index && !discovery ? { index: this.index } : {}),
      ...(library && !discovery ? { library: this.library } : {}), ...(manuscripts && !discovery ? { manuscripts: this.manuscripts } : {}),
      ...(annotations ? { annotations: true } : {}), ...(comments ? { comments: true } : {}),
      ...(membership ? { annotationSources: null } : annotations ? { annotationSources: [...affected] } : {}),
    };
  }
  private set<T>(map: Map<string, T>, path: string, value: T | undefined): void {
    if (value === undefined) map.delete(path); else if (!equal(map.get(path), value)) map.set(path, value);
  }
  /** Every annotated source's annotations, by the source's path. */
  get annotationsBySource(): ReadonlyMap<string, ReadonlyMap<string, AnnotationMetadata>> {
    if (!this.annotationGroups) {
      this.annotationGroups = new Map();
      for (const a of this.annotations.values()) {
        const target = this.linkedRecord(a.path, a.source);
        if (!target) continue;
        if (!this.annotationGroups.has(target)) this.annotationGroups.set(target, new Map());
        this.annotationGroups.get(target)!.set(a.path, a);
      }
    }
    return this.annotationGroups;
  }
  annotationsForSource(path: string): ReadonlyMap<string, AnnotationMetadata> {
    return this.annotationsBySource.get(path) ?? new Map();
  }
  /** How many annotations each annotated source has, by the source's path. */
  annotationCounts(): ReadonlyMap<string, number> {
    const counts = new Map<string, number>();
    for (const [source, group] of this.annotationsBySource) if (group.size) counts.set(source, group.size);
    return counts;
  }
  commentScope(scope?: readonly string[]): ReadonlySet<string> {
    if (!scope) return new Set(this.comments.keys());
    const selected = new Set<string>(), documents = new Set(scope), replies = new Map<string, string[]>();
    for (const [path, { comment }] of this.comments) {
      const document = this.linkedRecord(path, fieldLinkOccurrence(comment.document));
      if (document && documents.has(document)) selected.add(path);
      if (comment.inReplyTo) {
        const root = this.linkedRecord(path, fieldLinkOccurrence(comment.inReplyTo));
        if (root) { if (!replies.has(root)) replies.set(root, []); replies.get(root)!.push(path); }
      }
    }
    for (const path of selected) for (const reply of replies.get(path) ?? []) selected.add(reply);
    return selected;
  }
}
