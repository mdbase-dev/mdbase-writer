import { readFileSync } from "node:fs";
import { MdbaseClient } from "@mdbase-dev/sdk";
import { MemoryReplica } from "@mdbase-dev/sdk/testing";
import { ManuscriptAssembler, type Assembly, type CslItem, type WriterRecord } from "@mdbase-writer/core";
import { afterEach, expect, it, vi } from "vitest";
import { NO_PEOPLE } from "../backend/comments.js";
import { NextWriterRecords } from "../backend/next-records.js";
import { fail, ok, type WriterBackend } from "../backend/types.js";
import { headings, headingAt } from "../ui/outline.js";
import { workspaceSaveNotice } from "../ui/records.js";
import { DraftStore } from "./drafts.js";
import { ManuscriptWorkspace } from "./workspace.js";
import { collectionLinks } from "@mdbase-writer/core/testing";

vi.mock("../compile/client.js", () => {
  class CompileClient {
    ready = Promise.resolve(0);
    send() {}
    onResult = () => () => {};
    onFailure = () => () => {};
    onUnanswered = () => () => {};
    terminate() {}
  }
  return { CompileClient, takeCompileClient: () => new CompileClient() };
});

const main = "main.md";
const opening = "# Manuscript\n\nOpening prose.\n";
const seeds = [17, 83, 291];

function random(seed: number) {
  return (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * limit);
  };
}

function asset(name: string) {
  return readFileSync(new URL(`../../../../packages/core/assets/csl/${name}`, import.meta.url), "utf8");
}

afterEach(() => vi.unstubAllGlobals());

async function fixture(beforeReconnect?: () => Promise<void>) {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("fetch", async (url: string) => {
    const name = new URL(url, "https://writer.test").pathname.split("/").pop()!;
    return new Response(name.endsWith(".docx") ? new Uint8Array([1]) : asset(name));
  });

  const replica = new MemoryReplica({ confirmDelayMs: 0 });
  replica.seed({ path: main, body: opening, frontmatter: { csl: "ieee", title: "Manuscript" } });
  async function connect() {
    const connector = replica.connector();
    let opened = false;
    return MdbaseClient.connect({
      app: { name: "writer-state-machine", version: "test" },
      connector: { ...connector, async open(hello, signal) {
        if (opened) await beforeReconnect?.();
        const result = await connector.open(hello, signal);
        opened = true;
        return result;
      } },
    });
  }
  let client = await connect();
  let lifetime = new AbortController();
  let records = new NextWriterRecords(client, lifetime.signal);
  const paths = new Set([main]);
  const listeners = new Set<(paths: readonly string[]) => void>();
  const backend: WriterBackend = {
    kind: "demo", collectionName: "State machine", draftNamespace: "state-machine",
    get records() { return records; },
    listManuscripts: async () => ok([]), createManuscript: async () => fail("unused"),
    resolveLinks: async (from, occurrences) => ok(occurrences.map((occurrence) => collectionLinks(paths).get(from)?.get(occurrence) ?? null)),
    deleteDocument: async () => fail("unused"), adoptManuscript: async () => fail("unused"),
    createRecord: async (path, body) => {
      replica.seed({ path, body });
      paths.add(path);
      return ok(path);
    },
    index: async () => ok({ recordPaths: [...paths], filePaths: [], notePaths: [] }),
    library: async () => ok([]), annotationPaths: async () => ok([]), annotationsForSource: async () => ok([]),
    readBody: async path => ok((await client.get({ path }, { include: { body: true } })).body ?? ""),
    readFile: async () => fail("unused"),
    comments: async () => ok([]), people: async () => NO_PEOPLE,
    createComment: async () => fail("unused"), changeComment: async () => fail("unused"),
    onExternalChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }, dispose() {},
  };
  const workspaces: ManuscriptWorkspace[] = [];
  return {
    replica,
    get client() { return client; },
    async reload() {
      lifetime.abort();
      client.close();
      client = await connect();
      lifetime = new AbortController();
      records = new NextWriterRecords(client, lifetime.signal);
    },
    remove(path: string) {
      paths.delete(path);
      replica.deleteElsewhere(path);
      for (const notify of listeners) notify([path]);
    },
    async open() {
      const workspace = new ManuscriptWorkspace(backend, main);
      workspaces.push(workspace);
      await vi.waitFor(() => expect(workspace.getSnapshot()).toMatchObject({
        phase: "ready", indexLoad: { phase: "ready" },
      }));
      return workspace;
    },
    async close() {
      try { await Promise.all(workspaces.map(workspace => workspace.dispose())); }
      finally { lifetime.abort(); client.close(); }
    },
  };
}

interface Chapter {
  path: string;
  title: string;
  label?: string;
  section?: string;
  cite?: string;
  target?: string;
}

function chapterBody(chapter: Chapter) {
  const { title, label, section, cite, target } = chapter;
  if (!section) return `# ${title}\n\n`;
  return `# ${title} {#${label}}\n\n## ${section}\n\nEvidence [@${cite}], see @${target}.\n`;
}

function assemblyView({ order, labels, diagnostics, debug, sources, unloaded }: Assembly) {
  return { order, labels, diagnostics, debug, sources, unloaded };
}

it.each(seeds)("maintains chapter, outline and citation state (seed %i)", async seed => {
  const pick = random(seed);
  const f = await fixture();
  const operations = new Set<string>();
  const assembler = new ManuscriptAssembler();
  const styles = new Map([["ieee", asset("ieee.csl")]]);
  const locales = new Map([["en-US", asset("locales-en-US.xml")]]);
  const library = new Map<string, CslItem>();
  const chapters: Chapter[] = [];
  let removed: Chapter | undefined;

  try {
    const workspace = await f.open();
    const snapshot = () => workspace.getSnapshot();
    const commands = ["create", "create", "move", "rename", "edit", "source", "edit", "detach", "delete"];
    let citationLibrary: ReadonlyMap<string, CslItem> = new Map();
    for (let step = 0; step < 48; step++) {
      // The opening sequence guarantees each transition; later steps mix them.
      let command = step < commands.length ? commands[step]! : commands[pick(commands.length)]!;
      if (!chapters.length && command !== "delete") command = "create";
      if (command === "delete" && !removed) command = "detach";
      const context = `seed ${seed}, step ${step}, ${command}`;
      const index = step === 4 || step === 7 ? 0 : step === 6 ? 1 : pick(chapters.length);
      const chapter = chapters[index];

      switch (command) {
        case "create": {
          const title = `Chapter ${step}`;
          const path = `chapters/chapter-${step}.md`;
          expect(await workspace.addChapter(title), context).toEqual(ok(path));
          chapters.push({ path, title });
          break;
        }
        case "move": {
          const to = (index + 1) % chapters.length;
          workspace.moveChapter(index, to);
          chapters.splice(index, 1);
          chapters.splice(to, 0, chapter!);
          break;
        }
        case "rename": {
          chapter!.title = `Revised ${step}`;
          expect(await workspace.renameChapter(chapter!.path, chapter!.title), context).toEqual(ok(undefined));
          break;
        }
        case "edit": {
          chapter!.label = `sec-${step}`;
          chapter!.section = `Evidence ${step}`;
          chapter!.cite = `source${pick(3)}`;
          chapter!.target = chapters[(index + 1) % chapters.length]?.label ?? chapter!.label;
          await workspace.activateChapter(chapter!.path);
          workspace.setBody(chapter!.path, chapterBody(chapter!));
          break;
        }
        case "source": {
          const key = (step === 5 ? chapters.find(row => row.cite)?.cite : undefined) ?? `source${pick(3)}`;
          if (step > 5 && library.has(key) && pick(3) === 0) library.delete(key);
          else library.set(key, { id: key, type: "book", title: `Edition ${step}` });
          citationLibrary = new Map(library);
          break;
        }
        case "detach": {
          if (removed || !chapter) break;
          removed = chapter;
          chapters.splice(index, 1);
          const body = snapshot().records.get(main)!.snapshot.body;
          const embed = `![[${chapter.path.slice(0, -3)}]]`;
          workspace.setBody(main, body.split("\n").filter(line => line !== embed).join("\n"));
          break;
        }
        case "delete":
          f.remove(removed!.path);
          await vi.waitFor(() => {
            const path = removed!.path;
            if (workspace.isEditing(path)) expect(snapshot().records.get(path)?.snapshot.state, context).toBe("deleted");
            else {
              expect(snapshot().recordProblems.has(path), context).toBe(true);
              expect(snapshot().records.has(path), context).toBe(false);
            }
          });
          removed = undefined;
          break;
      }
      operations.add(command);

      const order = chapters.map(row => row.path);
      expect(workspace.chapterPaths(), context).toEqual(order);
      const actualMain = snapshot().records.get(main)!.snapshot.body;
      expect(actualMain.startsWith(opening), context).toBe(true);
      const frontmatter = { csl: "ieee", title: "Manuscript" };
      const reference = new Map<string, WriterRecord>([
        [main, { path: main, frontmatter, body: opening + chapters.map(row => `\n![[${row.path.slice(0, -3)}]]\n`).join("") }],
      ]);
      const actual = new Map<string, WriterRecord>([[main, { path: main, frontmatter, body: actualMain }]]);
      for (const row of chapters) {
        const body = snapshot().records.get(row.path)!.snapshot.body;
        expect(body.split("\n").filter(Boolean), context).toEqual(chapterBody(row).split("\n").filter(Boolean));
        const outline = headings(body);
        expect(outline.map(({ text, level }) => [text, level]), context).toEqual(
          row.section ? [[row.title, 1], [row.section, 2]] : [[row.title, 1]],
        );
        for (const offset of [-1, ...outline.flatMap(item => [item.offset - 1, item.offset]), body.length]) {
          expect(headingAt(outline, offset), context).toEqual(outline.filter(item => item.offset <= offset).at(-1));
        }
        reference.set(row.path, { path: row.path, frontmatter: {}, body: chapterBody(row) });
        actual.set(row.path, { path: row.path, frontmatter: {}, body });
      }
      const input = { main, links: collectionLinks([main, ...order]), filePaths: new Set<string>(), styles, locales };
      const live = { ...input, records: actual, library: citationLibrary };
      const result = assembler.assemble(live);
      const fresh = new ManuscriptAssembler().assemble({ ...input, records: reference, library: citationLibrary });
      expect(result.order, context).toEqual([main, ...order]);
      expect(result.unloaded, context).toEqual([]);
      expect(result.labels, context).toEqual(new Set(chapters.flatMap(row => row.label ? [row.label] : [])));
      // Offsets and manuscript prose spacing can legitimately differ by edit history.
      expect(result.debug, context).toEqual(fresh.debug);
      const unknownLabels = chapters.flatMap(row => row.target && !result.labels.has(row.target) ? [row.target] : []);
      expect(result.diagnostics.flatMap(({ unknown }) => unknown?.kind === "label" ? [unknown.key] : []), context)
        .toEqual(unknownLabels);
      expect(result.diagnostics.map(({ record, unknown }) => ({ record, unknown })), context).toEqual(
        fresh.diagnostics.map(({ record, unknown }) => ({ record, unknown })),
      );
      // Exact sources and offsets must agree when the input bytes are identical.
      const uncached = assemblyView(new ManuscriptAssembler().assemble(live));
      expect(assemblyView(result), context).toEqual(uncached);
      expect(assemblyView(assembler.assemble(live)), context).toEqual(uncached);
    }
    expect(operations).toEqual(new Set(commands));
  } finally { await f.close(); }
});

it.each(seeds)("preserves offline drafts through reconnect and reload (seed %i)", async seed => {
  const pick = random(seed);
  let reconnect = Promise.resolve();
  let resume = () => {};
  const f = await fixture(() => reconnect);
  const store = new DraftStore("state-machine");
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  const remoteBody = async () => (await f.client.get({ path: main }, { include: { body: true } })).body;

  try {
    let workspace = await f.open();
    let confirmed = opening;
    const view = () => workspace.getSnapshot().records.get(main)!;
    // Every seed covers clean sync, explicit conflict merge, and recovery after closing in conflict.
    const outcomes = ["sync", "merge", "reload"];
    for (let round = 0; outcomes.length; round++) {
      const outcome = outcomes.splice(pick(outcomes.length), 1)[0]!;
      const context = `seed ${seed}, round ${round}, ${outcome}`;
      reconnect = new Promise<void>(resolve => { resume = resolve; });
      f.replica.dropConnections();
      await vi.waitFor(() => expect(f.client.link, context).toBe("reconnecting"));

      let local = confirmed;
      const edits = 2 + pick(4);
      for (let edit = 0; edit < edits; edit++) {
        local += `\nLocal ${round}.${edit}: café 🧭\n`;
        workspace.setBody(main, local);
        expect(store.read(main), context).toMatchObject({ body: local, baseBody: confirmed });
      }
      const remoteAddition = `\nRemote ${round}: concurrent prose.\n`;
      const remote = confirmed + remoteAddition;
      if (outcome !== "sync") f.replica.editElsewhere(main, { body: remote, frontmatter: { external: round } });
      expect(view(), context).toMatchObject({ localSaved: true, snapshot: { body: local, dirty: true } });
      resume();
      await vi.waitFor(() => expect(f.client.link, context).toBe("open"));
      events.dispatchEvent(new Event("online"));

      if (outcome === "sync") {
        await vi.waitFor(() => expect(view().snapshot, context).toMatchObject({ state: "saved", body: local }));
        confirmed = local;
      } else {
        await vi.waitFor(() => expect(view().snapshot, context).toMatchObject({ state: "conflict", body: local, remote: { body: remote } }));
        expect(workspaceSaveNotice(view().snapshot.state, false), context).toMatchObject({ tone: "attention", label: "Changed elsewhere" });
        expect((await workspace.retrySave()).ok, context).toBe(false);
        expect(await remoteBody(), context).toBe(remote);
        expect(store.read(main)?.body, context).toBe(local);
        if (outcome === "reload") {
          await workspace.dispose();
          // A page reload keeps localStorage and discards in-memory sessions.
          await f.reload();
          workspace = await f.open();
          expect(view().snapshot.body, context).toBe(remote);
          expect(workspace.getSnapshot().recoveredDrafts.get(main)?.body, context).toBe(local);
          expect(workspace.localDrafts()[0]?.[1], context).toContain(local);
          workspace.setBody(main, "Should be blocked");
          expect(view().snapshot.body, context).toBe(remote);
          expect((await workspace.retrySave()).ok, context).toBe(false);
          workspace.restoreDraft(main);
          expect(view().snapshot.body, context).toBe(local);
          workspace.setBody(main, local + remoteAddition);
        } else {
          workspace.resolveConflict(main, { body: local + remoteAddition });
        }
        expect((await workspace.retrySave()).ok, context).toBe(true);
        confirmed = local + remoteAddition;
        const record = await f.client.get({ path: main }, { include: { body: true } });
        expect(record?.frontmatter["external"], context).toBe(round);
      }
      expect(await remoteBody(), context).toBe(confirmed);
      expect(store.read(main), context).toBeNull();
      expect(workspace.hasUnsavedChanges(), context).toBe(false);
    }
  } finally { resume(); await f.close(); }
}, 15_000);
