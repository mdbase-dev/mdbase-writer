// Typst packages (`#import "@preview/name:1.0.0"`) for the compile worker,
// found where `quarto render` would find them, then where Typst would:
//
// 1. in a Quarto extension in the collection, under
//    `_extensions/…/typst/packages/<namespace>/<name>/<version>`, the copies
//    an extension carries (Quarto's typst-gather puts them there);
// 2. among the packages Writer's bundled layouts carry, each loaded (a
//    module of its own) the first time a document needs it;
// 3. on Typst Universe (packages.typst.org), as the Typst CLI downloads
//    them, for `@preview` packages found nowhere else. Only the package's
//    name and version are sent.
//
// Typst asks for a package in the middle of a compile and waits for the
// answer, so everything here is synchronous: collection files and bundled
// packages are used once the worker has them (until then the package is
// reported as needed, and the compile after they arrive finds it), and a
// download blocks the worker. A compiler remembers a package it could not
// find for as long as it lives, so `takeRetry` says when one it could not
// find may now be found, and the worker builds a new compiler for the next
// compile.
//
// Typst reads package files through the worker's access model, which serves
// only paths under /@memory/, so every package is copied there.
import type { PackageRegistry, PackageResolveContext, PackageSpec } from "@myriaddreamin/typst.ts/internal.types";

/** Where the worker's virtual file system holds packages it was given. */
export const BUNDLED_PACKAGE_DIR = "/@memory/writer/packages";
export const DOWNLOADED_PACKAGE_DIR = "/@memory/writer/downloads";
export const COLLECTION_PACKAGE_DIR = "/@memory/writer/collection";

/** Whether a collection file belongs to a package a Quarto extension carries. */
export const isExtensionPackageFile = (path: string): boolean => /(^|\/)_extensions\/(.+\/)?typst\/packages\//.test(path);

export interface PackageFiles {
  insertFile(path: string, data: Uint8Array, mtime: Date): void;
}

export interface PackageSources {
  /** Writes files where Typst can read them (the worker's access model). */
  readonly files: PackageFiles;
  /** The bundled packages, by "namespace/name/version"; their files are given with `addBundled`. */
  readonly bundled: Iterable<string>;
  /** The collection's file paths. */
  collectionFiles(): Iterable<string>;
  /** Fetches a URL synchronously; undefined when it fails. */
  download(url: string): Uint8Array | undefined;
  now?(): number;
}

/** A failed download is tried again after this long, rather than on every keystroke. */
const RETRY_DOWNLOAD_MS = 60_000;

export class WriterPackageRegistry implements PackageRegistry {
  private readonly bundledIds: ReadonlySet<string>;
  private readonly bundledDirs = new Map<string, string>();
  private readonly neededBundled = new Set<string>();
  /** Bundled packages a compile asked for before they were given, reported or not. */
  private readonly askedBundled = new Set<string>();
  /** Collection package files a compile asked for before they arrived. */
  private readonly askedCollection = new Set<string>();
  private readonly downloaded = new Map<string, string>();
  private readonly failed = new Map<string, number>();
  private readonly needed = new Set<string>();
  private readonly collectionLoaded = new Set<string>();
  /** Something a failed lookup asked for has arrived. */
  private arrived = false;

  constructor(private readonly sources: PackageSources) {
    this.bundledIds = new Set(sources.bundled);
  }

  /** Whether a bundled package's files have been given. */
  hasBundled(id: string): boolean {
    return this.bundledDirs.has(id);
  }

  /** Gives a bundled package's files. */
  addBundled(id: string, files: Readonly<Record<string, string>>): void {
    const dir = `${BUNDLED_PACKAGE_DIR}/${id}`;
    const encoder = new TextEncoder();
    for (const [path, text] of Object.entries(files)) this.sources.files.insertFile(`${dir}/${path}`, encoder.encode(text), new Date(0));
    this.bundledDirs.set(id, dir);
    if (this.neededBundled.delete(id) || this.askedBundled.delete(id)) this.arrived = true;
  }

  /** Bundled packages a compile asked for whose files have not been given; the list is emptied. */
  takeNeededBundled(): string[] {
    const list = [...this.neededBundled];
    this.neededBundled.clear();
    return list;
  }

  /**
   * Whether a package the compiler could not find may now be found: what it
   * needed has arrived, or a failed download may be tried again. The worker
   * then builds a new compiler, since the old one keeps the failure.
   */
  takeRetry(): boolean {
    let retry = this.arrived;
    this.arrived = false;
    const now = this.sources.now?.() ?? Date.now();
    for (const [id, failedAt] of this.failed) {
      if (now - failedAt < RETRY_DOWNLOAD_MS) continue;
      this.failed.delete(id);
      retry = true;
    }
    return retry;
  }

  /** Gives the registry a collection file's bytes, when it belongs to an extension's package. */
  addCollectionFile(path: string, data: Uint8Array): void {
    if (!isExtensionPackageFile(path)) return;
    this.sources.files.insertFile(`${COLLECTION_PACKAGE_DIR}/${path}`, data, new Date(0));
    this.collectionLoaded.add(path);
    this.needed.delete(path);
    if (this.askedCollection.delete(path)) this.arrived = true;
  }

  /** Collection files a compile asked for that the worker does not have yet; the list is emptied. */
  takeNeeded(): string[] {
    const list = [...this.needed];
    this.needed.clear();
    return list;
  }

  resolve(spec: PackageSpec, context: PackageResolveContext): string | undefined {
    const id = `${spec.namespace}/${spec.name}/${spec.version}`;
    const inCollection = this.fromCollection(id);
    if (inCollection !== null) return inCollection;
    const bundled = this.bundledDirs.get(id);
    if (bundled) return bundled;
    if (this.bundledIds.has(id)) {
      this.neededBundled.add(id);
      this.askedBundled.add(id);
      return undefined;
    }
    return spec.namespace === "preview" ? this.download(spec, id, context) : undefined;
  }

  /** The package's directory in a collection extension; undefined while its files load; null when no extension has it. */
  private fromCollection(id: string): string | undefined | null {
    const suffix = `/typst/packages/${id}/typst.toml`;
    const paths = [...this.sources.collectionFiles()];
    const manifest = paths.filter((p) => p.endsWith(suffix) && isExtensionPackageFile(p)).sort()[0];
    if (!manifest) return null;
    const dir = manifest.slice(0, -"/typst.toml".length);
    const files = paths.filter((p) => p.startsWith(`${dir}/`));
    const missing = files.filter((p) => !this.collectionLoaded.has(p));
    if (missing.length) {
      for (const p of missing) {
        this.needed.add(p);
        this.askedCollection.add(p);
      }
      return undefined;
    }
    return `${COLLECTION_PACKAGE_DIR}/${dir}`;
  }

  private download(spec: PackageSpec, id: string, context: PackageResolveContext): string | undefined {
    const done = this.downloaded.get(id);
    if (done) return done;
    const now = this.sources.now?.() ?? Date.now();
    if (this.failed.has(id)) return undefined;
    const archive = this.sources.download(`https://packages.typst.org/${spec.namespace}/${spec.name}-${spec.version}.tar.gz`);
    if (!archive) {
      this.failed.set(id, now);
      return undefined;
    }
    const dir = `${DOWNLOADED_PACKAGE_DIR}/${id}`;
    context.untar(archive, (path, data, mtime) => this.sources.files.insertFile(`${dir}/${path}`, data, new Date(mtime)));
    this.failed.delete(id);
    this.downloaded.set(id, dir);
    return dir;
  }
}

/**
 * The packages among `known` (by "namespace/name/version") that the sources
 * import by a literal name, `#import "@preview/name:1.0.0"`, so the worker
 * can give them to the registry before Typst asks.
 */
export function importedPackages(sources: Iterable<string>, known: Readonly<Record<string, unknown>>): string[] {
  const ids = new Set<string>();
  for (const source of sources) {
    for (const [, namespace, name, version] of source.matchAll(/"@([a-z0-9-]+)\/([A-Za-z0-9_-]+):(\d+\.\d+\.\d+)"/g)) {
      const id = `${namespace}/${name}/${version}`;
      if (Object.hasOwn(known, id)) ids.add(id);
    }
  }
  return [...ids];
}

/** A synchronous GET from a worker: Typst cannot wait for a promise. */
export function downloadSync(url: string): Uint8Array | undefined {
  try {
    const request = new XMLHttpRequest();
    request.open("GET", url, false);
    request.responseType = "arraybuffer";
    request.send(null);
    return request.status === 200 && request.response instanceof ArrayBuffer ? new Uint8Array(request.response) : undefined;
  } catch {
    return undefined;
  }
}
