// Writer's domain repository over one borrowed public SDK connection. No
// legacy backend facade, SDK runtime/setup engine, copied client or app journal.
import { isMdbaseError, type Change, type JsonObject, type JsonValue, type MdbaseAccessRequest, type MdbaseAccessRequestOptions, type MdbaseAccessResult, type MdbaseApplicationConnection, type MdbaseClient, type ContractRecordView, type ContractSelector, type DescribeResult, type FileView, type Receipt, type RecordView, type Write } from "@mdbase-dev/sdk";
import { t } from "@lingui/core/macro";
import { changeFields, commentFromRecord, commentPath, newCommentFields, type CommentChange, type CommentRecord } from "@mdbase-dev/ui/comments";
import { CollectionCache } from "./cache.js";
import { CollectionBodies, type ReadBodies } from "./bodies.js";
import { IndexDiagnostic, indexProblem, problemDetails, recordProblem, SnapshotChanged, staleContinuation } from "./index-problem.js";
import { CollectionStore, commentContract, manuscriptContracts, type Binding, type CollectionRow, type CollectionSchema, type Domain, type FieldLink } from "./collection.js";
import type { LinkTarget } from "@mdbase-writer/core/links";
import { NO_PEOPLE, peopleFromDirectory, type NewComment, type People } from "./comments.js";
import { manifestContractDigest, nativeObject, sameDigest, nativeWriteFields, nativeWriterSchema } from "./native-schema.js";
import { NextWriterRecords } from "./next-records.js";
import { fail, manuscriptBody, manuscriptSlug, numberedPath, ok, titleFromNote, type CollectionDelta, type CollectionIndex, type LibraryEntry, type ManuscriptListOptions, type ManuscriptLoadProgress, type ManuscriptSummary, type FileWriteAccess, type ImportedManuscript, type NewManuscript, type Result, type SourceAnnotation, type WriterBackend } from "./types.js";

export interface NativeWriterOptions {
  readonly collectionName: string;
  readonly signal: AbortSignal;
  readonly records?: NextWriterRecords;
  /** Reuses the SDK's original authorize gesture, never an app popup engine. */
  readonly authorize?: () => Promise<unknown>;
  /** The SDK's incremental consent (`mdbase.requestAccess`), for the optional files:add action. */
  readonly requestAccess?: (request: MdbaseAccessRequest, options: MdbaseAccessRequestOptions) => Promise<MdbaseAccessResult>;
}
interface NativeSchema {
  readonly catalog: DescribeResult;
  readonly schema: CollectionSchema;
  readonly generation: number;
}
interface NativeManuscripts {
  readonly manuscripts: ManuscriptSummary[];
  readonly generation: number;
}
interface RecordIdentity {
  readonly id: string;
  readonly revision: string;
  /** Markdown whose edits leave discovery as it is (see `quiet`). */
  readonly noteTypes?: readonly string[];
}
interface NativeMetadata {
  readonly loadAnnotationSources: () => Promise<Result<void>>;
  /** What this snapshot has read of its annotations and comments. */
  readonly bodies: CollectionBodies;
  readonly schema: CollectionSchema;
  readonly store: CollectionStore;
  readonly identities: ReadonlyMap<string, RecordIdentity>;
  readonly files: ReadonlyMap<string, FileView>;
  readonly generation: number;
  readonly noteChanges: Map<string, number>;
}
interface DomainScope {
  readonly asOf?: number;
  readonly selected: ReadonlyMap<string, CollectionRow>;
  readonly identities: ReadonlyMap<string, {readonly id: string; readonly revision: string}>;
}
const RECONNECT_MIN_MS = 500, RECONNECT_MAX_MS = 30_000;
/** The producer's default contract page; a refused page is asked for again at half. */
const CONTRACT_PAGE_SIZE = 128;
const FILE_PAGE_SIZE = 500;
const RECORD_PAGE_SIZE = 1_000, RECORD_PAGE_FALLBACK = 500;
/** The SDK clamps to the replica's supported limit. Larger library pages reduce
 * repeated queries for sources and annotations. Manuscripts page separately
 * to show progress on Home. All domains halve the size if it exceeds budget. */
const CONTRACT_PAGE_SIZES: Partial<Record<Domain, number>> = {manuscript: 200, source: 1_000, annotation: 1_000, comment: 1_000};
const COLLECTION_DOMAINS = ["source", "comment", "person"] as const;
/** Annotations or comments read with their bodies per page when the whole
 * collection's are wanted. The producer bounds a page by its records' source bytes, so this is
 * smaller than a metadata page; a refused page is asked for again at half. */
const BODY_PAGE = 250;
/** Below this page size, or with this few bodies missing, each is read by itself. */
const BODY_PAGE_MIN = 16, BODY_PAGED_FROM = 64;
/** Pauses before each further account check after a transient failure. */
const PEOPLE_RETRY_MS = [250, 1_000, 3_000];
/** A load the collection changed under starts again from its first page once the
 * collection has been quiet for a moment (longer after each restart). While changes
 * keep arriving, as when someone is writing or a sync is running, it keeps waiting
 * and restarting. If it keeps going stale with no change behind it, waiting will not
 * help, so it gives up after a few restarts. */
const METADATA_QUIET_MS = [200, 500, 1_000, 1_500, 2_000];
const METADATA_SETTLE_MAX_MS = 5_000;
const METADATA_IDLE_RESTARTS = 4;
const METADATA_MAX_RESTARTS = 50;
/** Quiet changes held for the load in progress to check; beyond this it starts over. */
const DEFERRED_CHANGES_MAX = 1_000;
/** A user-facing operation refusal with copy suitable for the interface. */
class OperationMessage extends Error {}
interface ContractPageProgress {
  readonly onReset?: () => void;
  readonly onPage: (rows: readonly CollectionRow[], hasMore: boolean) => void;
}
/**
 * Where links written in the record at `from` lead, as the collection resolves
 * them (spec 08): a record, a file, or null for one that is ambiguous, invalid or
 * leads nowhere. The collection answers at most 512 links of at most 4096 bytes
 * at a time; a longer one names nothing.
 */
export async function askCollectionLinks(client: Pick<MdbaseClient, "resolveLinks">, from: string, occurrences: readonly string[], signal?: AbortSignal): Promise<(LinkTarget | null)[]> {
  const targets: (LinkTarget | null)[] = new Array<LinkTarget | null>(occurrences.length).fill(null);
  const encoder = new TextEncoder();
  const asked = occurrences.flatMap((occurrence, index) => encoder.encode(occurrence).length <= 4096 ? [{occurrence, index}] : []);
  for (let start = 0; start < asked.length; start += 512) {
    const batch = asked.slice(start, start + 512);
    const result = await client.resolveLinks(from, batch.map(link => link.occurrence), signal ? {signal} : {});
    signal?.throwIfAborted();
    batch.forEach(({index}, position) => {
      const resolution = result.resolutions[position];
      if ((resolution?.kind === "record" || resolution?.kind === "file") && resolution.path) targets[index] = {kind: resolution.kind, path: resolution.path};
    });
  }
  return targets;
}

function unprotected(record: RecordView): boolean {
  return record.state.state === "confirmed" && readable(record);
}
/** A record a display read may show: no hold or unresolved conflict. It may still be
 * pending, as every write is between the watch's change and its confirmation; a
 * rejected write is rolled back and arrives as another change. Writes need `unprotected`. */
function readable(record: RecordView): boolean {
  return !record.state.hold && !(record.state.unresolved ?? 0);
}
/** Edits to these records leave discovery (index, library, annotations, comments,
 * people) unchanged: ordinary Markdown with no Writer role, or with only the
 * manuscript role, whose list is loaded and cached separately. */
function quiet(schema: CollectionSchema, path: string, types: readonly string[]): boolean {
  if (!/\.md$/i.test(path) || types.some(type => schema.isUnavailableType(type))) return false;
  for (const domain of schema.roles(types).keys()) if (domain !== "manuscript") return false;
  return true;
}
function sameTypes(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((type, i) => type === b[i]);
}

/** Manuscript contract fields (1.0.0-beta.2 and later) that hold text. */
const CONTRACT_TEXT_FIELDS = new Set(["title", "subtitle", "abstract", "date", "csl", "template", "lang"]);

/** Authors the manuscript contract accepts as `authors`: names, or a name and one affiliation. */
const contractAuthors = (value: unknown) => Array.isArray(value) && value.every(a => (typeof a === "string" && a.trim() !== "")
  || (a && typeof a === "object" && !Array.isArray(a) && typeof (a as Record<string, unknown>)["name"] === "string" && Object.entries(a).every(([k, v]) => (k === "name" || k === "affiliation") && typeof v === "string")));
const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrObject = (value: unknown) => isText(value) || (typeof value === "object" && value !== null && !Array.isArray(value));
/** One value or a list of them, as Quarto's schema says (`maybeArrayOf`). */
const maybeArrayOf = (item: (value: unknown) => boolean) => (value: unknown) => item(value) || (Array.isArray(value) && value.every(item));
const isBoolean = (value: unknown) => typeof value === "boolean";
/** Quarto's options that manuscript contract 1.0.0-beta.3 adds, with the values it accepts. */
const QUARTO_CONTRACT_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = {
  author: maybeArrayOf(isTextOrObject),
  affiliations: maybeArrayOf(isTextOrObject),
  keywords: maybeArrayOf(isText),
  bibliography: maybeArrayOf(isText),
  nocite: maybeArrayOf(isText),
  "number-sections": isBoolean,
  toc: isBoolean,
  lof: isBoolean,
  lot: isBoolean,
};
/** Whether a manuscript field goes through the contract in `version`, and as what. */
function contractField(version: string, key: string, value: JsonValue): {value: JsonValue} | undefined {
  if (CONTRACT_TEXT_FIELDS.has(key)) return (typeof value === "string" || typeof value === "number") && String(value).trim() ? {value: String(value)} : undefined;
  if (key === "authors") return contractAuthors(value) ? {value} : undefined;
  if (version === manuscriptContracts[1].version) return undefined;
  return QUARTO_CONTRACT_FIELDS[key]?.(value) ? {value} : undefined;
}

export class NativeWriterBackend implements WriterBackend {
  readonly kind: WriterBackend["kind"] = "connect";
  readonly collectionName: string;
  readonly draftNamespace: string;
  readonly records: NextWriterRecords;
  // Files are added through the SDK's upload once the person allows the
  // optional files:add action, asked for in the gesture (allowFileWrites).
  private readonly client: MdbaseClient;
  private readonly lifetime = new AbortController();
  private readonly signal: AbortSignal;
  private readonly ownedRecords: boolean;
  private watch: ReturnType<MdbaseClient["watchChanges"]>;
  private stopWatchState: () => void = () => {};
  private watchEpoch = 0;
  /** One pending background reconnect at most; its delay doubles to a cap. */
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectDelay = RECONNECT_MIN_MS;
  private readonly external = new Set<(paths: readonly string[]) => void>();
  private readonly collection = new Set<(delta: CollectionDelta) => void>();
  private readonly manuscriptProgress = new Set<(progress: ManuscriptLoadProgress) => void>();
  private readonly abort = () => this.dispose();
  private disposed = false;
  private generation = 0;
  private cachedSchema: NativeSchema | undefined;
  private schemaAttempt: {generation: number; promise: Promise<NativeSchema>} | undefined;
  private schemaJob: Promise<NativeSchema> | undefined;
  private cachedManuscripts: NativeManuscripts | undefined;
  private manuscriptsJob: Promise<NativeManuscripts> | undefined;
  private cached: NativeMetadata | undefined;
  private metadataJob: Promise<NativeMetadata> | undefined;
  private recordPageSize = RECORD_PAGE_SIZE;
  /** The page size each domain's contract metadata last loaded at, so a reload
   * does not repeat the refused sizes. */
  private readonly contractPageSizes = new Map<Domain, number>();
  private bodyPage = BODY_PAGE;
  /** Annotation and comment bodies by record ID, each good for the revision it
   * was read at. They outlive a reload of the collection, which most often
   * follows a change to some other record, so only those that changed are read again. */
  private readonly recordBodies = new Map<string, {readonly revision: string; readonly body: string}>();
  /** Metadata restarts waiting for the next collection change. */
  private readonly changeWaiters = new Set<() => void>();
  /** Counts every change the watch delivers, so a restart can wait for a pause. */
  private activity = 0;
  /** Quiet changes that arrived while no metadata was cached. The load in progress
   * checks them against what it read; see `onChanges`. */
  private deferred: Change[] = [];
  /** Advances when a manuscript changes without a new generation, so a manuscript
   * list read before the change is not cached. */
  private manuscriptEpoch = 0;
  private peopleJob: Promise<People> | undefined;
  private peopleFailed = false;
  private writing = false;
  /** This session's write whose reply was lost, so a repeated click can't duplicate it.
   * Writes from earlier sessions are the SDK write ledger's to keep and settle. */
  private unresolvedMutation: string | undefined;
  /** The SDK intent `unresolvedMutation` was submitted under, if any. */
  private unresolvedIntent: string | undefined;
  /** The record ID of an unresolved delete mutation, for receipt recovery. */
  private unresolvedDeleteId: string | undefined;
  /** Each user creation action's first submit (record ID, path, SDK intent), so its
   * retry re-sends the same create. A rejected attempt renews the SDK intent. */
  private readonly creations = new Map<string, {attempt: number; id?: string; target?: string}>();

  constructor(private readonly connection: MdbaseApplicationConnection, private readonly options: NativeWriterOptions) {
    this.client = connection.records;
    if (connection.id !== this.client.collection || connection.files !== this.client.files) throw new Error("Writer requires its original SDK collection and files client.");
    this.collectionName = options.collectionName;
    this.draftNamespace = this.client.collection;
    this.signal = AbortSignal.any([options.signal, this.lifetime.signal]);
    this.ownedRecords = !options.records;
    this.records = options.records ?? new NextWriterRecords(this.client, this.signal, () => connection.isCurrent());
    this.watch = this.startWatch();
    this.signal.addEventListener("abort", this.abort, {once: true});
    if (this.signal.aborted) this.dispose();
  }
  get setupStatus() {return this.cachedSchema?.schema.setupStatus;}
  private startWatch(reconnecting = false, background = false): ReturnType<MdbaseClient["watchChanges"]> {
    const epoch = ++this.watchEpoch;
    // A failed replacement does not invalidate again (no recursive reload
    // loop); it schedules one bounded, backed-off reconnect instead.
    let notifyFailure = !reconnecting;
    const current = () => !this.disposed && epoch === this.watchEpoch;
    const watch = this.client.watchChanges(batch => {
      if (!current()) return;
      if (batch.reset) this.invalidate([]);
      else this.onChanges(batch.changes);
    });
    const ended = () => {
      if (notifyFailure) this.invalidate([]);
      notifyFailure = false;
      this.scheduleReconnect();
    };
    this.stopWatchState = watch.subscribe(state => {
      if (!current()) return;
      if (state === "active") {
        this.reconnectDelay = RECONNECT_MIN_MS; notifyFailure = true;
        // Changes made while disconnected were never delivered: reload.
        if (background) {background = false; this.invalidate([]);}
      }
      if (state === "stale" || state === "failed" || state === "closed") ended();
    });
    void watch.ready.catch(() => {if (current()) ended();});
    return watch;
  }
  private ended(watch: ReturnType<MdbaseClient["watchChanges"]>): boolean {
    return watch.state === "stale" || watch.state === "failed" || watch.state === "closed";
  }
  /** Replace our own ended handle: fence its callbacks, retire it, start one. */
  private replaceWatch(background: boolean): void {
    clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined;
    ++this.watchEpoch;
    this.stopWatchState(); this.watch();
    this.watch = this.startWatch(true, background);
  }
  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== undefined) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(delay * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.disposed || !this.connection.isCurrent() || !this.ended(this.watch)) return;
      this.replaceWatch(true);
    }, delay);
  }
  private discoveryWatch(): ReturnType<MdbaseClient["watchChanges"]> {
    if (this.ended(this.watch)) this.replaceWatch(false);
    return this.watch;
  }
  private check(generation?: number): void {
    this.signal.throwIfAborted();
    if (this.disposed || !this.connection.isCurrent()) throw new Error("Writer's collection has changed.");
    if (generation !== undefined && generation !== this.generation) throw new SnapshotChanged("Writer's collection discovery has changed. Retry the read.");
  }
  private async safely<T>(operation: () => Promise<T>, scope?: "index"): Promise<Result<T>> {
    try {this.check(); const value = await operation(); this.check(); return ok(value);}
    catch (error) {
      if (this.signal.aborted || this.disposed) return fail(t`Writer's collection view has closed.`);
      if (error instanceof OperationMessage) return fail(error.message);
      if (scope === "index" || error instanceof IndexDiagnostic) return {ok: false, ...indexProblem(error)};
      if (isMdbaseError(error)) return { ok: false, message: recordProblem(error), details: problemDetails(error) };
      return fail(error instanceof Error && error.message.startsWith("Writer") ? error.message : "Writer could not read or confirm this collection operation.");
    }
  }
  private async safelyReadResult<T>(operation: () => Promise<Result<T>>): Promise<Result<T>> {
    const result = await this.safely(operation, "index");
    return result.ok ? result.value : result;
  }
  private onChanges(changes: readonly Change[]): void {
    if (!changes.length) return;
    const paths = changes.map(change => change.path);
    const cached = this.cached;
    const schema = cached?.schema ?? (this.cachedSchema?.generation === this.generation ? this.cachedSchema.schema : undefined);
    // Saving a note or a manuscript leaves discovery intact. Require an explicit
    // identity and type witness for every change in the batch. The record
    // sessions follow content independently of this collection watch.
    const quietPut = (change: Change): change is Change & {types: string[]} =>
      change.kind === "put" && change.entity === "record" && change.types !== undefined && !!schema && quiet(schema, change.path, change.types);
    if (!changes.every(quietPut)) {this.invalidate(paths); return;}
    if (cached) {
      if (!changes.every(change => {
        const known = cached.identities.get(change.path);
        return known?.id === change.id && known.noteTypes !== undefined && sameTypes(known.noteTypes, change.types!);
      })) {this.invalidate(paths); return;}
      for (const change of changes) cached.noteChanges.set(change.path, change.version);
    } else {
      // No witness yet: a load may be reading the collection right now. Restarting it
      // for every save would keep it from ever finishing while someone writes, so the
      // load checks these changes against the identities it read instead.
      if (this.deferred.length + changes.length > DEFERRED_CHANGES_MAX) {this.invalidate(paths); return;}
      this.deferred.push(...changes);
    }
    this.active();
    if (changes.some(change => schema!.roles(change.types!).has("manuscript"))) {this.cachedManuscripts = undefined; this.manuscriptEpoch++;}
    for (const listener of this.external) listener(paths);
    for (const listener of this.collection) listener({paths});
  }

  private invalidate(paths: readonly string[]): void {
    if (this.disposed) return;
    ++this.generation;
    this.cachedSchema = undefined;
    this.cachedManuscripts = undefined;
    this.cached = undefined;
    this.peopleJob = undefined;
    this.deferred = [];
    this.active();
    for (const listener of this.external) listener(paths);
    for (const listener of this.collection) listener({paths, reset: true});
  }
  private async readyWatch(): Promise<{watch: ReturnType<MdbaseClient["watchChanges"]>; generation: number}> {
    const watch = this.discoveryWatch();
    await watch.ready; this.check();
    const generation = this.generation;
    if (watch !== this.watch || watch.state !== "active") throw new Error("Writer's collection watch needs reconnection.");
    return {watch, generation};
  }
  private runShared<T>(current: () => Promise<T> | undefined, assign: (job: Promise<T> | undefined) => void, load: () => Promise<T>): Promise<T> {
    const existing = current();
    if (existing) return existing;
    let job!: Promise<T>;
    job = (async () => {
      try {return await this.withRestarts(load);}
      finally {if (current() === job) assign(undefined);}
    })();
    assign(job);
    return job;
  }
  private schema(): Promise<NativeSchema> {
    this.check();
    if (this.cachedSchema && this.cachedSchema.generation === this.generation && this.watch.state === "active") return Promise.resolve(this.cachedSchema);
    this.cachedSchema = undefined;
    return this.runShared(() => this.schemaJob, job => {this.schemaJob = job;}, async () => {
      const {watch, generation} = await this.readyWatch();
      return this.loadSchemaAt(watch, generation);
    });
  }
  private async loadSchemaAt(watch: ReturnType<MdbaseClient["watchChanges"]>, generation: number): Promise<NativeSchema> {
    if (this.cachedSchema && this.cachedSchema.generation === generation && watch === this.watch && watch.state === "active") return this.cachedSchema;
    if (this.schemaAttempt?.generation === generation) return this.schemaAttempt.promise;
    let attempt!: {generation: number; promise: Promise<NativeSchema>};
    const promise = (async () => {
      try {
        const catalog = await this.client.describe({signal: this.signal}); this.check(generation);
        const schema = nativeWriterSchema(catalog);
        this.check(generation);
        if (watch !== this.watch || watch.state !== "active") throw new Error("Writer's collection watch needs reconnection.");
        return this.cachedSchema = {catalog, schema, generation};
      } finally {
        if (this.schemaAttempt === attempt) this.schemaAttempt = undefined;
      }
    })();
    attempt = {generation, promise};
    this.schemaAttempt = attempt;
    return promise;
  }
  private manuscripts(): Promise<NativeManuscripts> {
    this.check();
    if (this.cachedManuscripts && this.cachedManuscripts.generation === this.generation && this.watch.state === "active") return Promise.resolve(this.cachedManuscripts);
    this.cachedManuscripts = undefined;
    return this.runShared(() => this.manuscriptsJob, job => {this.manuscriptsJob = job;}, () => this.loadManuscriptsOnce());
  }
  private metadata(): Promise<NativeMetadata> {
    this.check();
    if (this.cached && this.cached.generation === this.generation && this.watch.state === "active") return Promise.resolve(this.cached);
    this.cached = undefined;
    return this.runShared(() => this.metadataJob, job => {this.metadataJob = job;}, () => this.loadMetadataOnce());
  }
  private active(): void {
    this.activity++;
    for (const waiter of [...this.changeWaiters]) waiter();
  }
  /** Any change to the collection, a save's acknowledgement included, ends a
   * continuation (`cursor_stale`/`cursor_expired`), or a later page reports another
   * snapshot. Neither is a failure of the collection, so the load starts over from its
   * first page once changes pause. Other errors surface at once. */
  private async withRestarts<T>(load: () => Promise<T>): Promise<T> {
    let idle = 0;
    for (let attempt = 0; ; attempt++) {
      const activity = this.activity;
      try {return await load();}
      catch (error) {
        if (this.signal.aborted || this.disposed || !(error instanceof SnapshotChanged || staleContinuation(error))) throw error;
        idle = this.activity === activity ? idle + 1 : 0;
        if (idle > METADATA_IDLE_RESTARTS || attempt >= METADATA_MAX_RESTARTS) throw error;
      }
      this.cachedSchema = undefined;
      const quietMs = METADATA_QUIET_MS[Math.min(attempt, METADATA_QUIET_MS.length - 1)]!;
      const deadline = performance.now() + METADATA_SETTLE_MAX_MS;
      let seen: number;
      do {
        seen = this.activity;
        await this.nextChange(seen, Math.min(quietMs, deadline - performance.now()));
        this.check();
      } while (seen !== this.activity && performance.now() < deadline);
    }
  }
  /** Resolves once the collection changes after `activity`, or after `ms`. */
  private nextChange(activity: number, ms: number): Promise<void> {
    if (activity !== this.activity) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => {clearTimeout(timer); this.changeWaiters.delete(done); this.signal.removeEventListener("abort", done); resolve();};
      const timer = setTimeout(done, ms);
      this.changeWaiters.add(done); this.signal.addEventListener("abort", done, {once: true});
    });
  }
  private async loadManuscriptsOnce(): Promise<NativeManuscripts> {
    const {watch, generation} = await this.readyWatch();
    const epoch = this.manuscriptEpoch;
    const {catalog, schema} = await this.loadSchemaAt(watch, generation);
    this.available(schema, "manuscript");
    let store = new CollectionStore(schema);
    const rows = await this.loadContractDomain("manuscript", catalog, schema, generation, undefined, {
      onReset: () => { store = new CollectionStore(schema); },
      onPage: (pageRows, hasMore) => {
        if (!hasMore || this.manuscriptProgress.size === 0) return;
        store.upsert(pageRows, true);
        const manuscripts = store.manuscripts;
        const progress: ManuscriptLoadProgress = {manuscripts, loaded: manuscripts.length};
        for (const listener of [...this.manuscriptProgress]) listener(progress);
      },
    });
    store = new CollectionStore(schema);
    store.upsert([...rows.values()], true);
    this.check(generation);
    if (watch !== this.watch || watch.state !== "active") throw new Error("Writer's collection watch needs reconnection.");
    const loaded = {manuscripts: store.manuscripts, generation};
    // A manuscript saved during the read may be listed as it was: answer this
    // caller, and let the change notification's reload read the new version.
    if (epoch === this.manuscriptEpoch) this.cachedManuscripts = loaded;
    return loaded;
  }
  private async loadMetadataOnce(): Promise<NativeMetadata> {
    const {watch, generation} = await this.readyWatch();
    // Every read below sees changes delivered before now.
    this.deferred = [];
    const {catalog, schema} = await this.loadSchemaAt(watch, generation);
    const store = new CollectionStore(schema);
    const {rows, identities, asOf} = await this.loadRecordInventory(schema, generation);
    // Drain both reads before a retry starts against a new generation.
    const [annotations, fileInventory] = await Promise.allSettled([
      this.projectMetadata(catalog, schema, rows, identities, asOf, generation),
      this.loadFileInventory(generation),
    ]);
    if (annotations.status === "rejected") throw annotations.reason;
    if (fileInventory.status === "rejected") throw fileInventory.reason;
    const files = fileInventory.value;
    const loadAnnotationSources = this.annotationSourceLoader(catalog, schema, store, annotations.value, identities, generation);
    store.upsert([...rows.values()], true);
    store.files([...files.keys()]);
    this.check(generation);
    if (watch !== this.watch || watch.state !== "active") throw new Error("Writer's collection watch needs reconnection.");
    // Saves during the load did not restart it. Each must be to a record the load
    // read, with the same identity and types; anything else was not quiet after all.
    const noteChanges = new Map<string, number>();
    const current = new Map<string, string>();
    for (const path of [...store.annotations.keys(), ...store.comments.keys()]) { const identity = identities.get(path); if (identity) current.set(identity.id, identity.revision); }
    for (const change of this.deferred) {
      const known = identities.get(change.path);
      if (known?.id !== change.id || known.noteTypes === undefined || !change.types || !sameTypes(known.noteTypes, change.types)) {
        this.invalidate([change.path]);
        throw new SnapshotChanged("A record changed while Writer was loading the collection.");
      }
      noteChanges.set(change.path, change.version);
    }
    this.deferred = [];
    for (const [id, held] of this.recordBodies) if (current.get(id) !== held.revision) this.recordBodies.delete(id);
    const bodies = new CollectionBodies(() => store, this.bodyReader(identities, generation));
    return this.cached = {schema, store, loadAnnotationSources, bodies, identities, files, generation, noteChanges};
  }
  private async loadFileInventory(generation: number): Promise<Map<string, FileView>> {
    const files = new Map<string, FileView>();
    const fileIds = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const page = await this.connection.files.listPage({limit: FILE_PAGE_SIZE, ...(cursor ? {cursor} : {}), signal: this.signal});
      this.check(generation);
      for (const file of page.files) {
        if (files.has(file.path) || fileIds.has(file.id)) throw new IndexDiagnostic("Writer's file listing repeated an identity.");
        files.set(file.path, file); fileIds.add(file.id);
      }
      if (page.complete) {
        if (page.files.length === FILE_PAGE_SIZE && !page.cursor) {
          console.warn("The runtime returned a full final file page. The file inventory may be incomplete.");
        }
        break;
      }
      cursor = page.cursor;
      if (!cursor) throw new IndexDiagnostic("Writer's file listing is incomplete.");
      if (cursors.has(cursor)) throw new IndexDiagnostic("Writer's file cursor repeated.");
      cursors.add(cursor);
    }
    return files;
  }
  private async loadRecordInventory(schema: CollectionSchema, generation: number) {
    try {
      return await this.pageRecordInventory(schema, generation, this.recordPageSize);
    } catch (error) {
      if (this.recordPageSize === RECORD_PAGE_FALLBACK || !isMdbaseError(error, "too_large")) throw error;
      this.check(generation);
      // A complete snapshot starts at page one when the page size changes.
      this.recordPageSize = RECORD_PAGE_FALLBACK;
      return this.pageRecordInventory(schema, generation, this.recordPageSize);
    }
  }
  private async pageRecordInventory(schema: CollectionSchema, generation: number, limit: number) {
    const rows = new Map<string, CollectionRow>();
    const identities = new Map<string, RecordIdentity>();
    const recordCursors = new Set<string>();
    let asOf: number | undefined;
    let complete = false;
    for await (const page of this.client.pages({limit}, {signal: this.signal})) {
      this.check(generation);
      if (asOf !== undefined && asOf !== page.asOf) throw new SnapshotChanged("Writer's native query snapshot changed.");
      asOf = page.asOf;
      if (page.cursor) {
        if (recordCursors.has(page.cursor)) throw new IndexDiagnostic("Writer's native record cursor repeated.");
        recordCursors.add(page.cursor);
      }
      for (const record of page.records) {
        if (identities.has(record.path) || rows.has(record.id)) throw new IndexDiagnostic("Writer's native query repeated a record identity.");
        const roles = schema.roles(record.types);
        const note = quiet(schema, record.path, record.types);
        identities.set(record.path, {id: record.id, revision: record.revision, ...(note ? {noteTypes: record.types} : {})});
        rows.set(record.id, {path: record.path, types: record.types,
          ...(record.mtime !== undefined && (roles.has("source") || roles.has("manuscript")) ? {modified: new Date(record.mtime).toISOString()} : {})});
      }
      complete = page.complete && !page.cursor;
    }
    if (!complete || asOf === undefined) throw new IndexDiagnostic("Writer's native query did not return a complete snapshot.");
    return {rows, identities, asOf};
  }
  /** Discovery needs annotation paths and type bindings. Only a highlight read
   * needs the projected source links. All pages must still agree on a snapshot
   * and every annotation must match its original identity and revision. */
  private annotationSourceLoader(catalog: DescribeResult, schema: CollectionSchema, store: CollectionStore, selected: Map<string, CollectionRow>, identities: ReadonlyMap<string, RecordIdentity>, generation: number) {
    const cache = new CollectionCache<void>();
    const project = () => cache.load(() => this.safely(async () => {
      if (!selected.size) return;
      const projected = await this.loadContractDomain("annotation", catalog, schema, generation, {selected, identities});
      this.check(generation);
      store.upsert([...projected.values()], true);
      selected.clear();
    }, "index"));
    return async (): Promise<Result<void>> => {
      const projected = await project();
      return projected.ok ? this.safely(() => this.answerFieldLinks(store, store.unansweredSourceLinks, generation), "index") : projected;
    };
  }
  /**
   * Asks the collection where links written in records' fields lead, and
   * keeps the answers in the store. Where a link leads depends only on the
   * folder it is written in (spec 08), so each folder's links are asked once.
   */
  private async answerFieldLinks(store: CollectionStore, links: readonly FieldLink[], generation: number): Promise<void> {
    const byFolder = new Map<string, FieldLink[]>();
    for (const link of links) {
      const folder = link.path.includes("/") ? link.path.slice(0, link.path.lastIndexOf("/")) : "";
      byFolder.set(folder, [...byFolder.get(folder) ?? [], link]);
    }
    for (const folderLinks of byFolder.values()) {
      const occurrences = [...new Set(folderLinks.map(link => link.occurrence))];
      const targets = await this.askLinks(folderLinks[0]!.path, occurrences); this.check(generation);
      const answers = new Map(occurrences.map((occurrence, index) => [occurrence, targets[index] ?? null]));
      store.answerFieldLinks(folderLinks.map(link => [link, answers.get(link.occurrence) ?? null] as const));
    }
  }
  /** Where the links written in the record at `from` lead, as the collection resolves them; null for nowhere. */
  private async askLinks(from: string, occurrences: readonly string[]): Promise<(LinkTarget | null)[]> {
    const targets = await askCollectionLinks(this.client, from, occurrences, this.signal); this.check();
    return targets;
  }
  /** Where links written in the record at `from` lead, as the collection resolves them (spec 08). */
  resolveLinks(from: string, occurrences: readonly string[]): Promise<Result<(LinkTarget | null)[]>> {
    return this.safely(() => this.askLinks(from, occurrences), "index");
  }
  private async projectMetadata(catalog: DescribeResult, schema: CollectionSchema, rows: Map<string, CollectionRow>, identities: ReadonlyMap<string, {id: string; revision: string}>, asOf: number, generation: number): Promise<Map<string, CollectionRow>> {
    const byDomain = {source: new Set<string>(), comment: new Set<string>(), person: new Set<string>()};
    const annotationRows = new Map<string, CollectionRow>();
    for (const [id, row] of rows) {
      const roles = schema.roles(row.types);
      if (roles.get("annotation")?.active) annotationRows.set(id, row);
      for (const domain of COLLECTION_DOMAINS) if (roles.get(domain)?.active) byDomain[domain].add(id);
    }
    for (const domain of COLLECTION_DOMAINS) {
      const ids = byDomain[domain];
      if (!ids.size) continue;
      const selected = new Map([...ids].map(id => [id, rows.get(id)!]));
      const projected = await this.loadContractDomain(domain, catalog, schema, generation, {asOf, selected, identities});
      for (const [id, row] of projected) {
        rows.set(id, row);
        if (annotationRows.has(id)) annotationRows.set(id, row);
      }
    }
    return annotationRows;
  }
  private async loadContractDomain(domain: Domain, catalog: DescribeResult, schema: CollectionSchema, generation: number, scope?: DomainScope, progress?: ContractPageProgress): Promise<Map<string, CollectionRow>> {
    const contract = schema.contract(domain);
    const declared = catalog.contracts.find(candidate => candidate.id === contract.id && candidate.version === contract.version);
    if (!declared) throw new Error("Writer's metadata lost its exact contract.");
    // The producer refuses a page whose projection exceeds its fixed budget
    // (`too_large`), and only it knows record sizes: ask again for fewer.
    // A cursor is bound to its page size, so the domain restarts.
    let pageSize = this.contractPageSizes.get(domain) ?? CONTRACT_PAGE_SIZES[domain] ?? CONTRACT_PAGE_SIZE;
    for (;;) {
      try {
        progress?.onReset?.();
        const rows = await this.pageContractDomain(domain, contract, declared.digest, pageSize, schema, generation, scope, progress);
        this.contractPageSizes.set(domain, pageSize);
        return rows;
      } catch (error) {
        if (pageSize === 1 || !isMdbaseError(error) || error.code !== "too_large") throw error;
        this.check(generation);
        pageSize = Math.ceil(pageSize / 2);
      }
    }
  }
  /** Pages one contract domain from `queryContract`. Without `scope` (manuscripts),
   * rows come straight from each page's `RecordView`s and projections without a full
   * collection scan; future ordered paging (`orderBy`) plugs into this one query call. */
  private async pageContractDomain(domain: Domain, contract: ReturnType<CollectionSchema["contract"]>, digest: DescribeResult["contracts"][number]["digest"], pageSize: number, schema: CollectionSchema, generation: number, scope?: DomainScope, progress?: ContractPageProgress): Promise<Map<string, CollectionRow>> {
    const rows = new Map<string, CollectionRow>();
    const seen = new Set<string>();
    const seenPaths = new Set<string>();
    const cursors = new Set<string>();
    let asOf: number | undefined;
    let cursor: string | undefined;
    // A quiet save (see `quiet`) may land between the record inventory and this
    // domain, so the domain's snapshot can be newer than the inventory's. Every
    // projected record must still match the identity and revision the inventory
    // read; when the snapshots differ, a mismatch means the collection changed.
    let moved = false;
    const mismatch = (message: string) => moved ? new SnapshotChanged("Writer's contract metadata changed after the record inventory.") : new IndexDiagnostic(message);
    do {
      const result = await this.client.queryContract(contract, {pageSize, ...(cursor ? {cursor} : {}), signal: this.signal}); this.check(generation);
      if (!sameDigest(result.contractDigest, digest) || (asOf !== undefined && result.page.asOf !== asOf)) throw new SnapshotChanged("Writer's contract metadata snapshot or digest changed.");
      asOf = result.page.asOf;
      moved = scope?.asOf !== undefined && asOf !== scope.asOf;
      const witnesses = new Map(result.page.records.map(record => [record.id, record]));
      if (witnesses.size !== result.page.records.length) throw new Error("Writer's contract query repeated a record identity.");
      const pageRows: CollectionRow[] = [];
      for (const projected of result.records) {
        const witness = witnesses.get(projected.id);
        if (!witness || seen.has(projected.id) || seenPaths.has(witness.path)) throw new IndexDiagnostic("Writer's contract metadata identity changed or repeated.");
        let row: CollectionRow;
        if (scope) {
          const existing = scope.selected.get(projected.id);
          const identity = existing && scope.identities.get(existing.path);
          if (!existing || !identity || witness.path !== existing.path || witness.revision !== identity.revision) throw mismatch("Writer's contract metadata identity changed or repeated.");
          row = existing;
        } else {
          row = {path: witness.path, types: witness.types,
            ...(witness.mtime !== undefined ? {modified: new Date(witness.mtime).toISOString()} : {})};
        }
        const binding = schema.roles(row.types).get(domain);
        if (!binding?.active) {
          if (!scope && row.types.some(type => schema.isUnavailableType(type))) {seen.add(projected.id); seenPaths.add(witness.path); continue;}
          throw new IndexDiagnostic("Writer's contract metadata projection is ambiguous.");
        }
        const implementations = projected.implementations.filter(candidate => candidate.typeName === binding.name);
        const implementation = implementations[0];
        if (implementations.length !== 1 || !implementation) throw new IndexDiagnostic("Writer's contract metadata projection is ambiguous.");
        seen.add(projected.id); seenPaths.add(witness.path);
        // One invalid record stays listed without its projected fields;
        // it never blocks the rest of the collection.
        const classified = implementation.issues.some(issue => issue.severity === "error")
          ? row
          : {...row, contractFields: {...row.contractFields, [domain]: nativeObject(implementation.fields)}};
        rows.set(projected.id, classified);
        if (progress) pageRows.push(classified);
      }
      cursor = result.page.cursor;
      if (cursor) {
        if (cursors.has(cursor)) throw new IndexDiagnostic("Writer's contract metadata cursor repeated.");
        cursors.add(cursor);
      } else if (!result.page.complete) throw new IndexDiagnostic("Writer's contract metadata query is incomplete.");
      progress?.onPage(pageRows, Boolean(cursor));
    } while (cursor);
    if (scope && seen.size !== scope.selected.size) throw mismatch("Writer's contract metadata omitted an original record.");
    return rows;
  }
  /** A cold replica can be readable before it has received a newly linked ID.
   * Retry only absence, on collection activity and once at the fixed deadline. */
  async findLinkedRecord(id: string): Promise<RecordView | null> {
    await this.readyWatch();
    const deadline = performance.now() + 8_000;
    for (;;) {
      const activity = this.activity;
      const record = await this.client.find(id, {signal: this.signal});
      this.check();
      const remaining = deadline - performance.now();
      if (record || remaining <= 0) return record;
      await this.nextChange(activity, remaining);
      this.check();
    }
  }
  manuscriptBindings(): Promise<Result<readonly Binding[]>> {return this.safely(async () => this.bindingList((await this.schema()).schema, "manuscript"));}
  private bindingList(schema: CollectionSchema, domain: Domain): Binding[] {
    const found = schema.bindings(domain, true);
    if (!found.ok) throw new Error(found.message);
    return found.value;
  }
  private async binding(domain: Domain): Promise<Binding> {
    const first = this.bindingList((await this.schema()).schema, domain)[0];
    if (!first) throw new Error("Writer has no native type for this operation.");
    return first;
  }
  listManuscripts(options?: ManuscriptListOptions): Promise<Result<ManuscriptSummary[]>> {
    const onProgress = options?.onProgress;
    if (onProgress) this.manuscriptProgress.add(onProgress);
    return this.safely(async () => (await this.manuscripts()).manuscripts, "index").finally(() => {
      if (onProgress) this.manuscriptProgress.delete(onProgress);
    });
  }
  /** Fails with plain copy when every Writer type for the domain is unusable. */
  private available(schema: CollectionSchema, domain: Domain): void {
    const message = schema.unavailableMessage(domain);
    if (message) throw new OperationMessage(message);
  }
  index(): Promise<Result<CollectionIndex>> {return this.safely(async () => (await this.metadata()).store.index, "index");}
  library(): Promise<Result<LibraryEntry[]>> {return this.safely(async () => (await this.metadata()).store.library, "index");}
  annotationPaths(): Promise<Result<readonly string[]>> {return this.safely(async () => [...(await this.metadata()).store.annotations.keys()], "index");}
  annotationFields(path: string, types: readonly string[], frontmatter: JsonObject): Readonly<Record<string, string>> | null {
    if (!this.cachedSchema) return null;
    const { catalog, schema } = this.cachedSchema;
    const settings = catalog.settings;
    const keys = settings && typeof settings === "object" && !Array.isArray(settings) ? settings["explicit_type_keys"] : undefined;
    const names = new Set(types);
    // A damaged definition may no longer contribute its declared type to the SDK view.
    for (const key of Array.isArray(keys) ? keys : ["type", "types"]) {
      if (typeof key !== "string" || !(key in frontmatter)) continue;
      const declared = frontmatter[key];
      const values = Array.isArray(declared) ? declared : [declared];
      if (!values.length) return null;
      for (const value of values) {
        if (typeof value !== "string" || !value.trim()) return null;
        names.add(value);
      }
    }
    const resolved: string[] = [];
    for (const name of names) {
      const definition = catalog.types.find(type => type.name.toLowerCase() === name.toLowerCase());
      if (!definition || schema.unreadAnnotationTypes.has(definition.name)) return null;
      resolved.push(definition.name);
    }
    return this.cached?.store.annotations.get(path)?.fields ?? schema.annotationFields(resolved);
  }
  /** An annotation's or a comment's fields were projected with the collection
   * at the revision its identity records, so a body read at that revision
   * completes it: one request each, several at a time, or whole pages when
   * every record of the kind is wanted. */
  private bodyReader(identities: ReadonlyMap<string, RecordIdentity>, generation: number): ReadBodies {
    return (wanted, everything) => this.safely(async () => {
      const bodies = new Map<string, string>();
      const missing = new Map<string, string>();
      for (const path of wanted.keys()) {
        const identity = identities.get(path);
        if (!identity) throw new Error("Writer lost the original record identity.");
        const held = this.recordBodies.get(identity.id);
        if (held?.revision === identity.revision) bodies.set(path, held.body); else missing.set(path, identity.id);
      }
      const accept = (record: RecordView) => {
        const identity = identities.get(record.path); const entry = wanted.get(record.path);
        if (!entry || !missing.has(record.path)) return;
        if (!identity || record.id !== identity.id || record.revision !== identity.revision || !record.types.includes(entry.type) || !readable(record)) throw new OperationMessage("Writer's selected record changed or is protected.");
        const body = record.body ?? "";
        this.recordBodies.set(record.id, {revision: record.revision, body});
        bodies.set(record.path, body); missing.delete(record.path);
      };
      if (everything && missing.size >= BODY_PAGED_FROM) await this.pageBodies([...new Set([...wanted.values()].map(entry => entry.type))], generation, accept);
      const rest = [...missing];
      if (rest.length) {
        const records = await this.client.readMany(rest.map(([, id]) => id), {include: {body: true}, signal: this.signal}); this.check(generation);
        records.forEach((record, index) => {
          if (record.path !== rest[index]![0]) throw new OperationMessage("Writer's selected record changed or is protected.");
          accept(record);
        });
      }
      return bodies;
    }, "index");
  }
  /** Reads records of these types with their bodies, a page at a time. A
   * continuation that ends early (the collection changed, as on any save) is
   * started again once; after that, or from a producer that will not serve
   * these pages, what is still missing is left to single reads. */
  private async pageBodies(types: string[], generation: number, accept: (record: RecordView) => void): Promise<void> {
    let limit = this.bodyPage, restarted = false;
    for (;;) {
      try {
        for await (const page of this.client.pages({types, limit}, {include: {body: true}, signal: this.signal})) {
          this.check(generation);
          for (const record of page.records) accept(record);
        }
        this.bodyPage = limit;
        return;
      } catch (error) {
        if (!isMdbaseError(error)) throw error;
        this.check(generation);
        if (staleContinuation(error) && !restarted) restarted = true;
        else if (error.code === "too_large" && limit > BODY_PAGE_MIN) limit = Math.ceil(limit / 2);
        else return;
      }
    }
  }
  comments(scope?: readonly string[]): Promise<Result<CommentRecord[]>> {
    return this.safelyReadResult(async () => {
      const metadata = await this.metadata();
      this.available(metadata.schema, "comment");
      await this.answerFieldLinks(metadata.store, metadata.store.unansweredCommentLinks, metadata.generation);
      const result = await metadata.bodies.commentsForScope(scope); this.check(metadata.generation);
      return result;
    });
  }
  annotationCounts(): Promise<Result<ReadonlyMap<string, number>>> {
    return this.safelyReadResult(async () => {
      const metadata = await this.metadata();
      const links = await metadata.loadAnnotationSources();
      if (!links.ok) return links;
      const counts = metadata.store.annotationCounts(); this.check(metadata.generation);
      return ok(counts);
    });
  }
  annotationsForSource(path: string): Promise<Result<SourceAnnotation[]>> {
    return this.safelyReadResult(async () => {
      const metadata = await this.metadata();
      const links = await metadata.loadAnnotationSources();
      if (!links.ok) return links;
      const result = await metadata.bodies.annotationsForSource(path); this.check(metadata.generation);
      return result;
    });
  }
  allAnnotations(): Promise<Result<ReadonlyMap<string, SourceAnnotation[]>>> {
    return this.safelyReadResult(async () => {
      const metadata = await this.metadata();
      const links = await metadata.loadAnnotationSources();
      if (!links.ok) return links;
      const result = await metadata.bodies.allAnnotations(); this.check(metadata.generation);
      return result;
    });
  }
  readBody(path: string): Promise<Result<string>> {
    return this.safely(async () => {
      const metadata = await this.metadata(); const original = metadata.identities.get(path);
      if (!original) throw new Error("Writer cannot find this record in its native index.");
      const change = metadata.noteChanges.get(path);
      const record = await this.client.get(original.id, {include: {body: true}, signal: this.signal}); this.check(metadata.generation);
      // A note with a delivered edit has a newer revision than the index.
      // Read its confirmed bytes by ID, and reject if another change arrived
      // during the read or the record's path or types no longer match.
      const matches = change === undefined
        ? record.revision === original.revision && !metadata.noteChanges.has(path)
        : original.noteTypes !== undefined && sameTypes(original.noteTypes, record.types) && metadata.noteChanges.get(path) === change;
      if (record.id !== original.id || record.path !== path || !matches || !unprotected(record)) throw new Error("Writer's record changed or is protected.");
      return record.body ?? "";
    });
  }
  readFile(path: string): Promise<Result<Uint8Array>> {
    return this.safely(async () => {
      const metadata = await this.metadata(); const original = metadata.files.get(path);
      if (!original) throw new Error("Writer cannot find this file in its native index.");
      // A different file can invalidate discovery during the transfer. Pin this
      // read to its original file ID, path and digest in the current collection.
      const seen = await this.connection.files.get(original.id, {signal: this.signal}); this.check();
      if (seen.id !== original.id || seen.path !== path || seen.digest !== original.digest || seen.hold || seen.state === "pending_upload" || seen.confirmedSeq <= 0) throw new Error("Writer's file changed or is protected.");
      const bytes = await this.connection.files.download(seen, {signal: this.signal}); this.check();
      const current = await this.connection.files.get(original.id, {signal: this.signal}); this.check();
      if (current.id !== original.id || current.digest !== seen.digest || current.path !== path || current.hold || current.state === "pending_upload" || current.confirmedSeq <= 0 || bytes.byteLength !== current.size) throw new Error("Writer's downloaded file changed or is protected.");
      return bytes;
    });
  }
  /** Asks for files:add when it is not allowed yet. Starts the request before
   * any await, so Connect opens within the caller's gesture. */
  allowFileWrites(reason: string): Promise<Result<FileWriteAccess>> {
    const request = this.options.requestAccess;
    if (!request) return Promise.resolve(ok("allowed"));
    let asked: Promise<MdbaseAccessResult>;
    try {asked = request({files: ["add"]}, {reason: reason.slice(0, 140), signal: this.signal});}
    catch (error) {asked = Promise.reject(error);}
    return this.safely(async () => {
      const result = await asked;
      if (result.status === "unavailable") {
        throw new OperationMessage(result.reason === "private_relay"
          ? t`Approve this Private collection again to allow Writer to add images, then try again.`
          : t`Connect this collection before requesting file access.`);
      }
      if (result.status === "outcome_unknown") {
        throw new OperationMessage(t`Writer could not confirm file access. Check the collection’s permissions.`);
      }
      if (result.status !== "granted") return result.status;
      return result.actions.includes("add") ? "allowed" : "declined";
    });
  }
  /** Uploads a file at `path`, numbered when that is taken, and resolves once the
   * collection has confirmed it. The SDK classifies it by its extension. */
  writeFile(path: string, bytes: Uint8Array): Promise<Result<string>> {
    return this.safely(async () => {
      const target = await this.availableFilePath(path);
      try {
        const upload = await this.connection.files.upload(target, bytes, {signal: this.signal}); this.check();
        const file = await this.connection.files.settle(upload, {signal: this.signal}); this.check();
        return file.path;
      } catch (error) {
        if (isMdbaseError(error) && error.code === "forbidden") throw new OperationMessage(t`Writer is not allowed to add files to this collection.`);
        throw error;
      }
    });
  }
  private async availableFilePath(path: string): Promise<string> {
    for (let n = 1; n <= 20; n++) {
      const target = numberedPath(path, n);
      try {await this.connection.files.get({path: target}, {signal: this.signal}); this.check();}
      catch (error) {
        if (isMdbaseError(error) && error.code === "not_found") return target;
        throw error;
      }
    }
    throw new Error("Writer could not find an unused path.");
  }
  people(options: {fresh?: boolean} = {}): Promise<People> {
    // A failed check is never reused: the next caller (the panel's reload, or a new
    // comment about to be signed) checks again rather than writing it unsigned.
    if (!this.peopleJob || options.fresh || this.peopleFailed) {
      this.peopleFailed = false;
      const job = this.loadPeople(); this.peopleJob = job;
      void job.then(people => {if (this.peopleJob === job && people.signing?.kind === "unavailable") this.peopleFailed = true;});
    }
    return this.peopleJob;
  }
  private async loadPeople(): Promise<People> {
    let failure: unknown;
    for (const delay of [0, ...PEOPLE_RETRY_MS]) {
      try {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        this.check();
        const directory = await this.connection.people.directory({members: "omit", signal: this.signal}); this.check();
        return peopleFromDirectory(directory);
      } catch (error) {
        failure = error;
        // These are transient at startup: the SDK host's identity READ ends with its
        // collection control (aborted when that connection is replaced: `people_fenced`),
        // its one READ slot can be busy with launch readiness (`people_busy`), or the read
        // session can change. Look again, briefly, before saying the account is unchecked.
        // A refusal or an unknown failure is the answer.
        const transient = isMdbaseError(error) && ["unavailable", "unauthenticated", "cancelled", "rate_limited"].includes(error.code);
        if (!transient || this.signal.aborted || this.disposed) break;
      }
    }
    // Names only, never a substitute account/author or guessed identity.
    try {const names = (await this.metadata()).store.people; this.check(); return {names, signing: {kind: "unavailable", reason: "Writer could not check the account's person record."}};}
    catch {return {...NO_PEOPLE, signing: isMdbaseError(failure) && failure.code === "forbidden" ? {kind: "not-approved"} : {kind: "unavailable", reason: "Writer could not check the account's person record."}};}
  }
  reviewIdentityAccess(): Promise<Result<void>> {
    return this.safely(async () => {if (!this.options.authorize) throw new Error("Writer cannot request identity access here."); await this.options.authorize(); this.check(); this.peopleJob = undefined;});
  }
  private async write<T>(operation: () => Promise<T>, intent?: string): Promise<Result<T>> {
    if (this.writing) return fail("Writer is still confirming the original operation.");
    this.writing = true;
    try {
      return await this.safely(async () => {
        // A lost submit result never admits a fresh retry. Reconcile the same
        // captured MID through SDK receipt/read APIs; this click does no write.
        // A retry of the same creation re-sends its original intent, which lands once.
        if (this.unresolvedMutation && (intent === undefined || this.sdkIntent(intent) !== this.unresolvedIntent)) {
          const receipt = await this.client.awaitReceipt(this.unresolvedMutation, {timeoutMs: 5_000, signal: this.signal}); this.check();
          if (receipt.mutation !== this.unresolvedMutation) throw new Error("Writer lost the original receipt identity.");
          if (receipt.state === "rejected") {
            this.unresolvedMutation = this.unresolvedIntent = this.unresolvedDeleteId = undefined;
            throw new Error("Writer's original operation was rejected. Review it before starting another.");
          }
          await this.recovered(this.unresolvedMutation, receipt);
          this.unresolvedMutation = this.unresolvedIntent = this.unresolvedDeleteId = undefined;
          throw new Error("Writer recovered the original operation. Review it before starting another.");
        }
        return operation();
      });
    } finally {this.writing = false;}
  }
  private async recovered(mutationId: string, receipt: Receipt): Promise<void> {
    if (receipt.mutation !== mutationId || receipt.state !== "confirmed") throw new Error("Writer must recover the original operation before starting another.");
    if (this.unresolvedDeleteId !== undefined) {
      try {
        await this.client.get(this.unresolvedDeleteId, {signal: this.signal});
      } catch (error) {
        if (isMdbaseError(error) && error.code === "not_found") return;
        throw error;
      }
      throw new Error("Writer's original operation is protected or changed.");
    }
    if (!receipt.records?.length) throw new Error("Writer must recover the original operation before starting another.");
    for (const witnessed of receipt.records) {
      const current = await this.client.get(witnessed.id, {include: {document: true}, signal: this.signal}); this.check();
      if (!unprotected(current) || current.id !== witnessed.id || current.path !== witnessed.path
        || (witnessed.state.state === "confirmed" && current.revision !== witnessed.revision)) throw new Error("Writer's original operation is protected or changed.");
    }
  }
  private async availablePath(path: string): Promise<string> {
    for (let n = 1; n <= 20; n++) {
      const target = numberedPath(path, n);
      const found = await this.client.find({path: target}, {signal: this.signal}); this.check();
      if (!found) return target;
    }
    throw new Error("Writer could not find an unused path.");
  }
  private async nativeWrite(start: (ids: {mutationId: string} | {intent: string}) => Promise<Write>, intent?: string): Promise<Write> {
    // With an intent the SDK derives the MID; a retry of it keeps the one already captured.
    const ids = intent === undefined ? {mutationId: crypto.randomUUID()} : {intent};
    const mutationId = "mutationId" in ids ? ids.mutationId : intent === this.unresolvedIntent ? this.unresolvedMutation : undefined;
    this.unresolvedMutation = mutationId; this.unresolvedIntent = intent;
    try {
      const write = await start(ids);
      if (mutationId !== undefined && write.mutationId !== mutationId) throw new Error("Writer lost the original mutation identity.");
      this.unresolvedMutation = write.mutationId; this.check();
      return write;
    } catch (error) {
      if (isMdbaseError(error) && error.mutationId) {
        if (mutationId !== undefined && error.mutationId !== mutationId) throw new Error("Writer lost the original mutation identity.", {cause: error});
        this.unresolvedMutation = error.mutationId;
      }
      // Retain the captured original even for an untyped lost transport reply.
      // A receipt lookup, never a new submit, resolves the next user action.
      throw error;
    }
  }
  private async contractRecord(original: RecordView, contract: ContractSelector, usable: (record: RecordView) => boolean = unprotected): Promise<ContractRecordView> {
    const projected = await this.client.getContract(original.id, contract, {signal: this.signal}); this.check();
    const expected = (await this.schema()).schema.description.contracts.find(candidate => candidate.id === contract.id);
    const digest = manifestContractDigest(contract.id, contract.version);
    if (!expected || projected.id !== original.id || projected.path !== original.path || projected.revision !== original.revision
      || projected.contract.id !== contract.id || projected.contract.version !== contract.version || projected.contract.type !== contract.type
      || (digest !== undefined && !sameDigest(projected.contract.digest, digest))) throw new Error("Writer's contract record binding changed.");
    const current = await this.client.get(original.id, {include: {body: true, document: true}, signal: this.signal}); this.check();
    if (!usable(current) || current.id !== original.id || current.path !== original.path || current.revision !== original.revision) throw new Error("Writer's contract record changed or is protected.");
    return projected;
  }
  private async confirmed(write: Write, id: string, contract?: ContractSelector): Promise<RecordView> {
    await write.confirmed; this.check();
    if (write.receipt.mutation !== write.mutationId || write.receipt.state !== "confirmed") throw new Error("Writer lost the original confirmed receipt.");
    // A confirmed receipt may carry no records, so `write.records` can still be the
    // optimistic (pending) view from submit. It proves identity and path; the
    // confirmed read below proves protection and the current revision.
    const witnessed = write.records.find(record => record.id === id);
    if (!witnessed) throw new Error("Writer's original receipt did not name the record.");
    const current = await this.client.get(id, {include: {body: true, document: true}, signal: this.signal}); this.check();
    if (!unprotected(current) || current.id !== id || current.path !== witnessed.path
      || (witnessed.state.state === "confirmed" && current.revision !== witnessed.revision)) throw new Error("Writer's confirmed record changed or is protected.");
    if (contract) await this.contractRecord(current, contract);
    if (this.unresolvedMutation === write.mutationId) this.unresolvedMutation = this.unresolvedIntent = this.unresolvedDeleteId = undefined;
    return current;
  }
  private sdkIntent(intent: string): string {
    const attempt = this.creations.get(intent)?.attempt ?? 0;
    return attempt ? `${intent}/${attempt}` : intent;
  }
  private async create(path: string, body: string, frontmatter: JsonObject, contract?: ContractSelector, intent?: string): Promise<RecordView> {
    const creation = intent === undefined ? {attempt: 0} : this.creations.get(intent) ?? {attempt: 0};
    const target = creation.target ?? await this.availablePath(path); this.check();
    const id = creation.id ?? crypto.randomUUID();
    if (intent !== undefined) this.creations.set(intent, {...creation, id, target});
    const sdkIntent = intent === undefined ? undefined : this.sdkIntent(intent);
    // Exactly one submit. A taken path/unknown outcome is not a fresh retry.
    const fields = nativeWriteFields(frontmatter);
    const write = await this.nativeWrite(ids => this.client.create({id, path: target, body, frontmatter: fields, ...(contract ? {contract} : {})}, {...ids, signal: this.signal, include: {body: true, document: true}}), sdkIntent);
    this.check();
    try {return await this.confirmed(write, id, contract);}
    catch (error) {
      // Nothing landed: the action's next retry is a fresh create under a renewed intent.
      if (intent !== undefined && write.state === "rejected") {
        this.creations.set(intent, {attempt: creation.attempt + 1});
        if (this.unresolvedMutation === write.mutationId) this.unresolvedMutation = this.unresolvedIntent = undefined;
      }
      throw error;
    }
  }
  createManuscript(input: NewManuscript): Promise<Result<string>> {
    return this.write(async () => {
      const library = input.starter ? (await this.metadata()).store.library : [];
      const body = manuscriptBody(input.starter, library[0]?.key);
      // A new manuscript says how its sections are numbered (Quarto's setting);
      // one without the setting keeps Writer's earlier numbering.
      const frontmatter = {title: input.title, template: input.template, csl: input.style, "number-sections": true};
      return this.createManuscriptRecord(`manuscripts/${manuscriptSlug(input.title)}.md`, body, frontmatter, input.intent);
    }, input.intent);
  }
  importManuscript(input: ImportedManuscript): Promise<Result<string>> {
    return this.write(() => this.createManuscriptRecord(input.path, input.body, input.frontmatter, input.intent), input.intent);
  }
  /**
   * A manuscript record: the contract's fields go through the contract, in the
   * version the collection's manuscript type implements, and settings that
   * version does not define, or the type does not map, become the record's own
   * fields in a second write.
   */
  private async createManuscriptRecord(path: string, body: string, frontmatter: JsonObject, intent?: string): Promise<string> {
    const binding = await this.binding("manuscript");
    const contract = {...(await this.schema()).schema.contract("manuscript"), type: binding.name};
    const fields: JsonObject = {};
    const rest: JsonObject = {};
    for (const [key, value] of Object.entries(frontmatter)) {
      if (value === undefined) continue;
      const field = Object.hasOwn(binding.fields, key) ? contractField(contract.version, key, value) : undefined;
      if (field) fields[key] = field.value;
      else rest[key] = value;
    }
    const created = await this.create(path, body, fields, contract, intent);
    if (created.body !== body) throw new Error("Writer's manuscript readback differs from the original operation.");
    if (Object.keys(rest).length) {
      const write = await this.nativeWrite(ids => this.client.update(created, {patch: nativeWriteFields(rest), ifRevision: created.revision}, {...ids, signal: this.signal, include: {body: true, document: true}}));
      await this.confirmed(write, created.id);
    }
    this.cachedManuscripts = undefined;
    return created.path;
  }
  createRecord(path: string, body: string, intent?: string): Promise<Result<string>> {
    return this.write(async () => {const created = await this.create(path, body, {}, undefined, intent); if (created.body !== body) throw new Error("Writer's record readback differs from the original operation."); return created.path;}, intent);
  }
  deleteDocument(path: string): Promise<Result<void>> {
    return this.write(async () => {
      let original: RecordView;
      try {
        original = await this.client.get({path}, {signal: this.signal});
      } catch (error) {
        if (isMdbaseError(error) && error.code === "not_found") throw new OperationMessage(t`This document has already been deleted.`);
        throw error;
      }
      this.check();
      if (!unprotected(original)) throw new Error("Writer's document is protected or has unresolved changes.");
      this.unresolvedDeleteId = original.id;
      let write: Write;
      try {
        write = await this.nativeWrite(ids => this.client.delete(original, {...ids, ifRevision: original.revision, signal: this.signal}));
      } catch (error) {
        if (isMdbaseError(error) && error.code !== "outcome_unknown" && !error.mutationId) {
          this.unresolvedMutation = this.unresolvedIntent = this.unresolvedDeleteId = undefined;
          if (error.code === "forbidden" || error.reason === "capability_missing") throw new OperationMessage(t`Writer does not have permission to delete documents in this collection.`);
          if (error.code === "conflict") throw new OperationMessage(t`This document changed elsewhere. Reload and try again.`);
          if (error.code === "not_found") throw new OperationMessage(t`This document has already been deleted.`);
        }
        throw error;
      }
      this.check();
      try {
        await write.confirmed;
      } catch (error) {
        if (write.state === "rejected") {
          if (this.unresolvedMutation === write.mutationId) this.unresolvedMutation = this.unresolvedIntent = this.unresolvedDeleteId = undefined;
          if (isMdbaseError(error)) {
            if (error.code === "forbidden" || error.reason === "capability_missing") throw new OperationMessage(t`Writer does not have permission to delete documents in this collection.`);
            if (error.code === "conflict") throw new OperationMessage(t`This document changed elsewhere. Reload and try again.`);
            if (error.code === "not_found") throw new OperationMessage(t`This document has already been deleted.`);
          }
        }
        throw error;
      }
      this.check();
      if (write.receipt.mutation !== write.mutationId || write.receipt.state !== "confirmed") throw new Error("Writer lost the original confirmed receipt.");
      if (this.unresolvedMutation === write.mutationId) this.unresolvedMutation = this.unresolvedIntent = this.unresolvedDeleteId = undefined;
      this.cachedManuscripts = undefined;
      this.cached = undefined;
    });
  }
  adoptManuscript(path: string): Promise<Result<string>> {
    return this.write(async () => {
      const binding = await this.binding("manuscript");
      const original = await this.client.get({path}, {include: {body: true, document: true}, signal: this.signal}); this.check();
      if (!unprotected(original) || original.document === undefined) throw new Error("Writer's note is protected or lacks its full source.");
      if (original.types.length && !original.types.includes(binding.name)) throw new Error("Writer can only use notes with no type as manuscripts. This note already has a type.");
      const contract = {...(await this.schema()).schema.contract("manuscript"), type: binding.name};
      const patch = {title: titleFromNote(path, original.body ?? "")};
      const write = await this.nativeWrite(ids => this.client.update(original, {contract, promote: true, patch, ifRevision: original.revision}, {...ids, signal: this.signal, include: {body: true, document: true}}));
      const current = await this.confirmed(write, original.id, contract);
      if (current.body !== original.body || !current.types.includes(binding.name)) throw new Error("Writer's adopted note did not confirm the original content and type.");
      return current.path;
    });
  }
  createComment(input: NewComment): Promise<Result<CommentRecord>> {
    return this.write(async () => {
      const binding = await this.binding("comment"); const now = new Date();
      const fields = newCommentFields(input, now, (await this.people()).me?.link); this.check();
      const body = input.text.trim() ? `${input.text.trim()}\n` : "";
      const contract = {...commentContract, type: binding.name};
      const current = await this.create(commentPath(now), body, nativeWriteFields(fields), contract, input.intent);
      const projected = await this.contractRecord(current, contract);
      const comment = commentFromRecord(current.path, nativeObject(projected.fields), current.body ?? "");
      if (!comment || current.body !== body) throw new Error("Writer's comment could not be confirmed from its native readback.");
      return comment;
    }, input.intent);
  }
  changeComment(comment: CommentRecord, change: CommentChange): Promise<Result<CommentRecord>> {
    return this.write(async () => {
      const metadata = await this.metadata(); const identity = metadata.identities.get(comment.path);
      if (!identity) throw new Error("Writer lost the original comment identity.");
      const original = await this.client.get(identity.id, {include: {body: true, document: true}, signal: this.signal}); this.check();
      if (!unprotected(original) || original.document === undefined || original.path !== comment.path) throw new Error("Writer's original comment is protected or has moved.");
      const binding = this.bindingList(metadata.schema, "comment").find(candidate => original.types.includes(candidate.name));
      if (!binding) throw new Error("Writer's comment lost its native contract binding.");
      const contract = {...commentContract, type: binding.name};
      const projected = await this.contractRecord(original, contract);
      const currentComment = commentFromRecord(original.path, nativeObject(projected.fields), original.body ?? "");
      if (!currentComment || JSON.stringify(currentComment) !== JSON.stringify(comment)) throw new Error("Writer's comment changed before this operation.");
      const {fields, body} = changeFields(currentComment, change, new Date(), (await this.people()).me?.link); this.check();
      const patch = nativeWriteFields(fields);
      const write = await this.nativeWrite(ids => this.client.update(original, {contract, patch, ...(body !== undefined ? {body} : {}), ifRevision: original.revision}, {...ids, signal: this.signal, include: {body: true, document: true}}));
      const current = await this.confirmed(write, original.id, contract);
      const nextView = await this.contractRecord(current, contract);
      const next = commentFromRecord(current.path, nativeObject(nextView.fields), current.body ?? "");
      if (!next) throw new Error("Writer's changed comment could not be confirmed from native readback.");
      return next;
    });
  }
  onExternalChange(listener: (paths: readonly string[]) => void): () => void {this.external.add(listener); return () => {this.external.delete(listener);};}
  onCollectionChange(listener: (delta: CollectionDelta) => void): () => void {this.collection.add(listener); return () => {this.collection.delete(listener);};}
  flushChanges(): Promise<Result<void>> {return this.safely(async () => {await this.readyWatch();}, "index");}
  reconcile(): Promise<Result<void>> {this.invalidate([]); return this.flushChanges();}
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; ++this.watchEpoch; clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined;
    this.signal.removeEventListener("abort", this.abort); this.stopWatchState(); this.watch();
    this.lifetime.abort(); if (this.ownedRecords) this.records.dispose();
    this.external.clear(); this.collection.clear(); this.manuscriptProgress.clear();
    this.cachedSchema = undefined; this.cachedManuscripts = undefined; this.cached = undefined; this.recordBodies.clear();
  }
}
