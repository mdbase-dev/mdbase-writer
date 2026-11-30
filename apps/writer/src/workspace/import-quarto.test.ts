import { describe, expect, it, vi } from "vitest";

vi.mock("../compile/styles.js", () => ({ loadStyles: async () => ({ styles: new Map(), locales: new Map() }) }));

import { fail, ok, type WriterBackend } from "../backend/types.js";
import { zip } from "../export/zip.js";
import { importQuarto, zipProject } from "./import-quarto.js";

function backend(options: { files?: boolean; write?: (path: string) => ReturnType<NonNullable<WriterBackend["writeFile"]>> } = {}) {
  const records: [string, string][] = [];
  const files: string[] = [];
  const manuscripts: unknown[] = [];
  const fake = {
    index: async () => ok({ recordPaths: ["manuscripts/paper/old.md"], filePaths: [], notePaths: [] }),
    createRecord: async (path: string, body: string) => { records.push([path, body]); return ok(path); },
    importManuscript: async (input: unknown) => { manuscripts.push(input); return ok("manuscripts/paper-2/paper.md"); },
    ...(options.files ? { writeFile: async (path: string) => { files.push(path); return options.write ? options.write(path) : ok(path); } } : {}),
  } as unknown as WriterBackend;
  return { fake, records, files, manuscripts };
}

const project = () => zipProject(new Blob([zip([
  ["paper/paper.qmd", "---\ntitle: Paper\n---\n\n{{< include _one.qmd >}}\n\n![F](f.png)\n"],
  ["paper/_one.qmd", "# One\n"],
  ["paper/f.png", new Uint8Array([1, 2])],
]) as BlobPart]));

describe("importQuarto", () => {
  it("creates the records, then the manuscript, in a new folder", async () => {
    const { fake, records, files, manuscripts } = backend({ files: true });
    const result = await importQuarto(fake, await project(), "paper.zip", "intent-1");
    expect(records).toEqual([["manuscripts/paper-2/one.md", "# One\n"]]);
    expect(files).toEqual(["manuscripts/paper-2/f.png"]);
    expect(manuscripts).toEqual([{ path: "manuscripts/paper-2/paper.md", body: "\n![[one]]\n\n![F](f.png)\n", frontmatter: { title: "Paper" }, intent: "intent-1" }]);
    expect(result).toEqual({ path: "manuscripts/paper-2/paper.md", problems: [] });
  });

  it("lists the files a write refused, and reports a file saved under another name", async () => {
    const refused = backend({ files: true, write: async () => fail("Writer is not allowed to add files to this collection.") });
    expect((await importQuarto(refused.fake, await project(), "paper.zip", "intent-3")).problems)
      .toEqual(["Writer did not add these files to the collection; copy them in from the project: manuscripts/paper-2/f.png"]);
    const renamed = backend({ files: true, write: async () => ok("manuscripts/paper-2/f-2.png") });
    expect((await importQuarto(renamed.fake, await project(), "paper.zip", "intent-4")).problems)
      .toEqual(["manuscripts/paper-2/f.png was taken, so the file was saved as manuscripts/paper-2/f-2.png; update links to it."]);
  });

  it("lists the files to copy when the collection cannot store them", async () => {
    const { fake } = backend();
    const result = await importQuarto(fake, await project(), "paper.zip", "intent-2");
    expect(result.problems).toEqual(["Writer did not add these files to the collection; copy them in from the project: manuscripts/paper-2/f.png"]);
  });
});
