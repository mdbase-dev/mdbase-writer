// Messages between the app and the compile worker.
import type { DiagnosticCopy, CslItem, LinkTarget, ManuscriptMeta, MetaField, WriterRecord } from "@mdbase-writer/core";

export interface WriterDiagnostic {
  readonly record: string;
  readonly from: number;
  readonly to: number;
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly copy?: DiagnosticCopy;
  /** Where the problem was found: the writer's own checks, or Typst. */
  readonly origin: "writer" | "typst";
  /** Set when the problem is in a manuscript setting (frontmatter) rather than the body. */
  readonly field?: MetaField;
  readonly metadata?: "index" | "library" | "annotations";
  /** Set when a citation names a citekey or label that does not exist, for suggesting others. */
  readonly unknown?: { readonly kind: "citekey" | "label"; readonly key: string };
  /** A fix that rewrites a link inside the problem's range: `text` becomes `replacement`. */
  readonly rewrite?: { readonly text: string; readonly replacement: string };
}

/** Links by the record they are written in, as the collection is asked about them. */
export type LinksByRecord = readonly (readonly [from: string, occurrences: readonly string[]])[];
/** The collection's answers: where a link written in a record leads (null: nowhere). */
export type LinkAnswerEntries = readonly (readonly [from: string, occurrence: string, target: LinkTarget | null])[];

export interface BlockPosition {
  readonly record: string;
  /** Body offset of the block's start. */
  readonly offset: number;
  readonly page: number;
  /** Top of the block on its page, in pt. */
  readonly y: number;
}

/** A bibliography entry or generated citation note in the preview, for showing its source on a click. */
export interface SourceMark {
  readonly kind: "entry" | "note";
  readonly keys: readonly string[];
  /** Where a note's citation is in the text. */
  readonly record?: string;
  readonly offset?: number;
  readonly page: number;
  /** First and last marked baselines, in pt from the top of the page. */
  readonly top: number;
  readonly bottom: number;
}

export type ToWorker =
  /** Start font/WASM loading independently of collection discovery. No compile yet. */
  | { readonly type: "prepare"; readonly baseUrl: string }
  | { readonly type: "prepare-citations"; readonly frontmatter: WriterRecord["frontmatter"] }
  | { readonly type: "init"; readonly library: readonly CslItem[]; readonly baseUrl: string }
  | { readonly type: "library"; readonly library: readonly CslItem[] }
  | { readonly type: "library-delta"; readonly upsert: readonly CslItem[]; readonly remove: readonly string[] }
  | { readonly type: "collection"; readonly filePaths: readonly string[] }
  | { readonly type: "collection-delta"; readonly fileUpsert: readonly string[]; readonly fileRemove: readonly string[] }
  /** Where links lead, as the collection answered; `reset` replaces every earlier answer. */
  | { readonly type: "links"; readonly entries: LinkAnswerEntries; readonly reset?: boolean }
  | { readonly type: "quotations-delta"; readonly annotationUpsert: readonly string[]; readonly annotationRemove: readonly string[]; readonly sourceUpsert: readonly [string, string][]; readonly sourceRemove: readonly string[] }
  /** For quoting embedded annotations: the records that are annotations, and each source record's citekey. */
  | { readonly type: "quotations"; readonly annotationPaths: readonly string[]; readonly sourceKeys: readonly [string, string][] }
  | { readonly type: "records"; readonly upsert: readonly WriterRecord[]; readonly remove?: readonly string[] }
  | { readonly type: "main"; readonly path: string }
  | { readonly type: "assets"; readonly files: readonly [string, Uint8Array][] }
  | { readonly type: "export-pdf"; readonly id: number; readonly sources?: readonly [string, string][] };

export interface CompileResult {
  readonly type: "result";
  /** Increases with every compile. */
  readonly revision: number;
  /** Vector artifact for the renderer; absent when the document failed to compile. */
  readonly artifact?: Uint8Array;
  readonly diagnostics: readonly WriterDiagnostic[];
  readonly positions: readonly BlockPosition[];
  readonly marks: readonly SourceMark[];
  readonly meta: ManuscriptMeta;
  readonly order: readonly string[];
  readonly unloaded: readonly string[];
  /** Collection files whose bytes the worker needs. */
  readonly neededAssets: readonly string[];
  readonly labels: readonly string[];
  /** The bibliography entry for each cited source, as Typst markup (for hovers). */
  readonly references: readonly { readonly key: string; readonly text: string }[];
  readonly timings: { readonly assembleMs: number; readonly compileMs: number; readonly citeprocMs?: number; readonly citations: string; readonly clusters: number };
}

export type FromWorker =
  | { readonly type: "ready"; readonly initMs: number }
  | CompileResult
  /** Typesetting waits for the collection to answer where these links lead. */
  | { readonly type: "unanswered"; readonly links: LinksByRecord }
  | { readonly type: "pdf"; readonly id: number; readonly bytes?: Uint8Array; readonly error?: string; readonly reason?: "document-errors" }
  | { readonly type: "failure"; readonly message: string };
