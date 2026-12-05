import { describe, expect, it, vi } from "vitest";

import type { PackageResolveContext, PackageSpec } from "@myriaddreamin/typst.ts/internal.types";

import { BUNDLED_PACKAGE_DIR, COLLECTION_PACKAGE_DIR, DOWNLOADED_PACKAGE_DIR, importedPackages, isExtensionPackageFile, WriterPackageRegistry } from "./packages.js";

const spec = (name: string, version = "0.1.0", namespace = "preview"): PackageSpec => ({ namespace, name, version });

function setup(options: { collection?: string[]; download?: (url: string) => Uint8Array | undefined; now?: () => number } = {}) {
  const files = new Map<string, string>();
  const download = vi.fn(options.download ?? (() => undefined));
  const registry = new WriterPackageRegistry({
    files: { insertFile: (path, data) => files.set(path, new TextDecoder().decode(data)) },
    bundled: ["preview/bundled/1.0.0"],
    collectionFiles: () => options.collection ?? [],
    download,
    ...(options.now ? { now: options.now } : {}),
  });
  const context: PackageResolveContext = {
    untar: (_data, cb) => {
      cb("typst.toml", new TextEncoder().encode("[package]"), 0);
      cb("src/lib.typ", new TextEncoder().encode("#let y = 2"), 0);
    },
  } as PackageResolveContext;
  return { registry, files, download, context };
}

describe("WriterPackageRegistry", () => {
  it("asks for a bundled package's files, then serves them from the worker's memory", () => {
    const { registry, files, download, context } = setup();
    expect(registry.resolve(spec("bundled", "1.0.0"), context)).toBeUndefined();
    expect(registry.takeNeededBundled()).toEqual(["preview/bundled/1.0.0"]);
    expect(registry.takeNeededBundled()).toEqual([]);
    registry.addBundled("preview/bundled/1.0.0", { "typst.toml": "[package]", "lib.typ": "#let x = 1" });
    expect(registry.hasBundled("preview/bundled/1.0.0")).toBe(true);
    expect(registry.resolve(spec("bundled", "1.0.0"), context)).toBe(`${BUNDLED_PACKAGE_DIR}/preview/bundled/1.0.0`);
    expect(files.get(`${BUNDLED_PACKAGE_DIR}/preview/bundled/1.0.0/lib.typ`)).toBe("#let x = 1");
    expect(download).not.toHaveBeenCalled();
  });

  it("prefers the copy a collection extension carries, once its files have loaded", () => {
    const dir = "_extensions/acme/typst/packages/preview/bundled/1.0.0";
    const { registry, files, context } = setup({ collection: [`${dir}/typst.toml`, `${dir}/lib.typ`, "paper.md"] });
    expect(registry.resolve(spec("bundled", "1.0.0"), context)).toBeUndefined();
    expect(registry.takeNeeded().sort()).toEqual([`${dir}/lib.typ`, `${dir}/typst.toml`]);
    expect(registry.takeNeeded()).toEqual([]);

    registry.addCollectionFile(`${dir}/typst.toml`, new TextEncoder().encode("[package]"));
    registry.addCollectionFile(`${dir}/lib.typ`, new TextEncoder().encode("#let x = 3"));
    registry.addCollectionFile("paper.md", new TextEncoder().encode("text"));
    expect(registry.resolve(spec("bundled", "1.0.0"), context)).toBe(`${COLLECTION_PACKAGE_DIR}/${dir}`);
    expect(files.get(`${COLLECTION_PACKAGE_DIR}/${dir}/lib.typ`)).toBe("#let x = 3");
    expect(files.has(`${COLLECTION_PACKAGE_DIR}/paper.md`)).toBe(false);
  });

  it("says when a lookup that failed may now succeed", () => {
    const dir = "_extensions/acme/typst/packages/preview/ext/1.0.0";
    const { registry, context } = setup({ collection: [`${dir}/typst.toml`] });
    expect(registry.takeRetry()).toBe(false);
    registry.resolve(spec("bundled", "1.0.0"), context);
    registry.resolve(spec("ext", "1.0.0"), context);
    expect(registry.takeRetry()).toBe(false);
    registry.addBundled("preview/bundled/1.0.0", { "typst.toml": "" });
    expect(registry.takeRetry()).toBe(true);
    expect(registry.takeRetry()).toBe(false);
    registry.addCollectionFile(`${dir}/typst.toml`, new Uint8Array());
    expect(registry.takeRetry()).toBe(true);
  });

  it("downloads other preview packages from Typst Universe once", () => {
    const { registry, files, download, context } = setup({ download: () => new Uint8Array([1]) });
    const dir = `${DOWNLOADED_PACKAGE_DIR}/preview/cetz/0.4.2`;
    expect(registry.resolve(spec("cetz", "0.4.2"), context)).toBe(dir);
    expect(registry.resolve(spec("cetz", "0.4.2"), context)).toBe(dir);
    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith("https://packages.typst.org/preview/cetz-0.4.2.tar.gz");
    expect(files.get(`${dir}/src/lib.typ`)).toBe("#let y = 2");
  });

  it("waits before trying a failed download again", () => {
    let now = 0;
    let available = false;
    const { registry, download, context } = setup({ download: () => (available ? new Uint8Array([1]) : undefined), now: () => now });
    expect(registry.resolve(spec("cetz"), context)).toBeUndefined();
    now = 30_000;
    available = true;
    expect(registry.takeRetry()).toBe(false);
    expect(registry.resolve(spec("cetz"), context)).toBeUndefined();
    expect(download).toHaveBeenCalledTimes(1);
    now = 61_000;
    expect(registry.takeRetry()).toBe(true);
    expect(registry.resolve(spec("cetz"), context)).toBe(`${DOWNLOADED_PACKAGE_DIR}/preview/cetz/0.1.0`);
  });

  it("downloads nothing outside the preview namespace", () => {
    const { registry, download, context } = setup();
    expect(registry.resolve(spec("mine", "0.1.0", "local"), context)).toBeUndefined();
    expect(download).not.toHaveBeenCalled();
  });

  it("finds the known packages sources import by name", () => {
    const known = { "preview/cetz/0.4.2": 1, "preview/other/1.0.0": 1 };
    expect(importedPackages([
      '#import "@preview/cetz:0.4.2": canvas\n#import "@preview/unknown:1.0.0"',
      '#import "@preview/cetz:0.4.2" as c\n#import ("@preview/other" + ":1.0.0")',
    ], known)).toEqual(["preview/cetz/0.4.2"]);
  });

  it("recognizes package files inside extensions only", () => {
    expect(isExtensionPackageFile("_extensions/a/typst/packages/preview/x/1.0.0/lib.typ")).toBe(true);
    expect(isExtensionPackageFile("papers/_extensions/org/a/typst/packages/preview/x/1.0.0/lib.typ")).toBe(true);
    expect(isExtensionPackageFile("typst/packages/preview/x/1.0.0/lib.typ")).toBe(false);
    expect(isExtensionPackageFile("_extensions/a/template.typ")).toBe(false);
  });
});
