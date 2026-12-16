import { t } from "@lingui/core/macro";
import { diagnosticMessage } from "../i18n/diagnostics.js";
import { applySuggestion, bodyHash, linkPath, targetFor, type CommentChange, type CommentRecord, type CommentThread } from "@mdbase-dev/ui/comments";
// One open manuscript: its record sessions, the compile worker, and a single
// snapshot the UI renders from.
//
// The manuscript and chapters with active edits have SDK sessions. Other
// embeds are plain reads refreshed by the collection watch. Every
// content change is forwarded to the worker, which assembles and typesets
// the whole manuscript and reports which embedded records it still needs.
import { isMdbaseError, type JsonObject, type RecordView as NativeRecord } from "@mdbase-dev/sdk";
import { ManuscriptAssembler, translateRecord, type WriterRecord, type AssemblyInput, type AssemblyInspection } from "@mdbase-writer/core";
import { MalformedFigureError, materialize } from "@mdbase-writer/core/materialize";
import { quartoProject, type QuartoProjectOptions } from "@mdbase-writer/core/quarto-project";
import { BUNDLED_LAYOUT_NAMES } from "@mdbase-writer/core/layouts";
import { annotationQuoteBody } from "@mdbase-writer/core/annotation-body";
import { ANNOTATION_TYPE, isAnnotation } from "@mdbase-writer/core/annotations";
import { answerEntries, linkOccurrence, type LinkTarget } from "@mdbase-writer/core/links";
import { IMAGE_EXTENSION, PathIndex, pathIndex, TEXT_FILE_EXTENSION } from "@mdbase-writer/core/records";
import { STYLES } from "@mdbase-writer/core/styles";

import { NO_PEOPLE, type NewComment, type People } from "../backend/comments.js";
import { indexProblem, recordProblem } from "../backend/index-problem.js";
import { fail, manuscriptSlug, manuscriptFrontmatter, ok, type ManuscriptBinding, type LibraryEntry, type CollectionDelta, type FileWriteAccess, type ReadProblem, type RecordLease, type RecordSessionSnapshot, type Result, type SourceAnnotation, type WriterBackend } from "../backend/types.js";
import { toLocal } from "../backend/comments.js";
import { UserFacingError, errorMessage, fetchChecked, limitConcurrency, mapConcurrent } from "../async.js";
import { DraftStore, draftFrontmatter, draftPatch, type LocalDraft } from "./drafts.js";
import { CompileClient, takeCompileClient } from "../compile/client.js";
import type { CompileResult, LinksByRecord, WriterDiagnostic } from "../compile/protocol.js";
import { loadStyles } from "../compile/styles.js";
import { preparePandoc, toDocx } from "../export/pandoc.js";
import { wordStyles } from "../export/word-styles.js";
import { zip } from "../export/zip.js";
import { appendEmbed, chapterEmbeds, moveEmbed } from "./chapters.js";
import { CollectionLinks } from "./links.js";

/** Source record path → citekey. */
const librarySourceKeys = new WeakMap<readonly LibraryEntry[], ReadonlyMap<string, string>>();
export function sourceKeys(library: readonly LibraryEntry[]): ReadonlyMap<string, string> {
  let keys = librarySourceKeys.get(library);
  if (!keys) { keys = new Map(library.map((e) => [e.path, e.key])); librarySourceKeys.set(library, keys); }
  return keys;
}

export type SessionSnapshot = RecordSessionSnapshot;

export interface RecordView {
  readonly path: string;
  readonly snapshot: Pick<SessionSnapshot, "body" | "frontmatter" | "record" | "state" | "dirty" | "remote" | "problem">;
  readonly localSaved?: boolean;
}

export type LoadState = { readonly phase: "loading" | "ready" | "failed"; readonly problem?: string; readonly details?: string | undefined };
const LOADING: LoadState = { phase: "loading" };
const READY: LoadState = { phase: "ready" };
const failedLoad = ({ message, details }: ReadProblem): LoadState => ({ phase: "failed", problem: message, details });
type MetadataDomain = "indexLoad" | "libraryLoad" | "annotationsLoad";
class MetadataUnavailable extends UserFacingError {}
const INITIAL_EMBED_GRACE_MS = 150;

export interface WorkspaceSnapshot {
  readonly main: string;
  readonly phase: "loading" | "ready" | "failed";
  readonly indexLoad: LoadState;
  readonly libraryLoad: LoadState;
  readonly annotationsLoad: LoadState;
  readonly commentsLoad: LoadState;
  readonly problem?: string | undefined;
  readonly previewProblem?: string | undefined;
  readonly draftProblem?: string | undefined;
  readonly recoveredDrafts: ReadonlyMap<string, LocalDraft>;
  readonly assetProblems: ReadonlyMap<string, string>;
  readonly recordProblems: ReadonlyMap<string, string>;
  readonly records: ReadonlyMap<string, RecordView>;
  readonly result?: CompileResult;
  /** The latest artifact that compiled (kept while later edits have errors). */
  readonly artifact?: Uint8Array;
  readonly artifactRevision?: number;
  readonly library: readonly LibraryEntry[];
  readonly recordPaths: readonly string[];
  readonly filePaths: readonly string[];
  readonly recordIndex: PathIndex;
  readonly fileIndex: PathIndex;
  /** Where links written in the manuscript's records lead, as the collection answered; replaced as answers arrive. */
  readonly links: ReadonlyMap<string, ReadonlyMap<string, LinkTarget | null>>;
  /** Records the collection lists as Reader annotations (an embedded one is a quotation). */
  readonly annotationPaths: ReadonlySet<string>;
  readonly annotationVersion: number;
  /** Increases as images and other files load, so views drawing them redraw. */
  readonly assetVersion: number;
  readonly compiling: boolean;
  readonly pendingSettings: boolean;
  /** Every comment in the collection; the UI keeps those on this manuscript's records. */
  readonly comments: readonly CommentRecord[];
  /** Why comments could not be loaded (a collection not set up for them, say). */
  readonly commentsProblem?: string | undefined;
  readonly people: People;
}

export function discoveredDiagnostics(diagnostics: readonly WriterDiagnostic[], snapshot: Pick<WorkspaceSnapshot, "indexLoad" | "libraryLoad" | "annotationsLoad">): readonly WriterDiagnostic[] {
  return diagnostics.filter((d) => !d.metadata || snapshot[`${d.metadata}Load`].phase === "ready");
}

/** A passage chosen to comment on: the body it was chosen in and its UTF-16 range. */
export interface CommentDraft {
  readonly record: string;
  readonly body: string;
  readonly from: number;
  readonly to: number;
}

export class ManuscriptWorkspace {
  private compile = takeCompileClient();
  private previewInitialized = false;
  private previewBlockedByMetadata = false;
  private compileCleanups: (() => void)[] = [];
  private bindings: readonly ManuscriptBinding[] = [];
  private readonly drafts: DraftStore;
  private linkedDraft: LocalDraft | undefined;
  private readonly deviceDrafts = new Map<string, LocalDraft>();
  private readonly stagedSettings = new Map<string, Partial<JsonObject>>();
  private readonly assetBytes = new Map<string, Uint8Array>();
  /** Object URLs of images shown in the editor, revoked when the manuscript closes. */
  private readonly imageUrls = new Map<string, string>();
  private readonly assetJobs = new Map<string, Promise<void>>();
  private readonly assetAttempts = new Map<string, number>();
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly leases = new Map<string, { lease: RecordLease; unsubscribe: () => void; flushing: number }>();
  private activeChapter: string | undefined;
  private requestedChapter: string | undefined;
  private readonly readSlot = limitConcurrency(4);
  private readonly reading = new Map<string, Promise<boolean>>();
  private readonly opening = new Map<string, Promise<boolean>>();
  private readonly assemblyRecords = new Map<string, WriterRecord>();
  /** One intent per unconfirmed comment (by its content): a retry after a lost reply re-sends it, so it lands once. */
  private readonly commentIntents = new Map<string, string>();
  private readonly translations = new Map<string, { body: string; translated: ReturnType<typeof translateRecord> }>();
  private orderInputs?: Pick<WorkspaceSnapshot, "records" | "links" | "annotationPaths">;
  private missingChapter: string | undefined;
  private lastOrder: readonly string[] = [];
  private lastChapters: readonly (string | null)[] = [];
  private lastDependencyDiagnostics: readonly WriterDiagnostic[] = [];
  private readonly requestedAssets = new Set<string>();
  /** Collection text files loaded for the settings (a .csl style, a layout, bibliography files). */
  private readonly texts = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly cleanups: (() => void)[] = [];
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private commentsTimer: ReturnType<typeof setTimeout> | undefined;
  private current: WorkspaceSnapshot;
  private workerLibrary = new Map<string, LibraryEntry["item"]>();
  private workerFilePaths: ReadonlySet<string> = new Set();
  /** Whether the collection's index shows as failed because it could not answer about links. */
  private linksFailed = false;
  /** Where links lead: the collection's answers, asked as the manuscript needs them. */
  private readonly links = new CollectionLinks(
    (from, occurrences) => this.backend.resolveLinks(from, occurrences),
    () => this.current.fileIndex,
    (changed, reset) => this.onLinks(changed, reset),
  );
  private workerAnnotationPaths: ReadonlySet<string> = new Set();
  private workerSourceKeys: ReadonlyMap<string, string> = new Map();
  private commentsScope = "";
  // Bound to this original workspace/collection. Refreshes retain the last
  // complete snapshot; a new workspace starts with no ready discovery.
  private readonly readyMetadata = new Set<MetadataDomain>();
  private metadataJobs: Partial<Record<MetadataDomain, Promise<void>>> = {};
  private metadataGeneration = 0;
  private commentsGeneration = 0;
  private annotationGeneration = 0;
  private disposed = false;

  constructor(
    private readonly backend: WriterBackend,
    readonly main: string,
    private readonly linkedId?: string,
  ) {
    this.drafts = new DraftStore(backend.draftNamespace ?? `${backend.kind}:${backend.collectionName}`);
    this.current = { main, phase: "loading", indexLoad: LOADING, libraryLoad: LOADING, annotationsLoad: LOADING, commentsLoad: LOADING, records: new Map(), library: [], recordPaths: [], filePaths: [], recordIndex: new PathIndex([]), fileIndex: new PathIndex([]), links: new Map(), annotationPaths: new Set(), annotationVersion: 0, assetVersion: 0, compiling: true, pendingSettings: false, comments: [], people: NO_PEOPLE, recoveredDrafts: new Map(), assetProblems: new Map(), recordProblems: new Map() };
    this.followCompiler();
    this.cleanups.push(backend.onExternalChange((paths) => this.onExternalChange(paths)));
    if (backend.onCollectionChange) this.cleanups.push(backend.onCollectionChange((delta) => this.onCollectionChange(delta)));
    // Linking a person record happens in another tab (mdbase Editor): look again on return.
    if (typeof window !== "undefined") {
      const onFocus = () => {
        if (this.hasUnsavedChanges() || [...this.current.records.values()].some(record => record.snapshot.state === "saved_on_device")) void this.retrySave();
        if (this.current.people.signing?.kind === "linked" || Date.now() - this.peopleCheckedAt < 5_000) return;
        void this.refreshPeople();
      };
      const onUnload = (event: BeforeUnloadEvent) => {
        if (!this.hasUnsavedChanges()) return;
        event.preventDefault();
        event.returnValue = "";
      };
      const onOnline = () => {
        void this.retrySave();
        if (this.current.phase === "ready" && this.current.previewProblem && !this.previewBlockedByMetadata) {
          void this.retryPreview();
        } else void this.retryAssets();
      };
      window.addEventListener("focus", onFocus);
      window.addEventListener("beforeunload", onUnload);
      window.addEventListener("online", onOnline);
      this.cleanups.push(() => {
        window.removeEventListener("focus", onFocus);
        window.removeEventListener("beforeunload", onUnload);
        window.removeEventListener("online", onOnline);
      });
    }
    void this.start();
  }

  /** Whether this is a real collection or the demo. */
  get setupStatus() { return this.backend.setupStatus; }

  get kind(): WriterBackend["kind"] {
    return this.backend.kind;
  }

  /** The namespace this browser keeps local state for the collection under (drafts, recents). */
  get namespace(): string {
    return this.backend.draftNamespace ?? `${this.backend.kind}:${this.backend.collectionName}`;
  }

  getSnapshot = (): WorkspaceSnapshot => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<WorkspaceSnapshot>): void {
    if (this.disposed) return;
    for (const domain of ["indexLoad", "libraryLoad", "annotationsLoad"] as const) {
      if (patch[domain]?.phase === "ready") this.readyMetadata.add(domain);
    }
    if (patch.recordPaths) patch = { ...patch, recordIndex: pathIndex(patch.recordPaths) };
    if (patch.filePaths) patch = { ...patch, fileIndex: pathIndex(patch.filePaths) };
    this.current = { ...this.current, ...patch };
    for (const l of this.listeners) l();
  }

  private followCompiler(): void {
    this.compileCleanups = [
      this.compile.onResult((result) => this.onResult(result)),
      this.compile.onUnanswered((links) => void this.answerCompiler(links)),
      this.compile.onFailure((message) => this.update({ previewProblem: message, compiling: false })),
    ];
  }

  private async start(): Promise<void> {
    if (!this.leases.has(this.main)) {
      const recovered = this.current.recoveredDrafts.get(this.main) ?? this.drafts.read(this.main);
      if (recovered) this.update({ recoveredDrafts: new Map(this.current.recoveredDrafts).set(this.main, recovered) });
    }
    try {
      this.loadMetadata();
      const bindings = await this.backend.manuscriptBindings?.();
      if (bindings && !bindings.ok) throw new Error(bindings.message);
      if (this.disposed) return;
      this.bindings = bindings?.ok ? bindings.value : [];
      const opened = await this.open(this.main);
      if (this.current.phase === "failed") return;
      this.update({ phase: opened ? "ready" : "failed", compiling: opened && !this.current.previewProblem });
      if (!opened) return;
      // Fonts/styles/renderer availability must not prevent writing or saving.
      void this.initializePreview();
      void this.loadComments();
    } catch (error) {
      this.update({ phase: "failed", problem: errorMessage(error), compiling: false });
    }
  }

  async retryOpen(): Promise<void> {
    this.update({ phase: "loading", problem: undefined });
    await this.start();
  }

  private loadMetadata(fresh = false): void {
    if (!fresh && Object.keys(this.metadataJobs).length) return;
    const generation = ++this.metadataGeneration;
    const jobs: Record<MetadataDomain, () => Promise<void>> = {
      indexLoad: () => this.loadIndex(generation),
      libraryLoad: () => this.loadLibrary(generation),
      annotationsLoad: () => this.loadAnnotationPaths(generation),
    };
    for (const domain of Object.keys(jobs) as MetadataDomain[]) {
      if (!fresh && this.metadataJobs[domain]) continue;
      if (!this.readyMetadata.has(domain)) this.update({ [domain]: LOADING });
      // Keep ready data (or a genuine refresh failure) until the new complete
      // result replaces data and readiness together. Export still waits on jobs.
      // A superseded load must not overwrite a newer snapshot.
      const job = jobs[domain]();
      this.metadataJobs[domain] = job;
    }
  }

  private async loadIndex(generation: number): Promise<void> {
    const { recordPaths, filePaths } = this.current;
    try {
      const index = await this.backend.index();
      if (generation !== this.metadataGeneration || this.disposed) return;
      if (recordPaths !== this.current.recordPaths || filePaths !== this.current.filePaths) return;
      if (!index.ok) return this.update({ indexLoad: failedLoad(index) });
      this.update({ ...(index.value.recordPaths !== this.current.recordPaths ? { recordPaths: index.value.recordPaths } : {}), ...(index.value.filePaths !== this.current.filePaths ? { filePaths: index.value.filePaths } : {}), indexLoad: READY });
      this.sendCollection();
      void this.links.refresh();
      for (const record of this.assemblyRecords.values()) this.openEmbeds(record.path, record.body);
    } catch (error) { if (generation === this.metadataGeneration && recordPaths === this.current.recordPaths && filePaths === this.current.filePaths) this.update({ indexLoad: failedLoad(indexProblem(error)) }); }
  }

  private async loadLibrary(generation: number): Promise<void> {
    try {
      const library = await this.backend.library();
      if (generation !== this.metadataGeneration || this.disposed) return;
      if (!library.ok) return this.update({ libraryLoad: failedLoad(library) });
      this.update({ library: library.value, libraryLoad: READY });
      this.sendLibrary();
      this.sendQuotations();
    } catch (error) { if (generation === this.metadataGeneration) this.update({ libraryLoad: failedLoad(indexProblem(error)) }); }
  }

  private async metadata(annotations = true, index = true): Promise<void> {
    this.loadMetadata();
    for (;;) {
      const generation = this.metadataGeneration;
      await Promise.all(annotations ? Object.values(this.metadataJobs) : [index ? this.metadataJobs.indexLoad : undefined, this.metadataJobs.libraryLoad]);
      if (this.disposed || generation === this.metadataGeneration) break;
    }
    if (this.disposed) throw new UserFacingError(t`The manuscript was closed.`);
    // Annotation discovery is optional: a real failure is visible, not a preview/export gate.
    for (const domain of (index ? ["indexLoad", "libraryLoad"] : ["libraryLoad"]) as MetadataDomain[]) {
      const state = this.current[domain];
      if (state.phase !== "ready") throw new MetadataUnavailable(state.problem ?? t`Collection metadata is still loading.`, state.details);
    }
  }

  async retryMetadata(): Promise<void> {
    await this.backend.reconcile?.();
    this.loadMetadata(true);
    await this.metadata();
    if (this.current.previewProblem) await this.retryPreview();
  }

  private previewNeedsIndex(): boolean {
    const record = this.current.records.get(this.main)?.snapshot;
    const translated = record && this.translated(this.main, record.body);
    const template = record?.frontmatter["template"], style = record?.frontmatter["csl"];
    return !translated || translated.includes.length > 0 || translated.images.length > 0
      || template !== undefined && !BUNDLED_LAYOUT_NAMES.includes(String(template))
      || style !== undefined && !STYLES.some((s) => s.id === style);
  }

  private async initializePreview(): Promise<void> {
    const client = this.compile;
    try {
      // Compiler assets and CSL can load while the collection is enumerated.
      client.send({ type: "prepare", baseUrl: import.meta.env.BASE_URL });
      const record = this.current.records.get(this.main)?.snapshot;
      if (this.current.indexLoad.phase === "loading" && record) {
        client.send({ type: "prepare-citations", frontmatter: record.frontmatter });
      }
      await this.metadata(false, false);
      // A self-contained manuscript needs CSL, not every collection path. Never
      // resolve an embed/image/custom asset against a partial basename index.
      // Recheck after the awaits: the user may have added a dependency meanwhile.
      if (this.previewNeedsIndex()) {
        await this.metadata(false);
        if (this.reading.size > 0 || this.opening.size > 0) {
          // Let chapter opens already in flight join the first typeset. A slow
          // chapter can still arrive after the first preview.
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              Promise.all([...this.reading.values(), ...this.opening.values()]),
              new Promise<void>((resolve) => { timer = setTimeout(resolve, INITIAL_EMBED_GRACE_MS); }),
            ]);
          } finally { clearTimeout(timer); }
        }
      }
      // Annotation identities follow through sendQuotations; diagnostics remain gated.
      if (this.disposed || client !== this.compile) return;
      client.send({ type: "init", library: this.current.library.map((e) => e.item), baseUrl: import.meta.env.BASE_URL });
      this.previewInitialized = true;
      this.workerLibrary = new Map(this.current.library.map((e) => [e.key, e.item]));
      this.workerFilePaths = this.current.fileIndex;
      this.workerAnnotationPaths = new Set(); this.workerSourceKeys = new Map();
      client.send({ type: "collection", filePaths: this.current.filePaths });
      client.send({ type: "links", entries: answerEntries(this.links.current), reset: true });
      client.send({ type: "main", path: this.main });
      client.send({ type: "records", upsert: [...this.assemblyRecords.values()] });
      this.sendQuotations();
      this.sendAssets([...this.assetBytes]);
    } catch (error) {
      if (this.disposed || client !== this.compile) return;
      this.previewBlockedByMetadata = error instanceof MetadataUnavailable;
      this.update({ previewProblem: errorMessage(error), compiling: false });
    }
  }

  async retryPreview(): Promise<void> {
    if (this.disposed || this.current.phase !== "ready") return;
    for (const cleanup of this.compileCleanups) cleanup();
    this.compile.terminate();
    this.compile = new CompileClient();
    this.previewInitialized = false;
    this.previewBlockedByMetadata = false;
    this.followCompiler();
    this.update({ previewProblem: undefined, compiling: true });
    await this.initializePreview();
    await this.retryAssets();
  }

  private fieldsFor(types: readonly string[]): Readonly<Record<string, string>> {
    return this.bindings.find((binding) => types.includes(binding.name))?.fields ?? {};
  }

  canonicalFields(frontmatter: JsonObject, types: readonly string[]): JsonObject {
    return manuscriptFrontmatter(frontmatter, this.fieldsFor(types));
  }

  private peopleCheckedAt = 0;
  /** Order of people checks: a check never replaces the result of one started after it. */
  private peopleRequested = 0;
  private peopleShown = 0;

  /** The account's people, or undefined when a later check has already been shown. */
  private async checkPeople(options?: { fresh?: boolean }): Promise<People | undefined> {
    const request = ++this.peopleRequested;
    this.peopleCheckedAt = Date.now();
    const people = await this.backend.people(options);
    if (request < this.peopleShown) return undefined;
    this.peopleShown = request;
    return people;
  }

  /** Checks the account against the collection's person records again. */
  async refreshPeople(): Promise<void> {
    const people = await this.checkPeople({ fresh: true });
    if (people && !this.disposed) this.update({ people });
  }

  /** Asks Connect to approve Writer again (to allow the identity permission), then checks the account. */
  async reviewIdentityAccess(): Promise<Result<void>> {
    if (!this.backend.reviewIdentityAccess) return fail(t`Writer cannot ask for access here.`);
    const reviewed = await this.backend.reviewIdentityAccess();
    if (reviewed.ok) await this.refreshPeople();
    return reviewed;
  }

  /** Learns which records are annotations, and tells the worker how to cite them. */
  private async loadAnnotationPaths(generation: number): Promise<void> {
    const annotationGeneration = ++this.annotationGeneration;
    try {
      const annotations = await this.backend.annotationPaths();
      if (this.disposed || generation !== this.metadataGeneration || annotationGeneration !== this.annotationGeneration) return;
      if (!annotations.ok) return this.update({ annotationsLoad: failedLoad(annotations) });
      const paths = new Set(annotations.value);
      const changed = paths.size !== this.current.annotationPaths.size || [...paths].some((p) => !this.current.annotationPaths.has(p));
      this.update({ annotationPaths: paths, annotationVersion: this.current.annotationVersion + Number(changed), annotationsLoad: READY });
    } catch (error) {
      if (generation !== this.metadataGeneration || annotationGeneration !== this.annotationGeneration) return;
      this.update({ annotationsLoad: failedLoad(indexProblem(error)) });
    } finally {
      if (!this.disposed && generation === this.metadataGeneration && annotationGeneration === this.annotationGeneration) {
        this.refreshEmbedRecords();
        this.sendQuotations();
      }
    }
  }

  private refreshEmbedRecords(): void {
    for (const [path, view] of this.current.records) {
      const held = this.leases.get(path);
      if (held) this.onSession(path, held.lease.session.getSnapshot());
      else this.onRead(view.snapshot.record);
    }
  }

  private sendCollection(): void {
    if (!this.previewInitialized) return;
    const files = this.current.fileIndex;
    const fileUpsert = [...files].filter((p) => !this.workerFilePaths.has(p)), fileRemove = [...this.workerFilePaths].filter((p) => !files.has(p));
    if (fileUpsert.length || fileRemove.length) this.compile.send({ type: "collection-delta", fileUpsert, fileRemove });
    this.workerFilePaths = files;
  }

  /** New answers about links: shown at once, and given to the compiler. */
  private onLinks(changed: readonly [string, string, LinkTarget | null][], reset: boolean): void {
    if (this.disposed) return;
    // A link the collection could not answer is not known to be missing.
    const problem = this.links.problem;
    const recovered = !problem && this.linksFailed;
    this.linksFailed = Boolean(problem);
    this.update({ links: this.links.current, ...(problem ? { indexLoad: failedLoad(problem) } : recovered ? { indexLoad: READY } : {}) });
    if (this.previewInitialized && (changed.length || reset)) this.compile.send({ type: "links", entries: changed, reset });
  }

  /** The compiler waits for these links: ask the collection, then answer it (also with answers it missed). */
  private async answerCompiler(links: LinksByRecord): Promise<void> {
    const client = this.compile;
    await this.links.ask(links);
    if (this.disposed || client !== this.compile) return;
    const answers = this.links.current;
    client.send({ type: "links", entries: links.flatMap(([from, occurrences]) => occurrences.map((occurrence) => [from, occurrence, answers.get(from)?.get(occurrence) ?? null] as const)) });
  }

  private sendLibrary(): void {
    if (!this.previewInitialized) return;
    const library = new Map(this.current.library.map((e) => [e.key, e.item]));
    const upsert = [...library].filter(([key, item]) => this.workerLibrary.get(key) !== item && JSON.stringify(this.workerLibrary.get(key)) !== JSON.stringify(item)).map(([, item]) => item);
    const remove = [...this.workerLibrary.keys()].filter((key) => !library.has(key));
    if (upsert.length || remove.length) this.compile.send({ type: "library-delta", upsert, remove });
    this.workerLibrary = library;
  }

  private sendQuotations(): void {
    if (!this.previewInitialized) return;
    const annotations = this.current.annotationPaths, keys = sourceKeys(this.current.library);
    const annotationUpsert = [...annotations].filter((p) => !this.workerAnnotationPaths.has(p)), annotationRemove = [...this.workerAnnotationPaths].filter((p) => !annotations.has(p));
    const sourceUpsert = [...keys].filter(([path, key]) => this.workerSourceKeys.get(path) !== key), sourceRemove = [...this.workerSourceKeys.keys()].filter((p) => !keys.has(p));
    if (annotationUpsert.length || annotationRemove.length || sourceUpsert.length || sourceRemove.length) this.compile.send({ type: "quotations-delta", annotationUpsert, annotationRemove, sourceUpsert, sourceRemove });
    this.workerAnnotationPaths = annotations; this.workerSourceKeys = keys;
  }

  async loadComments(): Promise<void> {
    const generation = ++this.commentsGeneration;
    const scope = this.readingOrder();
    this.commentsScope = scope.join("\u0000");
    this.update({ commentsLoad: LOADING });
    try {
      const [comments, checked] = await Promise.all([this.backend.comments(scope), this.checkPeople()]);
      if (this.disposed || generation !== this.commentsGeneration) return;
      const people = checked ? { people: checked } : {};
      this.update(comments.ok ? { comments: comments.value, commentsProblem: undefined, commentsLoad: READY, ...people } : { commentsProblem: comments.message, commentsLoad: failedLoad(comments), ...people });
    } catch (error) {
      if (generation !== this.commentsGeneration) return;
      const problem = indexProblem(error);
      this.update({ commentsProblem: problem.message, commentsLoad: failedLoad(problem) });
    }
  }

  isEditing(path: string): boolean { return this.leases.has(path); }

  async activateChapter(path: string): Promise<boolean> {
    this.requestedChapter = path;
    const opened = this.leases.has(path) || await this.open(path);
    if (this.requestedChapter !== path || this.disposed) {
      this.releaseIdle(path);
      return false;
    }
    if (opened) {
      const previous = this.activeChapter;
      this.activeChapter = path;
      if (previous && previous !== path) this.releaseIdle(previous);
    }
    return opened;
  }

  private releaseIdle(path: string): void {
    const held = this.leases.get(path);
    if (!held || path === this.main || path === this.activeChapter || path === this.requestedChapter || this.disposed
      || this.current.recoveredDrafts.has(path) || this.stagedSettings.has(path) || held.flushing) return;
    const snapshot = held.lease.session.getSnapshot();
    if (snapshot.dirty || snapshot.state !== "saved") return;
    this.leases.delete(path);
    held.unsubscribe();
    held.lease.release();
  }

  private loadChapter(path: string): Promise<boolean> {
    if (this.leases.has(path)) return Promise.resolve(true);
    if (path === this.main || this.activeChapter === path) return this.open(path);
    const existing = this.reading.get(path);
    if (existing) return existing;
    if (this.current.records.has(path)) return Promise.resolve(true);
    if (this.drafts.read(path)) return this.open(path);
    const current = () => !this.disposed && this.reading.get(path) === job && !this.leases.has(path);
    const job: Promise<boolean> = this.readSlot(async () => {
      // Defer until the job has been registered, including when a mock throws.
      await Promise.resolve();
      if (!current()) return false;
      try {
        const record = await this.backend.records.read(path);
        if (!current()) return false;
        this.clearRecordProblem(path);
        this.onRead(record);
        return true;
      } catch (error) {
        if (current()) this.recordFailed(path, error);
        return false;
      }
    }).finally(() => { if (this.reading.get(path) === job) this.reading.delete(path); });
    this.reading.set(path, job);
    return job;
  }

  private onRead(record: NativeRecord): void {
    this.publishRecord(record.path, { record, body: record.body ?? "", frontmatter: record.frontmatter,
      state: record.state.state === "confirmed" ? "saved" : "saved_on_device", dirty: false, problem: null, remote: null }, false);
  }

  /** Invalidate before reading so an export cannot use a superseded chapter. */
  private refreshReads(changes: readonly string[]): void {
    const paths = changes.length ? changes : [...new Set([...this.current.records.keys(), ...this.reading.keys(), ...this.current.recordProblems.keys()])];
    const changed = paths.filter(path => !this.leases.has(path) &&
      (this.current.records.has(path) || this.reading.has(path) || this.current.recordProblems.has(path)));
    if (!changed.length) return;
    const records = new Map(this.current.records);
    for (const path of changed) {
      records.delete(path);
      this.reading.delete(path);
      this.assemblyRecords.delete(path);
    }
    this.update({ records });
    if (this.previewInitialized) this.compile.send({ type: "records", upsert: [], remove: changed });
    for (const path of changed) void this.loadChapter(path);
  }

  /** Opens (once) and follows the session for a record. */
  private open(path: string): Promise<boolean> {
    if (this.leases.has(path)) return Promise.resolve(true);
    const existing = this.opening.get(path);
    if (existing) return existing;
    const job = this.openRecord(path).finally(() => this.opening.delete(path));
    this.opening.set(path, job);
    return job;
  }

  private async openRecord(path: string): Promise<boolean> {
    const recovered = this.current.recoveredDrafts.get(path) ?? this.drafts.read(path);
    if (recovered) this.update({ recoveredDrafts: new Map(this.current.recoveredDrafts).set(path, recovered) });
    try {
      const opened = await this.backend.records.open(path, { autosave: { idleMs: 1_000 }, timeoutMs: 15_000 });
      if (!opened.ok) throw new UserFacingError(recordProblem(opened.problem));
      if (this.disposed) { opened.value.release(); return false; }
      const { session } = opened.value;
      if (!this.matchesLink(path, session.getSnapshot())) {
        opened.value.release();
        throw new UserFacingError(t`Couldn’t open this manuscript`);
      }
      if (recovered) {
        const saved = session.getSnapshot();
        if (saved.body === recovered.body && JSON.stringify(saved.frontmatter) === JSON.stringify(recovered.frontmatter)) {
          if (saved.state === "saved") this.discardDraft(path);
          else if (saved.state === "saved_on_device") {
            this.deviceDrafts.set(path, recovered);
            this.clearRecoveredDraft(path);
          }
        }
      }
      const unsubscribe = session.subscribe(() => this.onSession(path, session.getSnapshot()));
      this.reading.delete(path);
      this.leases.set(path, { lease: opened.value, unsubscribe, flushing: 0 });
      this.clearRecordProblem(path);
      const raw = session.getSnapshot();
      const prior = this.current.records.get(path)?.snapshot;
      // Acquiring a lease for content already displayed need not invalidate
      // the entire manuscript's outline, statistics and search inputs.
      if (recovered || raw.state !== "saved" || prior?.state !== "saved" || raw.dirty ||
        prior.record.id !== raw.record.id || prior.record.revision !== raw.record.revision || prior.body !== raw.body) {
        this.onSession(path, raw);
      }
      return true;
    } catch (error) {
      this.recordFailed(path, error);
      return false;
    }
  }

  private clearRecordProblem(path: string): void {
    if (!this.current.recordProblems.has(path)) return;
    const recordProblems = new Map(this.current.recordProblems);
    recordProblems.delete(path);
    this.update({ recordProblems });
  }

  private recordFailed(path: string, error: unknown): void {
    const message = error instanceof UserFacingError ? error.message : recordProblem(isMdbaseError(error) ? error : { code: "internal" });
    this.update({ recordProblems: new Map(this.current.recordProblems).set(path, message), ...(path === this.main ? { problem: message } : {}) });
  }

  async retryRecords(): Promise<void> {
    await mapConcurrent([...this.current.recordProblems.keys()], 4, (path) => this.loadChapter(path));
  }

  /** Project once before a session body enters either the compile worker or an export. */
  private assemblyRecord(path: string, snapshot: RecordView["snapshot"], annotationFields: Readonly<Record<string, string>> | null | undefined): WriterRecord {
    const record = { path, body: snapshot.body, frontmatter: snapshot.frontmatter };
    const quotation = Boolean(annotationFields?.["source"]) || snapshot.record.types.includes(ANNOTATION_TYPE) || isAnnotation(record, this.current.annotationPaths);
    // A backend without schema information can classify other embeds only after discovery.
    const unknown = annotationFields === undefined && path !== this.main && !quotation && this.current.annotationsLoad.phase !== "ready";
    if (annotationFields === null || unknown) return { path, body: "", frontmatter: {}, annotation: "unavailable" };
    return quotation ? { ...record, body: annotationQuoteBody(record.body), annotation: "quotation" } : record;
  }

  private matchesLink(path: string, snapshot: SessionSnapshot): boolean {
    if (!this.linkedId || path !== this.main) return true;
    const matches = (record: NativeRecord) => record.id === this.linkedId &&
      this.bindings.some(binding => record.types.includes(binding.name));
    // In a conflict the base can still be a manuscript after the remote changed type.
    return matches(snapshot.record) && (!snapshot.remote || matches(snapshot.remote));
  }

  private onSession(path: string, raw: SessionSnapshot): void {
    if (this.disposed) return;
    if (!this.matchesLink(path, raw)) {
      // Stop before persistDraft can clear the last valid draft or the new
      // document can reach the editor, preview or a later settings flush.
      const held = this.leases.get(path);
      if (!held) return;
      this.leases.delete(path);
      held.unsubscribe();
      const recoveredDrafts = new Map(this.current.recoveredDrafts);
      const draft = recoveredDrafts.get(path) ?? this.linkedDraft;
      // The SDK retains dirty conflicts across release. Once the draft is
      // backed up, detach it from the converted record without writing to it.
      if (raw.state === "conflict" && raw.remote && draft && draft === this.linkedDraft && draft.body === raw.body && this.drafts.write(path, draft)) {
        try { held.lease.session.resolve({ keep: "theirs" }); }
        catch { /* An unsettled mutation remains owned by SDK recovery. */ }
      }
      held.lease.release();
      if (draft) recoveredDrafts.set(path, draft);
      this.stagedSettings.delete(path);
      this.deviceDrafts.delete(path);
      this.assemblyRecords.delete(path);
      const records = new Map(this.current.records);
      records.delete(path);
      this.update({ phase: "failed", problem: t`Check your connection and access. The record may have been deleted or may no longer be a manuscript.`, compiling: false,
        records, recoveredDrafts, pendingSettings: this.stagedSettings.size > 0 });
      return;
    }
    this.publishRecord(path, raw, this.persistDraft(path, raw));
    // Let an in-flight flush deliver its receipt before releasing the adapter.
    if (path !== this.main && path !== this.activeChapter && raw.state === "saved") {
      setTimeout(() => this.releaseIdle(path), 0);
    }
  }

  private publishRecord(path: string, raw: RecordView["snapshot"], localSaved: boolean): void {
    const annotationFields = this.backend.annotationFields?.(path, raw.record.types, raw.frontmatter);
    const annotation = raw.state !== "deleted" && annotationFields?.["source"] && !this.current.annotationPaths.has(path) ? { annotationPaths: new Set([...this.current.annotationPaths, path]) } : {};
    const snapshot = { ...raw, frontmatter: manuscriptFrontmatter(raw.frontmatter, { ...annotationFields, ...this.fieldsFor(raw.record.types) }) };
    const records = new Map(this.current.records);
    records.set(path, { path, snapshot, localSaved });
    // Forward only content changes; save-state transitions don't need a compile.
    const prior = this.assemblyRecords.get(path);
    const record = this.assemblyRecord(path, snapshot, annotationFields);
    const deleted = snapshot.state === "deleted";
    const unchanged = prior?.body === record.body && prior.annotation === record.annotation
      && JSON.stringify(prior.frontmatter) === JSON.stringify(record.frontmatter);
    if (deleted ? !prior : unchanged) {
      this.update({ records, ...annotation });
      if (annotation.annotationPaths) this.sendQuotations();
      return;
    }
    if (deleted) this.assemblyRecords.delete(path);
    else this.assemblyRecords.set(path, record);
    // One update per edit: each re-renders the whole workspace.
    this.update({ records, ...annotation, compiling: !this.current.previewProblem });
    if (this.previewInitialized) this.compile.send(snapshot.state === "deleted" ? { type: "records", upsert: [], remove: [path] } : { type: "records", upsert: [record] });
    if (annotation.annotationPaths) this.sendQuotations();
    // Opening chapters must not depend on a healthy compiler or renderer.
    this.openEmbeds(path, record.body);
    if (this.current.phase === "ready" && this.commentsScope !== this.readingOrder().join("\u0000")) {
      clearTimeout(this.commentsTimer);
      this.commentsTimer = setTimeout(() => void this.loadComments(), 50);
    }
  }

  private openEmbeds(path: string, body: string): void {
    if (!body.includes("![[") && !body.includes("{{<")) return;
    const occurrences = this.translated(path, body).includes.map((embed) => linkOccurrence(embed.target, embed.wikilink));
    if (!occurrences.length) return;
    void this.links.ask([[path, occurrences]]).then(() => {
      if (this.disposed) return;
      for (const occurrence of occurrences) {
        const target = this.links.current.get(path)?.get(occurrence);
        if (target?.kind === "record" && !this.current.recordProblems.has(target.path)) void this.loadChapter(target.path);
      }
    });
  }

  /** The record an embed leads to: undefined until the collection has answered, then null when it names none. */
  private embedTarget(from: string, target: string, wikilink = true): string | null | undefined {
    return this.linkedRecord(from, linkOccurrence(target, wikilink));
  }

  /**
   * The record a link written in `from` leads to, as the collection answered
   * (`occurrence` as `linkOccurrence` writes it): null when it names none, and
   * undefined until the collection answers. The snapshot's `links` changes then.
   */
  linkedRecord(from: string, occurrence: string): string | null | undefined {
    const answer = this.links.target(from, occurrence);
    return answer === undefined ? undefined : answer?.kind === "record" ? answer.path : null;
  }

  /** The record an embed in `from` leads to (see {@link linkedRecord}). */
  embeddedRecord(from: string, target: string): string | null | undefined {
    return this.embedTarget(from, target);
  }

  private translated(path: string, body: string) {
    const known = this.translations.get(path);
    if (known?.body === body) return known.translated;
    const translated = translateRecord(body);
    this.translations.set(path, { body, translated });
    return translated;
  }

  readingOrder(): readonly string[] {
    const { records, links, annotationPaths } = this.current;
    if (this.orderInputs?.records === records && this.orderInputs.links === links && this.orderInputs.annotationPaths === annotationPaths) return this.lastOrder;
    this.missingChapter = undefined;
    const order: string[] = [];
    const seen = new Set<string>();
    const visit = (path: string) => {
      if (seen.has(path)) return;
      seen.add(path);
      const view = this.current.records.get(path);
      if (path !== this.main && this.isQuotation(path)) return;
      order.push(path);
      if (!view || view.snapshot.state === "deleted") this.missingChapter ??= path;
      if (!view || (!view.snapshot.body.includes("![[") && !view.snapshot.body.includes("{{<"))) return;
      for (const embed of this.translated(path, view.snapshot.body).includes) {
        const target = this.embedTarget(path, embed.target, embed.wikilink);
        if (target) visit(target);
        else this.missingChapter ??= embed.target;
      }
    };
    visit(this.main);
    this.orderInputs = { records, links, annotationPaths };
    if (order.length !== this.lastOrder.length || order.some((path, index) => path !== this.lastOrder[index])) this.lastOrder = order;
    return this.lastOrder;
  }

  /** Includes unresolved embeds and nested chapters still waiting for their text. */
  firstUnavailableChapter(): string | undefined {
    this.readingOrder();
    return this.missingChapter;
  }

  private persistDraft(path: string, raw: SessionSnapshot): boolean {
    if (this.current.recoveredDrafts.has(path)) return false;
    const staged = this.stagedSettings.get(path);
    let onDevice = this.deviceDrafts.get(path);
    if (raw.state === "saved_on_device") {
      const prior = this.current.records.get(path)?.snapshot;
      if (!onDevice && !prior?.dirty) return false;
      const base = onDevice ?? this.drafts.read(path);
      const previousRecord = prior?.record ?? raw.record;
      const draft: LocalDraft = {
        version: 1, body: raw.body, frontmatter: draftFrontmatter(raw.frontmatter, staged),
        baseBody: base?.baseBody ?? previousRecord.body ?? "", baseFrontmatter: base?.baseFrontmatter ?? previousRecord.frontmatter,
        revision: base?.revision ?? previousRecord.revision, updated: new Date().toISOString(),
      };
      this.deviceDrafts.set(path, draft);
      return this.storeDraft(path, draft);
    }
    if (onDevice && raw.state === "saved") {
      this.deviceDrafts.delete(path);
      // The SDK can adopt a new confirmed body after a pending write rolls
      // back. Give the writer both versions before clearing the local backup.
      const localBodyChanged = onDevice.body !== onDevice.baseBody;
      const fieldsChangedElsewhere = Object.entries(draftPatch(onDevice)).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(raw.frontmatter[key]));
      if ((localBodyChanged && onDevice.body !== raw.body) || fieldsChangedElsewhere) {
        const recovered = { ...onDevice, body: localBodyChanged ? onDevice.body : raw.body };
        const stored = this.storeDraft(path, recovered);
        this.update({ recoveredDrafts: new Map(this.current.recoveredDrafts).set(path, recovered) });
        return stored;
      }
    }
    if (raw.state === "conflict" && raw.dirty) {
      this.deviceDrafts.delete(path);
      onDevice = undefined;
    }
    if (onDevice && !raw.dirty && raw.state !== "saved") return this.storeDraft(path, onDevice);
    if (staged || raw.dirty || raw.state === "conflict" || raw.state === "error" || raw.state === "deleted" && raw.body !== raw.record.body) {
      const draft: LocalDraft = {
        version: 1, body: raw.body, frontmatter: draftFrontmatter(raw.frontmatter, staged),
        baseBody: onDevice?.baseBody ?? raw.record.body ?? "", baseFrontmatter: onDevice?.baseFrontmatter ?? raw.record.frontmatter,
        revision: onDevice?.revision ?? raw.record.revision, updated: new Date().toISOString(),
      };
      if (onDevice && raw.state !== "saved") this.deviceDrafts.set(path, draft);
      return this.storeDraft(path, draft);
    }
    if (path === this.main) this.linkedDraft = undefined;
    this.drafts.remove(path);
    return false;
  }

  private storeDraft(path: string, draft: LocalDraft): boolean {
    if (this.linkedId && path === this.main) this.linkedDraft = draft;
    const stored = this.drafts.write(path, draft);
    if (!stored) this.update({ draftProblem: t`Local draft backup is unavailable (browser storage may be full or blocked). Download your draft before leaving if saving fails.` });
    return stored;
  }

  private onResult(result: CompileResult): void {
    const previous = this.current.result;
    if (previous) {
      const labels = result.labels.length === previous.labels.length && result.labels.every((label, index) => label === previous.labels[index])
        ? previous.labels : result.labels;
      const references = result.references.length === previous.references.length && result.references.every((reference, index) => {
        const other = previous.references[index];
        return reference.key === other?.key && reference.text === other.text;
      }) ? previous.references : result.references;
      result = { ...result, labels, references };
    }
    this.update({ result, compiling: false, ...(result.artifact ? { artifact: result.artifact, artifactRevision: result.revision } : {}) });
    for (const path of result.unloaded) if (!this.current.recordProblems.has(path)) void this.loadChapter(path);
    const wanted = result.neededAssets.filter((a) => !this.requestedAssets.has(a));
    if (wanted.length) void this.loadAssets(wanted);
  }

  private sendAssets(files: readonly [string, Uint8Array][]): void {
    // Initialization sends the latest snapshots; don't start a compiler timeout while discovery waits.
    if (!this.previewInitialized) return;
    // Retain original bytes for preview retries and frozen exports.
    const copies: [string, Uint8Array][] = files.map(([path, bytes]) => [path, bytes.slice()]);
    if (copies.length) this.compile.send({ type: "assets", files: copies }, copies.map(([, bytes]) => bytes.buffer));
  }

  private async loadAssets(paths: readonly string[]): Promise<void> {
    await mapConcurrent(paths, 4, (path) => {
      const existing = this.assetJobs.get(path);
      if (existing) return existing;
      this.requestedAssets.add(path);
      const job = this.loadAsset(path).finally(() => this.assetJobs.delete(path));
      this.assetJobs.set(path, job);
      return job;
    });
  }

  private async loadAsset(path: string): Promise<void> {
    const attempt = (this.assetAttempts.get(path) ?? 0) + 1;
    this.assetAttempts.set(path, attempt);
    try {
      const read = await this.backend.readFile(path);
      if (!read.ok) throw new UserFacingError(read.message);
      if (this.disposed) return;
      this.assetAttempts.delete(path);
      this.assetBytes.set(path, read.value);
      const shown = this.imageUrls.get(path);
      if (shown) { URL.revokeObjectURL(shown); this.imageUrls.delete(path); }
      if (TEXT_FILE_EXTENSION.test(path)) this.texts.set(path, new TextDecoder().decode(read.value));
      const assetProblems = new Map(this.current.assetProblems);
      assetProblems.delete(path);
      this.update({ assetProblems, assetVersion: this.current.assetVersion + 1 });
      this.sendAssets([[path, read.value]]);
    } catch (error) {
      if (this.disposed) return;
      const message = error instanceof UserFacingError ? error.message : recordProblem(isMdbaseError(error) ? error : { code: "internal" });
      this.update({ assetProblems: new Map(this.current.assetProblems).set(path, message) });
      // Two bounded retries for transient failures; afterwards a visible Retry remains.
      if (attempt < 3) {
        const timer = setTimeout(() => {
          this.retryTimers.delete(timer);
          if (!this.disposed && this.current.assetProblems.has(path)) void this.loadAssets([path]);
        }, 500 * 2 ** (attempt - 1));
        this.retryTimers.add(timer);
      }
    }
  }

  async retryAssets(): Promise<void> {
    const paths = [...this.current.assetProblems.keys()];
    for (const path of paths) this.assetAttempts.delete(path);
    await this.loadAssets(paths);
  }

  /** Failures belong to the same Markdown ranges as the missing dependency. */
  dependencyDiagnostics(): readonly WriterDiagnostic[] {
    const diagnostics: WriterDiagnostic[] = [];
    if (this.current.indexLoad.phase !== "ready") return diagnostics;
    if (!this.current.assetProblems.size && !this.current.recordProblems.size) return diagnostics;
    for (const [path, view] of this.current.records) {
      // Both a Markdown image and a chapter embed start with "![". A problem
      // in another chapter should not reparse an edited chapter of plain prose.
      if (!view.snapshot.body.includes("![")) continue;
      const translated = this.translated(path, view.snapshot.body);
      for (const image of translated.images) {
        const target = this.links.target(path, linkOccurrence(image.target, image.wikilink));
        const problem = target?.kind === "file" && this.current.assetProblems.get(target.path);
        if (problem) diagnostics.push({ record: path, from: image.from, to: image.to, severity: "error" as const, origin: "writer" as const, message: t`Image could not be loaded: ${problem}` });
      }
      for (const embed of translated.includes) {
        const target = this.embedTarget(path, embed.target, embed.wikilink);
        const problem = target && this.current.recordProblems.get(target);
        if (problem) diagnostics.push({ record: path, from: embed.from, to: embed.to, severity: "error" as const, origin: "writer" as const, message: t`Chapter could not be loaded: ${problem}` });
      }
    }
    // Edits without embeds often leave this list unchanged. Keep the same
    // diagnostics for the outline and editor in that case.
    const previous = this.lastDependencyDiagnostics;
    if (diagnostics.length === previous.length && diagnostics.every((diagnostic, index) => {
      const other = previous[index]!;
      return diagnostic.record === other.record && diagnostic.from === other.from &&
        diagnostic.to === other.to && diagnostic.message === other.message;
    })) return previous;
    return this.lastDependencyDiagnostics = diagnostics;
  }

  private onCollectionChange(delta: CollectionDelta): void {
    if (delta.problem) { this.update({ indexLoad: { phase: "failed", problem: delta.problem } }); return; }
    if (delta.reset || delta.paths.length) this.refreshReads(delta.paths);
    if (delta.reset) {
      // Native resets also carry content changes with unchanged membership.
      // Keep unrelated save echoes from reloading expanded quotation bodies.
      if (!delta.paths.length || delta.paths.some(path => this.current.annotationPaths.has(path))) this.update({ annotationVersion: this.current.annotationVersion + 1 });
      void this.refreshCollection(); return;
    }
    const indexChanged = delta.index && (delta.index.recordPaths !== this.current.recordPaths || delta.index.filePaths !== this.current.filePaths);
    if (delta.index || delta.library) this.update({ ...(delta.index ? { ...(indexChanged ? { recordPaths: delta.index.recordPaths, filePaths: delta.index.filePaths } : {}), indexLoad: READY } : {}), ...(delta.library ? { library: delta.library, libraryLoad: READY } : {}) });
    if (indexChanged) {
      this.sendCollection();
      void this.links.refresh();
      for (const record of this.assemblyRecords.values()) this.openEmbeds(record.path, record.body);
    }
    if (delta.library) { this.sendLibrary(); this.sendQuotations(); }
    if (delta.annotations) {
      this.update({ annotationVersion: this.current.annotationVersion + 1 });
      this.metadataJobs.annotationsLoad = this.loadAnnotationPaths(this.metadataGeneration);
    }
    if (delta.comments || indexChanged) {
      clearTimeout(this.commentsTimer);
      this.commentsTimer = setTimeout(() => void this.loadComments(), 50);
    }
  }

  private onExternalChange(paths: readonly string[]): void {
    if (this.backend.onCollectionChange) {
      const assets = paths.filter((p) => this.requestedAssets.has(p));
      if (assets.length) void this.loadAssets(assets);
      return;
    }
    this.refreshReads(paths);
    if (!paths.length) {
      this.update({ annotationVersion: this.current.annotationVersion + 1 });
      void this.refreshCollection();
      return;
    }
    const annotations = new Set(paths.filter((path) => this.current.annotationPaths.has(path)));
    if (annotations.size) {
      this.update({ annotationVersion: this.current.annotationVersion + 1, ...(!this.readyMetadata.has("annotationsLoad") ? { annotationsLoad: LOADING } : {}) });
      this.metadataJobs.annotationsLoad = this.loadAnnotationPaths(this.metadataGeneration);
    }
    // An image, style or template the document uses changed: send its new bytes.
    const assets = paths.filter((p) => this.requestedAssets.has(p));
    if (assets.length) void this.loadAssets(assets);
    // A comment changed elsewhere (or our own write, echoed): only comments need reloading.
    const comments = new Set(this.current.comments.map((c) => c.path));
    if (paths.some((p) => comments.has(p))) {
      clearTimeout(this.commentsTimer);
      this.commentsTimer = setTimeout(() => void this.loadComments(), 300);
    }
    // Record sessions follow their own records (including ones still opening).
    if (paths.every((p) => this.leases.has(p) || this.opening.has(p) || this.requestedAssets.has(p) || comments.has(p) || annotations.has(p))) return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refreshCollection(), 2_000);
  }

  private async refreshCollection(): Promise<void> {
    this.refreshEmbedRecords();
    this.loadMetadata(true);
    void this.loadComments();
    await Promise.all([this.metadataJobs.indexLoad, this.metadataJobs.libraryLoad]);
    // Watch recovery republishes discovery. An interrupted preview must
    // consume that new snapshot even if the writer never presses Retry.
    if (this.previewBlockedByMetadata && this.current.libraryLoad.phase === "ready"
      && (this.current.indexLoad.phase === "ready" || !this.previewNeedsIndex())) await this.retryPreview();
  }

  setBody(path: string, body: string): void {
    if (this.current.recoveredDrafts.has(path)) return;
    this.leases.get(path)?.lease.session.setBody(body);
  }

  /** Whether a record is a Reader annotation (embedded, a quotation). */
  isQuotation(path: string): boolean {
    // An unreadable embed is withheld from output. Its chapter slot still belongs to the editor.
    return this.current.annotationPaths.has(path) || this.assemblyRecords.get(path)?.annotation === "quotation";
  }

  /** Whether an embed in the manuscript is a chapter (not a quotation). */
  private isChapter = (target: string): boolean => {
    const path = this.embedTarget(this.main, target);
    return !path || !this.isQuotation(path);
  };

  /** The record each of the manuscript's chapter embeds resolves to (null when none does), in order. */
  chapterPaths(): readonly (string | null)[] {
    const body = this.current.records.get(this.main)?.snapshot.body ?? "";
    const chapters = chapterEmbeds(body).flatMap(({ target }) => {
      const path = this.embedTarget(this.main, target) ?? null;
      return path && this.isQuotation(path) ? [] : [path];
    });
    if (chapters.length !== this.lastChapters.length || chapters.some((path, index) => path !== this.lastChapters[index])) this.lastChapters = chapters;
    return this.lastChapters;
  }

  /** Whether the collection has yet to say where some of the manuscript's embeds lead (they are then asked about). */
  chaptersPending(): boolean {
    const body = this.current.records.get(this.main)?.snapshot.body ?? "";
    return chapterEmbeds(body).reduce((pending, { target }) => this.embedTarget(this.main, target) === undefined || pending, false);
  }

  /** Moves the manuscript's chapter embed at index `from` to index `to`. */
  moveChapter(from: number, to: number): void {
    const body = this.current.records.get(this.main)?.snapshot.body;
    if (body !== undefined) this.setBody(this.main, moveEmbed(body, from, to, this.isChapter));
  }

  /**
   * Creates a record for a new chapter beside the existing chapters (or in
   * chapters/) and embeds it after the last one. Resolves to its path.
   */
  async addChapter(title: string, intent?: string): Promise<Result<string>> {
    const name = title.trim();
    if (!name) return fail(t`A chapter needs a title.`);
    if (!this.leases.has(this.main)) return fail(t`The manuscript is still opening.`);
    this.loadMetadata();
    if (this.current.indexLoad.phase === "loading") {
      await new Promise<void>(resolve => {
        const stop = this.subscribe(() => {
          if (!this.disposed && this.current.indexLoad.phase === "loading") return;
          stop();
          resolve();
        });
      });
    }
    if (this.disposed) return fail(t`The manuscript was closed.`);
    if (this.current.indexLoad.phase !== "ready") return fail(this.current.indexLoad.problem ?? t`Collection metadata is still loading.`);
    const first = this.chapterPaths().find((p): p is string => Boolean(p));
    const folder = first?.includes("/") ? first.slice(0, first.lastIndexOf("/")) : "chapters";
    const created = await this.backend.createRecord(`${folder}/${manuscriptSlug(name)}.md`, `# ${name}\n\n`, intent);
    if (!created.ok) return created;
    const path = created.value;
    // The index learns the new record (no need to list the collection again), so the embed resolves.
    const recordPaths = [...this.current.recordPaths, path];
    this.update({ recordPaths });
    // A new record can change where other links lead, too.
    await this.links.refresh();
    // Make the new chapter available before the preview has typeset its embed.
    const opened = this.loadChapter(path);
    const body = this.current.records.get(this.main)?.snapshot.body ?? "";
    this.setBody(this.main, appendEmbed(body, path.replace(/\.md$/i, ""), this.isChapter));
    await opened;
    return ok(path);
  }

  /**
   * Gives a chapter a new title: in its frontmatter when it has one there,
   * otherwise in the heading that opens it (what the outline shows).
   */
  async renameChapter(path: string, title: string): Promise<Result<void>> {
    const name = title.trim();
    if (!name) return fail(t`A chapter needs a title.`);
    if (!await this.open(path)) return fail(this.current.recordProblems.get(path) ?? t`The chapter is not open.`);
    const view = this.current.records.get(path);
    if (!view || view.snapshot.state === "deleted") return fail(t`The chapter is not open.`);
    if (typeof view.snapshot.frontmatter["title"] === "string") {
      this.patchFrontmatter(path, { title: name });
      this.releaseIdle(path);
      return ok(undefined);
    }
    const body = view.snapshot.body;
    const heading = /^(#\s+)(.+?)(\s*\{[^}]*\})?\s*$/m.exec(body);
    if (heading && heading.index !== undefined) {
      const line = `${heading[1]}${name}${heading[3] ?? ""}`;
      this.setBody(path, `${body.slice(0, heading.index)}${line}${body.slice(heading.index + heading[0].length)}`);
    } else this.setBody(path, `# ${name}\n\n${body}`);
    this.releaseIdle(path);
    return ok(undefined);
  }

  /** Whether the collection accepts files, so a figure can be stored from the editor. */
  get canStoreFiles(): boolean {
    return typeof this.backend.writeFile === "function";
  }

  /** Call synchronously from the user's gesture before choosing or storing images
   * (see {@link WriterBackend.allowFileWrites}). */
  allowFileWrites(reason: string): Promise<Result<FileWriteAccess>> {
    return this.backend.allowFileWrites ? this.backend.allowFileWrites(reason) : Promise.resolve(ok("allowed"));
  }

  /**
   * Stores an image in the collection, next to the manuscript's other figures
   * (its `figures` folder unless one is already used), and resolves to its
   * path. The index learns the file at once, so the figure typesets without a
   * fresh listing.
   */
  /**
   * Stores an image in a `figures` folder beside the record it goes into, and
   * returns its collection path and the link to write in that record (read from
   * the record's folder, as other mdbase apps read it).
   */
  async addFigure(file: { name: string; bytes: Uint8Array; type?: string }, into: string): Promise<Result<{ path: string; link: string }>> {
    if (!this.backend.writeFile) return fail(t`This collection does not accept files from Writer.`);
    const extension = /\.[a-z0-9]{1,5}$/i.exec(file.name)?.[0]?.toLowerCase() ?? "";
    if (!IMAGE_EXTENSION.test(extension)) return fail(t`Figures must be PNG, JPEG, GIF, SVG or WebP images.`);
    const stem = manuscriptSlug(file.name.slice(0, file.name.length - extension.length)) || "figure";
    const folder = into.includes("/") ? into.slice(0, into.lastIndexOf("/") + 1) : "";
    const stored = await this.backend.writeFile(`${folder}figures/${stem}${extension}`, file.bytes, file.type);
    if (!stored.ok) return stored;
    const path = stored.value;
    const link = path.startsWith(folder) ? path.slice(folder.length) : `/${path}`;
    this.assetBytes.set(path, file.bytes);
    if (!this.current.fileIndex.has(path)) {
      this.update({ filePaths: [...this.current.filePaths, path] });
      this.sendCollection();
      void this.links.refresh();
    }
    return ok({ path, link });
  }

  /** An object URL for an image the manuscript uses, once its bytes are loaded for the preview; null until then. */
  imageUrl(target: string, from: string): string | null {
    const answer = this.links.target(from, linkOccurrence(target.replace(/^<|>$/g, ""), false));
    if (answer?.kind !== "file") return null;
    const path = answer.path;
    const known = this.imageUrls.get(path);
    if (known) return known;
    const bytes = this.assetBytes.get(path);
    if (!bytes) {
      // Not needed by the compiler yet (a figure just written); load it for the card.
      if (!this.requestedAssets.has(path)) void this.loadAssets([path]);
      return null;
    }
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: imageType(path) }));
    this.imageUrls.set(path, url);
    return url;
  }

  /** Focused setting drafts are backed up immediately, without typesetting half-parsed fields. */
  stageFrontmatter(path: string, patch: Partial<JsonObject>): void {
    if (this.current.recoveredDrafts.has(path)) return;
    const raw = this.leases.get(path)?.lease.session.getSnapshot();
    if (!raw || raw.state === "deleted") return;
    const staged = { ...this.stagedSettings.get(path) };
    for (const [key, value] of Object.entries(toLocal(patch, this.fieldsFor(raw.record.types)))) {
      if (JSON.stringify(raw.frontmatter[key]) === JSON.stringify(value)) delete staged[key];
      else staged[key] = value;
    }
    if (Object.keys(staged).length) this.stagedSettings.set(path, staged);
    else this.stagedSettings.delete(path);
    this.update({ pendingSettings: this.stagedSettings.size > 0 });
    this.persistDraft(path, raw);
  }

  patchFrontmatter(path: string, patch: Partial<JsonObject>): void {
    if (this.current.recoveredDrafts.has(path)) return;
    const session = this.leases.get(path)?.lease.session;
    if (!session || session.getSnapshot().state === "deleted") return;
    const local = toLocal(patch, this.fieldsFor(session.getSnapshot().record.types));
    const staged = { ...this.stagedSettings.get(path) };
    for (const key of Object.keys(local)) delete staged[key];
    if (Object.keys(staged).length) this.stagedSettings.set(path, staged);
    else this.stagedSettings.delete(path);
    this.update({ pendingSettings: this.stagedSettings.size > 0 });
    session.patchFrontmatter(local);
  }

  private commitSettings(): void {
    if (!this.stagedSettings.size && !this.current.pendingSettings) return;
    for (const [path, patch] of [...this.stagedSettings]) {
      const session = this.leases.get(path)?.lease.session;
      if (!session || session.getSnapshot().state === "deleted") continue;
      this.stagedSettings.delete(path);
      session.patchFrontmatter(patch);
    }
    this.update({ pendingSettings: this.stagedSettings.size > 0 });
  }

  /** A new thread on a passage (a suggestion when `replacement` is given), or on the whole record. */
  async addComment(draft: CommentDraft | { record: string }, text: string, replacement?: string): Promise<Result<CommentRecord>> {
    const target = "body" in draft ? targetFor(draft.body, draft.from, draft.to, await bodyHash(draft.body)) : undefined;
    const key = JSON.stringify([draft.record, "body" in draft ? [draft.from, draft.to] : null, text, replacement ?? null]);
    const created = await this.createComment(key, { document: draft.record, text, ...(target ? { target } : {}), ...(replacement !== undefined ? { replacement } : {}) });
    if (created.ok) this.update({ comments: withComment(this.current.comments, created.value) });
    return created;
  }

  private async createComment(key: string, input: NewComment): Promise<Result<CommentRecord>> {
    let intent = this.commentIntents.get(key);
    if (!intent) this.commentIntents.set(key, intent = crypto.randomUUID());
    const created = await this.backend.createComment({ ...input, intent });
    if (created.ok) this.commentIntents.delete(key);
    return created;
  }

  async reply(thread: CommentThread, text: string): Promise<Result<CommentRecord>> {
    // A reply repeats its thread's document.
    // Written beside its thread's first comment, the same link leads to the same record.
    const document = linkPath(thread.root.document);
    const created = await this.createComment(JSON.stringify([thread.root.path, text]), { document, text, thread: thread.root });
    if (created.ok) this.update({ comments: withComment(this.current.comments, created.value) });
    return created;
  }

  async changeComment(comment: CommentRecord, change: CommentChange): Promise<Result<CommentRecord>> {
    const changed = await this.backend.changeComment(comment, change);
    if (changed.ok) this.update({ comments: this.current.comments.map((c) => (c.path === comment.path ? changed.value : c)) });
    return changed;
  }

  /**
   * Makes a suggestion's edit in the record it is on, then resolves it as
   * accepted. Refuses, leaving it open, when its text is no longer there.
   */
  async acceptSuggestion(record: string, suggestion: CommentRecord): Promise<Result<CommentRecord>> {
    if (!suggestion.target || !suggestion.suggestion) return fail(t`That chapter is not open.`);
    if (!await this.open(record)) return fail(this.current.recordProblems.get(record) ?? t`That chapter is not open.`);
    const body = this.current.records.get(record)?.snapshot.body;
    if (body === undefined) return fail(t`That chapter is not open.`);
    const next = applySuggestion(body, suggestion.target, suggestion.suggestion.replacement);
    if (next === null) {
      this.releaseIdle(record);
      return fail(t`The suggested text is no longer in the chapter; edit it by hand, then resolve the suggestion.`);
    }
    this.setBody(record, next);
    this.releaseIdle(record);
    return this.changeComment(suggestion, { kind: "resolve", outcome: "accepted" });
  }

  resolveConflict(path: string, keep: "mine" | "theirs" | { body: string }): void {
    this.leases.get(path)?.lease.session.resolve(typeof keep === "string" ? { keep } : keep);
  }

  hasUnsavedChanges(): boolean {
    return this.stagedSettings.size > 0 || this.current.recoveredDrafts.size > 0 || [...this.current.records.values()].some((view) => view.snapshot.dirty || view.snapshot.state === "conflict");
  }

  async retrySave(path?: string): Promise<Result<void>> {
    this.commitSettings();
    const problems: string[] = [];
    await Promise.all([...this.leases].filter(([at]) => !path || at === path).map(async ([at, held]) => {
      const { lease } = held;
      held.flushing++;
      try {
        if (lease.session.getSnapshot().state === "deleted") { problems.push(t`${at}: this chapter was deleted; download the local draft before leaving.`); return; }
        const out = await lease.session.flush({ timeoutMs: 15_000 });
        if (!out.ok) problems.push(`${at}: ${recordProblem(out.problem)}`);
      } catch { problems.push(`${at}: ${recordProblem({ code: "internal" })}`); }
      finally { held.flushing--; this.releaseIdle(at); }
    }));
    if (this.current.recoveredDrafts.size) problems.push(t`Review the recovered local drafts before leaving.`);
    return problems.length ? fail(problems.join("\n")) : ok(undefined);
  }

  restoreDraft(path: string): void {
    const draft = this.current.recoveredDrafts.get(path);
    const session = this.leases.get(path)?.lease.session;
    if (!draft || !session || session.getSnapshot().state === "deleted") return;
    const recoveredDrafts = new Map(this.current.recoveredDrafts);
    recoveredDrafts.delete(path);
    this.update({ recoveredDrafts });
    session.setBody(draft.body);
    session.patchFrontmatter(draftPatch(draft));
  }

  discardDraft(path: string): void {
    this.deviceDrafts.delete(path);
    if (path === this.main) this.linkedDraft = undefined;
    this.drafts.remove(path);
    this.clearRecoveredDraft(path);
    this.releaseIdle(path);
  }

  private clearRecoveredDraft(path: string): void {
    const recoveredDrafts = new Map(this.current.recoveredDrafts);
    recoveredDrafts.delete(path);
    this.update({ recoveredDrafts });
  }

  async deleteDocument(): Promise<Result<void>> {
    const result = await this.backend.deleteDocument(this.main);
    if (result.ok) {
      this.stagedSettings.delete(this.main);
      this.deviceDrafts.delete(this.main);
      this.drafts.remove(this.main);
    }
    return result;
  }

  localDrafts(): readonly [string, string][] {
    const paths = new Set([...this.current.records.keys(), ...this.current.recoveredDrafts.keys()]);
    return [...paths].map((path) => {
      const view = this.current.records.get(path);
      const raw = this.leases.get(path)?.lease.session.getSnapshot();
      const draft = this.current.recoveredDrafts.get(path) ?? (raw?.dirty ? undefined : this.deviceDrafts.get(path));
      const frontmatter = draft?.frontmatter ?? { ...(raw?.frontmatter ?? view?.snapshot.frontmatter ?? {}), ...this.stagedSettings.get(path) };
      return [path, `---\n${JSON.stringify(frontmatter, null, 2)}\n---\n\n${draft?.body ?? view?.snapshot.body ?? ""}`];
    });
  }

  annotationsForSource = (path: string): ReturnType<WriterBackend["annotationsForSource"]> => this.backend.annotationsForSource(path);
  /** How many annotations each source has; a backend that cannot count them reports none. */
  annotationCounts = (): NonNullable<ReturnType<NonNullable<WriterBackend["annotationCounts"]>>> => this.backend.annotationCounts?.() ?? Promise.resolve(ok(new Map<string, number>()));
  /** Every source's annotations; a backend that cannot read them together is asked for each counted source's. */
  allAnnotations = async (): Promise<Result<ReadonlyMap<string, SourceAnnotation[]>>> => {
    if (this.backend.allAnnotations) return this.backend.allAnnotations();
    const counts = await this.annotationCounts();
    if (!counts.ok) return counts;
    const all = new Map<string, SourceAnnotation[]>();
    for (const source of counts.value.keys()) {
      const annotations = await this.backend.annotationsForSource(source);
      if (!annotations.ok) return annotations;
      if (annotations.value.length) all.set(source, annotations.value);
    }
    return ok(all);
  };

  /** Independent of preview timing: discover and await all embeds, styles and images. */
  private async preflight<T extends AssemblyInspection>(inspect: (input: AssemblyInput) => T, signal?: AbortSignal) {
    const check = () => {
      signal?.throwIfAborted();
      if (this.disposed) throw new UserFacingError(t`The manuscript was closed.`);
      if (this.current.phase !== "ready") throw new UserFacingError(t`Wait for the manuscript to open before exporting.`);
    };
    check();
    this.commitSettings();
    const changes = await this.backend.flushChanges?.();
    if (changes && !changes.ok) throw new UserFacingError(changes.message, changes.details);
    await this.metadata();
    check();
    const { styles, locales } = await loadStyles();
    const attemptedRecords = new Set<string>();
    const attemptedAssets = new Set<string>();
    for (let pass = 0; pass < 100; pass++) {
      check();
      const snap = this.current;
      const input: AssemblyInput = {
        main: this.main, records: new Map(this.assemblyRecords),
        links: this.links.current, filePaths: snap.fileIndex,
        library: new Map(snap.library.map((entry) => [entry.key, entry.item])), styles, locales,
        texts: new Map(this.texts), annotationPaths: snap.annotationPaths, sourceKeys: sourceKeys(snap.library),
      };
      const assembly = inspect(input);
      if (assembly.unanswered.size) {
        await this.links.ask(assembly.unanswered);
        continue;
      }
      const records = assembly.unloaded.filter((path) => !attemptedRecords.has(path));
      const assets = assembly.assets.filter((path) => !attemptedAssets.has(path));
      if (!records.length && !assets.length) {
        const missing = this.firstUnavailableChapter();
        if (missing) throw new UserFacingError(t`Export stopped because a chapter could not be loaded: ${missing}`);
        const problems = [...new Set([
          ...(snap.annotationsLoad.phase === "failed" ? [t`Annotation discovery unavailable: ${(snap.annotationsLoad.problem ?? "").replace(/[.。]$/, "")}. Quotation metadata may be incomplete.`] : []),
          ...assembly.diagnostics.map((diagnostic) => `${diagnostic.record}: ${diagnosticMessage(diagnostic.message, diagnostic.copy)}`),
          ...assembly.unloaded.map((path) => `${path}: ${snap.recordProblems.get(path) ?? t`Not loaded; it will be left out.`}`),
          ...assembly.assets.flatMap((path) => snap.assetProblems.has(path) ? [`${path}: ${snap.assetProblems.get(path)}`] : []),
          ...assembly.order.flatMap((path) => snap.recoveredDrafts.has(path) ? [t`${path}: A recovered draft has not been reviewed; the collection version will be exported.`] : []),
        ])];
        return { input, assembly, problems };
      }
      for (const path of records) attemptedRecords.add(path);
      for (const path of assets) attemptedAssets.add(path);
      await Promise.all([
        mapConcurrent(records, 4, (path) => this.loadChapter(path)),
        this.loadAssets(assets),
      ]);
    }
    throw new UserFacingError(t`The manuscript kept changing while export dependencies were loading. Pause editing and try again.`);
  }

  async exportPdf(signal?: AbortSignal): Promise<{ bytes?: Uint8Array; error?: string; problems: readonly string[] }> {
    const assembler = new ManuscriptAssembler();
    const { assembly, problems } = await this.preflight(input => assembler.assemble(input), signal);
    if (this.current.previewProblem) await this.retryPreview();
    await this.compile.ready;
    signal?.throwIfAborted();
    const out = await this.compile.exportPdf([...assembly.sources], signal);
    return { ...out, problems };
  }

  private async materialize(signal?: AbortSignal) {
    const assembler = new ManuscriptAssembler();
    const prepared = await this.preflight(input => assembler.inspect(input), signal);
    const out = materialize({ ...prepared.input, crossReferences: "resolved", formatProblem: diagnosticMessage });
    const problems = [...new Set([...prepared.problems, ...out.problems])];
    const media: [string, Uint8Array][] = [];
    for (const [collectionPath, bundled] of out.media) {
      const bytes = this.assetBytes.get(collectionPath);
      if (bytes && !this.current.assetProblems.has(collectionPath)) media.push([bundled, bytes.slice()]);
    }
    return { out, media, problems, meta: prepared.assembly.meta };
  }

  /**
   * A Quarto project (zip) that `quarto render` builds to the document
   * Writer shows: the layout as a Quarto extension, the manuscript as .qmd
   * files (a thesis as a Quarto book), the cited sources as CSL-JSON beside
   * any bibliography files, the style and the images.
   */
  async exportBundle(signal?: AbortSignal, options: QuartoProjectOptions = {}): Promise<{ bytes: Uint8Array; problems: readonly string[] }> {
    const assembler = new ManuscriptAssembler();
    const [prepared, packages] = await Promise.all([
      this.preflight(input => assembler.inspect(input), signal),
      // The layouts' Typst packages, for the layout's extension: the app loads them only to export.
      import("@mdbase-writer/core/bundled-packages").then(({ BUNDLED_PACKAGES, loadBundledPackages }) => loadBundledPackages(Object.keys(BUNDLED_PACKAGES))),
    ]);
    let project: ReturnType<typeof quartoProject>;
    try {
      project = quartoProject({ ...prepared.input, formatProblem: diagnosticMessage }, { ...options, packages });
    } catch (error) {
      if (!(error instanceof MalformedFigureError)) throw error;
      const path = error.recordPath;
      throw new UserFacingError(t`${path}: Repair the figure Markdown before exporting.`);
    }
    signal?.throwIfAborted();
    const files: [string, Uint8Array | string][] = [...project.files];
    for (const [collectionPath, target] of [...project.media, ...project.bibliographies]) {
      const bytes = this.assetBytes.get(collectionPath);
      if (bytes && !this.current.assetProblems.has(collectionPath)) files.push([target, bytes.slice()]);
    }
    // The layout's fonts, from the same files the preview uses.
    files.push(...await Promise.all([...project.fonts].map(async ([file, target]): Promise<[string, Uint8Array]> => {
      const response = await fetchChecked(`${import.meta.env.BASE_URL}fonts/${file}`, signal);
      return [target, new Uint8Array(await response.arrayBuffer())];
    })));
    signal?.throwIfAborted();
    return { bytes: zip(files), problems: [...new Set([...prepared.problems, ...project.problems])] };
  }

  /**
   * A Word document, made in the browser by Pandoc: cross-references are
   * resolved to text, citations formatted by Pandoc's citeproc with the same
   * style, and the layout's reference document supplies the Word styles.
   */
  async exportDocx(signal?: AbortSignal): Promise<{ bytes?: Uint8Array; error?: string; problems: readonly string[] }> {
    if (this.current.phase === "ready" && !signal?.aborted) preparePandoc();
    const { out, media, problems, meta } = await this.materialize(signal);
    const styles = wordStyles(meta);
    if (styles === "custom") problems.push(t`Your custom Typst layout applies to PDF only. Word uses the article styles; pagination and layout will differ.`);
    if (styles === "article") problems.push(t`This layout applies to PDF only. Word uses the article styles; pagination and layout will differ.`);
    const template = styles === "own" ? meta.template : "article";
    // The layout's Word styles (public/docx, from scripts/reference-docx.mjs).
    const referenceResponse = await fetchChecked(`${import.meta.env.BASE_URL}docx/${template}.docx`, signal);
    const reference = new Uint8Array(await referenceResponse.arrayBuffer());
    signal?.throwIfAborted();
    const converted = await toDocx(out.markdown, [
      ["references.json", JSON.stringify(out.references)],
      ["style.csl", out.styleXml],
      ["reference.docx", reference],
      ...media,
    ], signal);
    if (converted.error !== undefined) return { error: converted.error, problems };
    return { bytes: converted.bytes, problems: [...problems, ...converted.warnings] };
  }

  /** Saves what is left, then releases every session and stops the worker. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.commitSettings();
    this.disposed = true;
    for (const listener of this.listeners) listener();
    for (const url of this.imageUrls.values()) URL.revokeObjectURL(url);
    this.imageUrls.clear();
    clearTimeout(this.refreshTimer);
    clearTimeout(this.commentsTimer);
    for (const timer of this.retryTimers) clearTimeout(timer);
    for (const c of [...this.cleanups, ...this.compileCleanups]) c();
    this.compile.terminate();
    await Promise.all([...this.leases.values()].map(async ({ lease, unsubscribe }) => {
      unsubscribe();
      try { await lease.session.flush({ timeoutMs: 15_000 }); }
      catch { /* The synchronous local draft remains available for recovery. */ }
      finally { lease.release(); }
    }));
    this.leases.clear();
  }
}

/**
 * The comment list with `comment` in it once: a refresh that finished while
 * the comment was being created may already hold its record (issue 99).
 */
function withComment(comments: readonly CommentRecord[], comment: CommentRecord): readonly CommentRecord[] {
  return comments.some((c) => c.path === comment.path) ? comments.map((c) => (c.path === comment.path ? comment : c)) : [...comments, comment];
}

const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp" };
function imageType(path: string): string {
  return IMAGE_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
}
