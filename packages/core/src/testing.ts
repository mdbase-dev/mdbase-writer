// For tests only (`@mdbase-writer/core/testing`). Stands in for the collection's link answers in tests: spec 08 resolution
// over fixed record and file paths, as Connect resolves them, plus the two
// fallbacks Writer adds for files (a unique file name in a wikilink, and an
// image destination written from the collection root). Writer itself never
// resolves links; see apps/writer/src/workspace/links.ts.
import type { LinkAnswers, LinkTarget } from "./links.js";

const key = (path: string) => path.normalize("NFC").toLowerCase();
const folder = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const depth = (path: string) => path.split("/").length;

function normalize(path: string): string | null {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join("/") : null;
}

/** Answers for every link, computed when asked. */
export function collectionLinks(records: Iterable<string>, files: Iterable<string> = []): LinkAnswers {
  const recordList = [...records].filter((path) => /\.md$/i.test(path));
  const fileList = [...files];
  const byKey = new Map<string, LinkTarget>();
  for (const path of fileList) byKey.set(key(path), { kind: "file", path });
  for (const path of recordList) byKey.set(key(path), { kind: "record", path });

  const atPath = (path: string): LinkTarget | null => {
    const found = byKey.get(key(path));
    if (found) return found;
    return /\.md$/i.test(path) ? null : (byKey.get(key(`${path}.md`)) ?? null);
  };
  const simple = (name: string, from: string): LinkTarget | null => {
    const stem = key(name.replace(/\.md$/i, ""));
    let candidates = recordList.filter((path) => key((path.split("/").pop() ?? path).replace(/\.md$/i, "")) === stem);
    if (candidates.length > 1) {
      if (candidates.some((path) => folder(path) === folder(from))) candidates = candidates.filter((path) => folder(path) === folder(from));
      const shallowest = Math.min(...candidates.map(depth));
      candidates = candidates.filter((path) => depth(path) === shallowest).sort();
    }
    if (candidates[0]) return { kind: "record", path: candidates[0] };
    const named = fileList.filter((path) => key(path.split("/").pop() ?? path) === key(name));
    return named.length === 1 ? { kind: "file", path: named[0]! } : null;
  };
  const resolve = (from: string, occurrence: string): LinkTarget | null => {
    const wikilink = /^\[\[([^\]]*)\]\]$/.exec(occurrence)?.[1];
    const destination = /^\[\]\((?:<([^>]*)>|([^)\s]*))\)$/.exec(occurrence);
    const target = wikilink ?? destination?.[1] ?? destination?.[2]?.replace(/%20/g, " ");
    if (!target || /^[a-z][a-z\d+.-]*:/i.test(target)) return null;
    if (wikilink !== undefined) {
      if (/^\.\.?\//.test(target)) { const path = normalize(`${folder(from)}/${target}`); return path ? atPath(path) : null; }
      if (target.includes("/")) { const path = normalize(target); return path ? atPath(path) : null; }
      return simple(target, from);
    }
    const path = normalize(target.startsWith("/") ? target : `${folder(from)}/${target}`);
    const found = path ? atPath(path) : null;
    if (found || /^\.{0,2}\//.test(target)) return found;
    const rooted = normalize(target);
    const legacy = rooted ? atPath(rooted) : null;
    return legacy?.kind === "file" ? { ...legacy, fromRoot: true } : null;
  };
  return { get: (from) => ({ get: (occurrence) => resolve(from, occurrence), has: () => true }) };
}
