import { isMdbaseError, type JsonObject, type MdbaseClient, type PlainValue, type RecordOpenOptions as NativeOpenOptions, type RecordSessionSnapshot as NativeSnapshot } from "@mdbase-dev/sdk";

import type { RecordLease, RecordOpenOptions, RecordSession, RecordSessionSnapshot, SessionProblem, WriterRecords } from "./types.js";

export interface NextWriterSession extends RecordSession {
  /** Genuine SDK recovery/MID/receipt/write evidence. Never reconstruct it from
   * the app's display-only JSON snapshot or manufacture a replacement intent. */
  getNativeSnapshot(): NativeSnapshot;
}

export interface NextWriterLease extends RecordLease {
  readonly session: NextWriterSession;
}

export type NextWriterOpenOptions = RecordOpenOptions & Pick<NativeOpenOptions, "recovery">;

/** Thin application value/Result translation over the public SDK lease. No
 * app autosave, session factory, protocol, receipt/recovery or lease engine. */
export class NextWriterRecords implements WriterRecords {
  private readonly releases = new Set<() => void>();
  private disposed = false;
  private readonly stop = () => this.dispose();
  constructor(private readonly client: Pick<MdbaseClient, "records" | "get">, private readonly signal: AbortSignal, private readonly isCurrent: () => boolean = () => true) {
    signal.addEventListener("abort", this.stop, { once: true });
  }

  /** Release this UI's borrowed leases only; SDK owns sessions, recovery and client. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.signal.removeEventListener("abort", this.stop);
    for (const release of [...this.releases]) release();
  }

  async read(path: string) {
    if (this.disposed || !this.isCurrent()) throw new DOMException("Writer view has closed", "AbortError");
    this.signal.throwIfAborted();
    const record = await this.client.get({ path }, { include: { body: true }, signal: this.signal });
    if (this.disposed || !this.isCurrent()) throw new DOMException("Writer view has closed", "AbortError");
    this.signal.throwIfAborted();
    if (record.path !== path || record.body === undefined || record.state.hold || record.state.unresolved) {
      throw new Error("The requested chapter is unavailable.");
    }
    return record;
  }

  async open(path: string, options: NextWriterOpenOptions = {}): Promise<
    { readonly ok: true; readonly value: NextWriterLease } |
    { readonly ok: false; readonly problem: { readonly code: string; readonly message?: string } }
  > {
    try {
      this.signal.throwIfAborted();
      if (this.disposed || !this.isCurrent()) return { ok: false, problem: { code: "cancelled" } };
      const lease = await this.client.records.open({ path }, { ...options, signal: this.signal });
      if (this.signal.aborted || this.disposed || !this.isCurrent()) {
        lease.release();
        this.signal.throwIfAborted();
        return { ok: false, problem: { code: "cancelled" } };
      }
      const native = lease.session;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        this.releases.delete(release);
        lease.release();
      };
      const check = () => {
        this.signal.throwIfAborted();
        if (released || this.disposed || !this.isCurrent()) throw new DOMException("Writer view has closed", "AbortError");
      };
      this.releases.add(release);
      return { ok: true, value: {
        release,
        session: {
          getNativeSnapshot: () => native.getSnapshot(),
          getSnapshot: () => snapshot(native.getSnapshot()),
          subscribe: listener => native.subscribe(listener),
          setBody: body => { check(); native.setBody(body); },
          patchFrontmatter: patch => { check(); native.patchFrontmatter(Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, value === undefined ? undefined : plain(value)]))); },
          resolve: choice => { check(); native.resolve(choice); },
          flush: async flushOptions => {
            try {
              check();
              const result = await native.flush({ ...flushOptions, signal: this.signal });
              check();
              return result.ok ? { ok: true } : { ok: false, problem: result.problem };
            } catch (error) {
              return { ok: false, problem: !this.signal.aborted && (released || this.disposed || !this.isCurrent()) ? { code: "cancelled" } : problem(error, this.signal) };
            }
          },
        },
      } };
    } catch (error) {
      return { ok: false, problem: problem(error, this.signal) };
    }
  }
}

function problem(error: unknown, signal: AbortSignal): SessionProblem {
  return isMdbaseError(error) ? error.toProblem() : {
    code: signal.aborted ? "cancelled" : "internal",
    message: error instanceof Error ? error.message : "The native Writer record operation could not complete.",
  };
}

// Copy the explicit JSON patch into the public SDK's mutable plain value type;
// preserve scalar values rather than serializing/round-tripping through JSON.
function plain(value: unknown): PlainValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === "object" && value !== null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return new Map(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  }
  throw new TypeError("Writer frontmatter patches require plain JSON values.");
}

function snapshot(value: NativeSnapshot): RecordSessionSnapshot {
  return {
    ...value,
    remote: value.remote && value.remote.state.state === "confirmed" && !value.remote.state.hold && !value.remote.state.unresolved ? value.remote : null,
  };
}
