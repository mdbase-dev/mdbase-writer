import { PathIndex } from "@mdbase-writer/core/records";
import { collectionLinks } from "@mdbase-writer/core/testing";
import type { LinkTarget } from "@mdbase-writer/core/links";
import { describe, expect, it, vi } from "vitest";

import { fail, ok } from "../backend/types.js";
import { CollectionLinks, type ResolveLinks } from "./links.js";

const records = ["book/main.md", "book/one.md", "notes/one.md"];
const files = ["figures/plot.png", "book/figures/local.png", "assets/unique.svg"];

/** Connect's answers: spec 08 only, without Writer's own file fallbacks. */
function connect(): ResolveLinks & ReturnType<typeof vi.fn> {
  const links = collectionLinks(records, files);
  return vi.fn(async (from: string, occurrences: readonly string[]) => ok(occurrences.map((occurrence) => {
    const answer = links.get(from)?.get(occurrence) ?? null;
    // The fixture's fallbacks are Writer's, so Connect's answer leaves them out.
    if (answer?.fromRoot) return null;
    if (answer?.kind === "file" && /^\[\[[^/\]]*\]\]$/.test(occurrence)) return null;
    return answer;
  })));
}

function service(resolve: ResolveLinks = connect()) {
  const answered = vi.fn<(changed: readonly [string, string, LinkTarget | null][], reset: boolean) => void>();
  return { links: new CollectionLinks(resolve, () => new PathIndex(files), answered), answered, resolve };
}

describe("collection links", () => {
  it("asks once per folder, and keeps the answers for each record", async () => {
    const { links, resolve, answered } = service();
    await links.ask([["book/main.md", ["[[one]]"]], ["book/one.md", ["[[one]]", "[](figures/local.png)"]], ["notes/one.md", ["[[one]]"]]]);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(links.current.get("book/main.md")?.get("[[one]]")).toEqual({ kind: "record", path: "book/one.md" });
    expect(links.current.get("book/one.md")?.get("[](figures/local.png)")).toEqual({ kind: "file", path: "book/figures/local.png" });
    expect(links.current.get("notes/one.md")?.get("[[one]]")).toEqual({ kind: "record", path: "notes/one.md" });
    expect(answered).toHaveBeenCalledTimes(1);
    // Answered links are not asked about again.
    await links.ask([["book/main.md", ["[[one]]"]]]);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("finds a file by a unique name, and an image path written from the root, as mdbase Editor does", async () => {
    const { links } = service();
    await links.ask([["book/main.md", ["[[unique.svg]]", "[](figures/plot.png)", "[](./figures/plot.png)", "[[missing.png]]"]]]);
    const answers = links.current.get("book/main.md")!;
    expect(answers.get("[[unique.svg]]")).toEqual({ kind: "file", path: "assets/unique.svg" });
    expect(answers.get("[](figures/plot.png)")).toEqual({ kind: "file", path: "figures/plot.png", fromRoot: true });
    // Written explicitly from the folder, it means the folder.
    expect(answers.get("[](./figures/plot.png)")).toBeNull();
    expect(answers.get("[[missing.png]]")).toBeNull();
  });

  it("gives undefined until answered, then asks in the background", async () => {
    const { links, answered } = service();
    expect(links.target("book/main.md", "[[one]]")).toBeUndefined();
    await vi.waitFor(() => expect(answered).toHaveBeenCalled());
    expect(links.target("book/main.md", "[[one]]")).toEqual({ kind: "record", path: "book/one.md" });
  });

  it("asks again about every link when the collection changes, dropping older answers", async () => {
    let paths = records;
    const resolve: ResolveLinks = async (from, occurrences) => ok(occurrences.map((occurrence) => collectionLinks(paths).get(from)?.get(occurrence) ?? null));
    const { links, answered } = service(resolve);
    await links.ask([["book/main.md", ["[[two]]"]]]);
    expect(links.current.get("book/main.md")?.get("[[two]]")).toBeNull();
    const before = links.current;
    paths = [...records, "book/two.md"];
    await links.refresh();
    expect(links.current).not.toBe(before);
    expect(links.current.get("book/main.md")?.get("[[two]]")).toEqual({ kind: "record", path: "book/two.md" });
    expect(answered.mock.lastCall?.[1]).toBe(true);
  });

  it("says why the collection could not answer, and answers nothing meanwhile", async () => {
    let failing = true;
    const healthy = connect();
    const { links } = service(async (from, occurrences) => failing ? fail("Collection unavailable") : healthy(from, occurrences));
    await links.ask([["book/main.md", ["[[one]]"]]]);
    expect(links.problem?.message).toBe("Collection unavailable");
    expect(links.current.get("book/main.md")?.get("[[one]]")).toBeNull();
    failing = false;
    await links.refresh();
    expect(links.problem).toBeUndefined();
    expect(links.current.get("book/main.md")?.get("[[one]]")).toEqual({ kind: "record", path: "book/one.md" });
  });
});
