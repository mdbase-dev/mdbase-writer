// Layouts are Quarto Typst format extensions: a directory with an
// `_extension.yml` contributing a `typst` format, whose template partials
// (`typst-template.typ`, `page.typ`, `typst-show.typ`) Writer evaluates as
// Quarto does. Writer bundles two (article, thesis); a collection can hold
// more under `_extensions/`, as a Quarto project does.
import { parse as parseYaml } from "yaml";

import { BUNDLED_LAYOUTS } from "./bundled-layouts.js";
import { dirname, joinPath } from "./records.js";

export const BUNDLED_LAYOUT_NAMES = Object.keys(BUNDLED_LAYOUTS);

/** The partials Writer evaluates, in the order Quarto's Typst template includes them. */
export const LAYOUT_PARTIALS = ["typst-template.typ", "page.typ", "typst-show.typ"] as const;
export type LayoutPartial = (typeof LAYOUT_PARTIALS)[number];

export interface LayoutExtension {
  readonly title?: string;
  /** Options the format sets (`toc: true`, `papersize: a4`), under the manuscript's own. */
  readonly defaults: Readonly<Record<string, unknown>>;
  /** Template partial file names, relative to the extension directory. */
  readonly partials: readonly string[];
  /** Set when the extension replaces Quarto's whole template, which Writer cannot evaluate. */
  readonly fullTemplate?: string;
}

/** Reads an `_extension.yml`: the typst format it contributes, or undefined when it contributes none. */
export function parseExtension(yaml: string): LayoutExtension | undefined {
  let data: unknown;
  try {
    data = parseYaml(yaml);
  } catch {
    return undefined;
  }
  if (!data || typeof data !== "object") return undefined;
  const formats = ((data as Record<string, unknown>)["contributes"] as Record<string, unknown> | undefined)?.["formats"];
  if (!formats || typeof formats !== "object") return undefined;
  const typst = (formats as Record<string, unknown>)["typst"];
  if (!typst || typeof typst !== "object" || Array.isArray(typst)) return undefined;
  const { "template-partials": partials, template, ...defaults } = typst as Record<string, unknown>;
  const title = (data as Record<string, unknown>)["title"];
  return {
    ...(typeof title === "string" ? { title } : {}),
    defaults,
    partials: Array.isArray(partials) ? partials.filter((p): p is string => typeof p === "string") : [],
    ...(typeof template === "string" ? { fullTemplate: template } : {}),
  };
}

/** Where a layout comes from. */
export type LayoutSource =
  | { readonly kind: "bundled"; readonly name: string }
  /** A Quarto extension in the collection; `dir` is its directory (collection path). */
  | { readonly kind: "extension"; readonly name: string; readonly dir: string }
  /** A single `.typ` file defining `template(title:, subtitle:, authors:, abstract:, date:, body)` (Writer's original custom layouts). */
  | { readonly kind: "legacy"; readonly name: string; readonly path: string };

/**
 * The collection directories an extension named `name` may be in, nearest
 * first: `_extensions/name` and `_extensions/<org>/name` beside the main
 * record, then in each folder above it.
 */
export function extensionCandidates(name: string, main: string, filePaths: Iterable<string>): string[] {
  const manifests = new Set<string>();
  for (const p of filePaths) if (/(^|\/)_extensions\/.+\/_extension\.ya?ml$/.test(p)) manifests.add(p);
  const found: string[] = [];
  let dir = dirname(main);
  for (;;) {
    const base = joinPath(dir, "_extensions");
    for (const manifest of manifests) {
      const extDir = dirname(manifest);
      if (!extDir.startsWith(`${base}/`)) continue;
      const rest = extDir.slice(base.length + 1).split("/");
      if ((rest.length === 1 || rest.length === 2) && rest[rest.length - 1] === name) {
        if (!found.includes(manifest)) found.push(manifest);
      }
    }
    if (!dir) break;
    dir = dirname(dir);
  }
  return found;
}

/** The names of the Quarto extensions a manuscript at `main` can use as its layout (in `_extensions` beside it or above). */
export function collectionLayouts(main: string, filePaths: Iterable<string>): string[] {
  const names = new Set<string>();
  const paths = [...filePaths];
  for (const p of paths) {
    const m = /(?:^|\/)_extensions\/(?:[^/]+\/)?([^/]+)\/_extension\.ya?ml$/.exec(p);
    if (m?.[1] && !(m[1] in BUNDLED_LAYOUTS) && extensionCandidates(m[1], main, paths).includes(p)) names.add(m[1]);
  }
  return [...names].sort();
}

/** The layout a Quarto format names: `article-typst` → article, `writer-thesis-typst` → thesis; `typst` → undefined. */
export function formatLayoutName(format: unknown): string | undefined {
  const name = typeof format === "string" ? format : format && typeof format === "object" && !Array.isArray(format) ? Object.keys(format).find((k) => /-typst$/.test(k)) : undefined;
  const m = name ? /^(.+)-typst$/.exec(name) : null;
  // A project Writer exported names its bundled layout writer-<name>.
  const bundled = m?.[1]?.replace(/^writer-/, "");
  return bundled && m?.[1] !== bundled && bundled in BUNDLED_LAYOUTS ? bundled : m?.[1];
}

/** The options a manuscript sets for its Typst format (`format: typst: …` or `format: name-typst: …`). */
export function formatOptions(format: unknown): Readonly<Record<string, unknown>> {
  if (!format || typeof format !== "object" || Array.isArray(format)) return {};
  for (const [key, value] of Object.entries(format)) {
    if ((key === "typst" || /-typst$/.test(key)) && value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  }
  return {};
}
