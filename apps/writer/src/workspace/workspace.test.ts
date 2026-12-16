import { readFileSync } from "node:fs";
import { MemoryReplica } from "@mdbase-dev/sdk/testing";
import { MdbaseClient, MdbaseError } from "@mdbase-dev/sdk";
import { splitFrontmatter } from "@mdbase-writer/core/records";
import { parseBibliography } from "@mdbase-writer/core/bibliography";
import { ManuscriptStats } from "../ui/stats.js";
import { searchManuscript } from "../ui/search.js";
import { wordCount } from "../words.js";
import { unzip } from "../export/unzip.js";
import { createDemoApp, demoContracts, demoRecord } from "../backend/demo-fixture.js";
import { askCollectionLinks } from "../backend/native.js";
import { NativeWriterBackend } from "../backend/native.js";
import { toDocx } from "../export/pandoc.js";
import { NextWriterRecords } from "../backend/next-records.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fail, ok, type CollectionDelta, type WriterBackend } from "../backend/types.js";
import type { CommentRecord, CommentThread } from "@mdbase-dev/ui/comments";
import { NO_PEOPLE } from "../backend/comments.js";
import { DraftStore, type LocalDraft } from "./drafts.js";
import { discoveredDiagnostics, ManuscriptWorkspace } from "./workspace.js";
import { collectionLinks } from "@mdbase-writer/core/testing";

vi.mock("../compile/client.js", () => { class CompileClient {
  ready = Promise.resolve(0);
  send = vi.fn();
  onResult = () => () => {};
  onFailure = () => () => {};
  onUnanswered = () => () => {};
  exportPdf = vi.fn(async () => ({ bytes: new Uint8Array([1]) }));
  terminate() {}
} return { CompileClient, takeCompileClient: () => new CompileClient() }; });
vi.mock("../export/pandoc.js", () => ({
  preparePandoc: vi.fn(),
  toDocx: vi.fn(async () => ({ id: 1, bytes: new Uint8Array([1]), warnings: [] })),
}));

const clients: MdbaseClient[] = [];
const recordScopes: AbortController[] = [];
const workspaces: ManuscriptWorkspace[] = [];
let serial = 0;
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  vi.stubGlobal("fetch", async (url: string) => {
    const name = url.split("?")[0]!.split("/").pop()!;
    if (name.endsWith(".docx")) return new Response(new Uint8Array([1]));
    return new Response(readFileSync(new URL(`../../../../packages/core/assets/csl/${name}`, import.meta.url), "utf8"));
  });
});
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => workspace.dispose()));
  for (const scope of recordScopes.splice(0)) scope.abort();
  for (const client of clients.splice(0)) client.close();
  vi.unstubAllGlobals();
});
async function fixture(reconnect?: Promise<void>) {
  const replica = new MemoryReplica({ confirmDelayMs: 0 });
  const connector = replica.connector();
  let connected = false;
  const client = reconnect ? await MdbaseClient.connect({
    app: { name: "writer-offline-test", version: "test" },
    connector: { ...connector, async open(hello, signal) {
      if (connected) await reconnect;
      const result = await connector.open(hello, signal);
      connected = true;
      return result;
    } },
  }) : await replica.client();
  clients.push(client);
  const scope = new AbortController(); recordScopes.push(scope);
  // Use a small real CSL style for workspace-state tests. Repeatedly parsing
  // the much larger Chicago style dominates their CI budget; core tests cover it.
  replica.seed({ path: "main.md", body: "# Main\n\n![[chapters/one]]\n", types: ["custom"], frontmatter: { type: "custom", local_title: "Mapped title", local_style: "ieee" } });
  replica.seed({ path: "chapters/one.md", body: "# First chapter\n\n![[two]]\n" });
  replica.seed({ path: "chapters/two.md", body: "# Nested chapter\n\nComplete text.\n\n![Figure](image.svg)\n" });
  const backend: WriterBackend = {
    kind: "demo", collectionName: "Tests", draftNamespace: `test-${serial++}`,
    records: new NextWriterRecords(client, scope.signal),
    manuscriptBindings: async () => ok([{ name: "custom", fields: { title: "local_title", csl: "local_style", authors: "local_authors" } }]),
    listManuscripts: async () => ok([]), createManuscript: async () => fail("unused"), deleteDocument: async () => fail("unused"), adoptManuscript: async () => fail("unused"), createRecord: async () => fail("unused"),
    index: async () => ok({ recordPaths: ["main.md", "chapters/one.md", "chapters/two.md"], filePaths: ["chapters/image.svg"], notePaths: [] }),
    // The replica answers for records; the image lives only in this fixture's index.
    resolveLinks: async (from, occurrences) => {
      const answers = await askCollectionLinks(client, from, occurrences);
      const files = collectionLinks([], ["chapters/image.svg"]).get(from)!;
      return ok(answers.map((answer, i) => answer ?? files.get(occurrences[i]!) ?? null));
    },
    library: async () => ok([]), annotationPaths: async () => ok([]), annotationsForSource: async () => ok([]), readBody: async (path) => ok((await client.get({path}, {include: {body: true}})).body ?? ""),
    readFile: vi.fn(async () => ok(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>'))),
    comments: async () => ok([]), people: async () => NO_PEOPLE, createComment: async () => fail("unused"), changeComment: async () => fail("unused"),
    onExternalChange: () => () => {}, dispose() {},
  };
  const open = (linkedId?: string) => { const workspace = new ManuscriptWorkspace(backend, "main.md", linkedId); workspaces.push(workspace); return workspace; };
  return { backend, replica, client, open };
}
const ready = async (workspace: ManuscriptWorkspace) => vi.waitFor(() => expect(workspace.getSnapshot().phase).toBe("ready"));

it.each(["clean", "dirty", "settings", "blocked storage"])("stops a linked session on a synced type change and retries safely (%s)", async mode => {
  const { replica, client, open } = await fixture();
  const { id, path } = await client.get({ path: "main.md" });
  const workspace = open(id);
  await ready(workspace);
  replica.editElsewhere(path, { body: "Still a manuscript" });
  await vi.waitFor(() => expect(workspace.getSnapshot().records.get(path)?.snapshot.body).toBe("Still a manuscript"));
  if (mode === "blocked storage") vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("Quota exceeded"); });
  if (mode === "dirty" || mode === "blocked storage") workspace.setBody(path, "Local words");
  if (mode === "settings") workspace.stageFrontmatter(path, { title: "Local title" });

  replica.seed({ id, path, types: ["note"], body: "Ordinary note" });
  await vi.waitFor(() => expect(workspace.getSnapshot().phase).toBe("failed"));
  expect(workspace.getSnapshot().problem).toContain("no longer be a manuscript");
  expect(workspace.getSnapshot().records.has(path)).toBe(false);
  expect(workspace.getSnapshot().recoveredDrafts.has(path)).toBe(mode !== "clean");
  workspace.setBody(path, "Late editor callback");
  await workspace.retrySave();
  const note = await client.get({ path }, { include: { body: true } });
  expect(note.body).toBe("Ordinary note");
  expect(note.frontmatter["local_title"]).toBeUndefined();
  if (mode !== "clean") expect(new Map(workspace.localDrafts()).get(path)).toContain(mode === "settings" ? "Local title" : "Local words");
  await workspace.retryOpen();
  expect(workspace.getSnapshot().phase).toBe("failed");
  if (mode === "blocked storage") { expect(workspace.getSnapshot().draftProblem).toBeTruthy(); return; }
  replica.seed({ id, path, types: ["custom"], body: "Restored manuscript" });
  await workspace.retryOpen();
  await ready(workspace);
  expect(workspace.getSnapshot().records.get(path)?.snapshot.body).toBe("Restored manuscript");
  expect(workspace.getSnapshot().recoveredDrafts.has(path)).toBe(mode !== "clean");
});

it("keeps both chapter versions when a remote edit arrives after offline typing", async () => {
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  let allowReconnect!: () => void;
  const reconnect = new Promise<void>(resolve => { allowReconnect = resolve; });
  const { backend, replica, client, open } = await fixture(reconnect);
  const workspace = open();
  const path = "chapters/one.md";
  const chapter = () => workspace.getSnapshot().records.get(path);
  const store = new DraftStore(backend.draftNamespace!);
  await vi.waitFor(() => expect(chapter()?.snapshot.state).toBe("saved"));
  await workspace.activateChapter(path);
  const baseBody = chapter()!.snapshot.body;
  const local = `${baseBody}\nDraft typed offline.\n`;
  const remote = `${baseBody}\nAn edit from another device.\n`;

  try {
    replica.dropConnections();
    await vi.waitFor(() => expect(client.link).toBe("reconnecting"));
    workspace.setBody(path, local);
    expect(chapter()).toMatchObject({ localSaved: true, snapshot: { body: local, dirty: true } });
    expect(store.read(path)).toMatchObject({ body: local, baseBody });
    replica.editElsewhere(path, { body: remote });
    expect(chapter()?.snapshot.body).toBe(local);
  } finally {
    allowReconnect();
  }

  await vi.waitFor(() => expect(client.link).toBe("open"));
  events.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(chapter()).toMatchObject({ localSaved: true, snapshot: { state: "conflict", body: local, remote: { body: remote } } }));
  expect(workspace.hasUnsavedChanges()).toBe(true);
  expect(store.read(path)).toMatchObject({ body: local, baseBody });
  expect(workspace.localDrafts().find(([at]) => at === path)?.[1]).toContain(local);
  expect((await workspace.retrySave(path)).ok).toBe(false);
  expect((await client.get({ path }, { include: { body: true } })).body).toBe(remote);

  const merged = `${local}\nAn edit from another device.\n`;
  workspace.resolveConflict(path, { body: merged });
  expect((await workspace.retrySave(path)).ok).toBe(true);
  expect((await client.get({ path }, { include: { body: true } })).body).toBe(merged);
  expect(store.read(path)).toBeNull();
});

it.each(["confirmed", "superseded", "rejected"] as const)("keeps an offline device save until it is %s", async outcome => {
  const { backend, replica, client, open } = await fixture();
  const path = "chapters/one.md";
  const store = new DraftStore(backend.draftNamespace!);
  const local = "# Local chapter\n\nThis text was edited offline.\n";
  const latest = `${local}\nMore local typing after the device save.\n`;
  const remote = "# Collection chapter\n\nThis text arrived from another device.\n";
  const workspace = open();
  await vi.waitFor(() => expect(workspace.getSnapshot().records.get(path)?.snapshot.state).toBe("saved"));
  await workspace.activateChapter(path);
  const lease = await backend.records.open(path, { autosave: { idleMs: 1_000 }, timeoutMs: 15_000 });
  if (!lease.ok) throw new Error(lease.problem.code);
  try {
    replica.setOnline(false);
    workspace.setBody(path, local);
    expect((await lease.value.session.flush({ timeoutMs: 100 })).ok).toBe(true);
    expect(workspace.getSnapshot().records.get(path)?.snapshot).toMatchObject({ state: "saved_on_device", body: local });
    expect(store.read(path)?.body).toBe(local);
    const pending = await client.pendingWrites();
    expect(pending).toHaveLength(1);

    // The next workspace opens the same pending record before the log comes back.
    await workspace.dispose();
    const reopened = open();
    await vi.waitFor(() => expect(reopened.getSnapshot().records.get(path)?.snapshot.state).toBe("saved_on_device"));
    expect(reopened.getSnapshot().recoveredDrafts.size).toBe(0);
    expect(store.read(path)?.body).toBe(local);

    if (outcome === "rejected") {
      replica.reject(pending[0]!.receipt.mutation);
      replica.editElsewhere(path, { body: remote });
    }
    if (outcome === "superseded") reopened.setBody(path, latest);
    replica.setOnline(true);
    if (outcome === "superseded") await reopened.retrySave(path);
    if (outcome !== "rejected") {
      const expected = outcome === "superseded" ? latest : local;
      await vi.waitFor(() => expect(reopened.getSnapshot().records.get(path)?.snapshot).toMatchObject({ state: "saved", body: expected }));
      expect(store.read(path)).toBeNull();
      expect(reopened.hasUnsavedChanges()).toBe(false);
    } else {
      await vi.waitFor(() => {
        const state = reopened.getSnapshot().records.get(path)?.snapshot.state;
        expect(state === "conflict" || state === "saved").toBe(true);
      });
      const snap = reopened.getSnapshot().records.get(path)!.snapshot;
      expect(reopened.localDrafts().find(([at]) => at === path)?.[1]).toContain(local);
      expect(store.read(path)?.body).toBe(local);
      expect(reopened.hasUnsavedChanges()).toBe(true);
      expect((await client.get({ path }, { include: { body: true } })).body).toBe(remote);
      if (snap.state === "conflict") {
        expect(snap.body).toBe(local);
        expect(snap.remote?.body).toBe(remote);
        reopened.resolveConflict(path, "mine");
      } else {
        expect(snap.body).toBe(remote);
        expect(reopened.getSnapshot().recoveredDrafts.get(path)?.body).toBe(local);
        reopened.restoreDraft(path);
      }
      expect((await reopened.retrySave(path)).ok).toBe(true);
      expect((await client.get({ path }, { include: { body: true } })).body).toBe(local);
    }
  } finally {
    replica.setOnline(true);
    lease.value.release();
  }
});

it("retries unsettled saves on focus as well as reconnect and removes both listeners on disposal", async () => {
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  const workspace = (await fixture()).open();
  await ready(workspace);
  const save = vi.spyOn(workspace, "retrySave").mockResolvedValue(ok(undefined));
  events.dispatchEvent(new Event("focus"));
  expect(save).not.toHaveBeenCalled();
  workspace.setBody("main.md", "[test] local changes");
  events.dispatchEvent(new Event("focus"));
  expect(save).toHaveBeenCalledTimes(1);
  events.dispatchEvent(new Event("online"));
  expect(save).toHaveBeenCalledTimes(2);
  await workspace.dispose();
  events.dispatchEvent(new Event("focus"));
  events.dispatchEvent(new Event("online"));
  expect(save).toHaveBeenCalledTimes(2);
});

it("deletes the open manuscript through the backend and clears its local draft (#210)", async () => {
  const { backend, open } = await fixture();
  const deleteDocument = vi.fn<WriterBackend["deleteDocument"]>(async () => ok(undefined));
  backend.deleteDocument = deleteDocument;
  const workspace = open();
  await ready(workspace);
  workspace.setBody("main.md", "Unsaved local edit");
  const drafts = new DraftStore(workspace.namespace);
  expect(drafts.read("main.md")).not.toBeNull();
  expect(await workspace.deleteDocument()).toEqual(ok(undefined));
  expect(deleteDocument).toHaveBeenCalledWith("main.md");
  expect(drafts.read("main.md")).toBeNull();
});

describe("workspace reliability", () => {
  it.each([{ paths: [] }, { paths: ["annotations/quote.md"] }])("invalidates quotation content on reset with $paths even when membership stays the same", async ({ paths }) => {
    const { backend, open } = await fixture();
    let changed!: (delta: CollectionDelta) => void;
    backend.onCollectionChange = listener => { changed = listener; return () => {}; };
    backend.annotationPaths = vi.fn(async () => ok(["annotations/quote.md"]));
    backend.readBody = vi.fn(backend.readBody);
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().annotationsLoad.phase).toBe("ready"));
    const version = workspace.getSnapshot().annotationVersion;
    changed({ paths, reset: true });
    await workspace["metadataJobs"].annotationsLoad;
    expect(workspace.getSnapshot().annotationPaths).toEqual(new Set(["annotations/quote.md"]));
    expect(workspace.getSnapshot().annotationVersion).toBe(version + 1);
    expect(backend.annotationPaths).toHaveBeenCalledTimes(2);
    expect(backend.readBody).not.toHaveBeenCalled();
  });

  it("keeps quotation content cached for an unrelated reset and refreshes a content-only annotation delta", async () => {
    const { backend, open } = await fixture();
    let changed!: (delta: CollectionDelta) => void;
    backend.onCollectionChange = listener => { changed = listener; return () => {}; };
    backend.annotationPaths = vi.fn(async () => ok(["annotations/quote.md"]));
    backend.index = vi.fn(backend.index);
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().annotationsLoad.phase).toBe("ready"));
    const version = workspace.getSnapshot().annotationVersion;
    changed({ paths: ["main.md"], reset: true });
    await workspace["metadataJobs"].annotationsLoad;
    expect(workspace.getSnapshot().annotationVersion).toBe(version);
    changed({ paths: ["annotations/quote.md"], annotations: true });
    await workspace["metadataJobs"].annotationsLoad;
    expect(workspace.getSnapshot().annotationVersion).toBe(version + 1);
    expect(backend.annotationPaths).toHaveBeenCalledTimes(3);
    expect(backend.index).toHaveBeenCalledTimes(2);
  });

  it("refuses chapter creation before the main record session is open", async () => {
    const { backend, open } = await fixture();
    const recordOpen = backend.records.open.bind(backend.records);
    let finish!: () => void;
    backend.records.open = (path, ...args) => path === "main.md" ? new Promise(resolve => { finish = () => { void recordOpen(path, ...args).then(resolve); }; }) : recordOpen(path, ...args);
    backend.createRecord = vi.fn(async path => ok(path));
    const workspace = open();
    await vi.waitFor(() => expect(workspace.getSnapshot().indexLoad.phase).toBe("ready"));
    expect(await workspace.addChapter("Not yet")).toEqual(fail("The manuscript is still opening."));
    expect(backend.createRecord).not.toHaveBeenCalled();
    finish();
    await ready(workspace);
  });

  it("says its chapters are pending until the collection answers where the embeds lead", async () => {
    const { backend, open } = await fixture();
    const resolve = backend.resolveLinks.bind(backend);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    backend.resolveLinks = async (from, occurrences) => { await held; return resolve(from, occurrences); };
    const workspace = open();
    await ready(workspace);
    expect(workspace.chaptersPending()).toBe(true);
    expect(workspace.chapterPaths()).toEqual([null]);
    release();
    await vi.waitFor(() => expect(workspace.chaptersPending()).toBe(false));
    expect(workspace.chapterPaths()).toEqual(["chapters/one.md"]);
  });

  it("uses a ready watch index without waiting for the obsolete initial request", async () => {
    const { backend, replica, client, open } = await fixture();
    const initial = await backend.index();
    if (!initial.ok) throw new Error(initial.message);
    let finish!: (value: typeof initial) => void;
    let changed!: (delta: CollectionDelta) => void;
    backend.index = () => new Promise(resolve => { finish = resolve; });
    backend.onCollectionChange = listener => { changed = listener; return () => {}; };
    backend.createRecord = vi.fn(async (path, body) => { replica.seed({ path: path, body }); return ok(path); });
    const workspace = open();
    await ready(workspace);
    const added = workspace.addChapter("Watch ready");
    changed({ paths: [], index: { ...initial.value, recordPaths: [...initial.value.recordPaths, "chapters/newer.md"] } });
    await vi.waitFor(() => expect(backend.createRecord).toHaveBeenCalledOnce());
    expect(await added).toEqual(ok("chapters/watch-ready.md"));
    finish(initial);
    await workspace["metadataJobs"].indexLoad;
    expect(workspace.getSnapshot().recordPaths).toContain("chapters/newer.md");
    expect(workspace.readingOrder()).toContain("chapters/watch-ready.md");
  });

  it("refuses a pending chapter when index readiness fails", async () => {
    const { backend, open } = await fixture();
    let changed!: (delta: CollectionDelta) => void;
    backend.index = () => new Promise(() => {});
    backend.onCollectionChange = listener => { changed = listener; return () => {}; };
    backend.createRecord = vi.fn(async path => ok(path));
    const workspace = open();
    await ready(workspace);
    const added = workspace.addChapter("No index");
    changed({ paths: [], problem: "Index unavailable" });
    expect(await added).toEqual(fail("Index unavailable"));
    expect(backend.createRecord).not.toHaveBeenCalled();
  });

  it("cancels a pending chapter when the workspace closes before index readiness", async () => {
    const { backend, open } = await fixture();
    backend.index = () => new Promise(() => {});
    backend.createRecord = vi.fn(async path => ok(path));
    const workspace = open();
    await ready(workspace);
    const added = workspace.addChapter("Closed workspace");
    await workspace.dispose();
    expect(await added).toEqual(fail("The manuscript was closed."));
    expect(backend.createRecord).not.toHaveBeenCalled();
  });

  it("does not replace a newer collection index with the initial index response", async () => {
    const { backend, open } = await fixture();
    const initial = await backend.index();
    let finish!: (value: typeof initial) => void;
    let changed!: (delta: CollectionDelta) => void;
    backend.index = () => new Promise(resolve => { finish = resolve; });
    backend.onCollectionChange = listener => { changed = listener; return () => {}; };
    const workspace = open();
    await ready(workspace);
    if (!initial.ok) throw new Error(initial.message);
    const newer = { ...initial.value, recordPaths: [...initial.value.recordPaths, "chapters/newer.md"] };
    changed({ paths: ["chapters/newer.md"], index: newer });
    finish(initial);
    await workspace["metadataJobs"].indexLoad;
    expect(workspace.getSnapshot().recordPaths).toEqual(newer.recordPaths);
    expect(workspace.getSnapshot().indexLoad.phase).toBe("ready");
  });

  it("waits for index discovery before creating a chapter and keeps its full reading order", async () => {
    const { backend, replica, client, open } = await fixture();
    const initial = await backend.index();
    let finish!: (value: typeof initial) => void;
    backend.index = () => new Promise(resolve => { finish = resolve; });
    backend.createRecord = vi.fn(async (path, body) => { replica.seed({ path: path, body }); return ok(path); });
    const workspace = open();
    await ready(workspace);
    const added = workspace.addChapter("New chapter");
    await Promise.resolve();
    expect(backend.createRecord).not.toHaveBeenCalled();
    finish(initial);
    expect(await added).toEqual(ok("chapters/new-chapter.md"));
    if (!initial.ok) throw new Error(initial.message);
    expect(workspace.getSnapshot().recordPaths).toEqual([...initial.value.recordPaths, "chapters/new-chapter.md"]);
    expect(workspace.readingOrder()).toContain("chapters/new-chapter.md");
    expect(workspace.getSnapshot().records.get("main.md")?.snapshot.body).toContain("![[chapters/new-chapter]]");
  });

  it("retries a failed comment under the same intent", async () => {
    const { backend, open } = await fixture();
    const createComment = vi.fn<WriterBackend["createComment"]>(async () => fail("Reply lost"));
    backend.createComment = createComment;
    const workspace = open();
    await workspace.addComment({ record: "main.md" }, "Hi");
    await workspace.addComment({ record: "main.md" }, "Hi");
    const [first, retry] = createComment.mock.calls.map(([input]) => input.intent);
    expect(retry).toEqual(expect.any(String));
    expect(retry).toBe(first);
  });
  it("holds one entry per comment when a refresh in flight already includes the new one (issue 99)", async () => {
    const { backend, open } = await fixture();
    const workspace = open(); await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().commentsLoad.phase).toBe("ready"));
    const comment = { path: "comments/new.md", document: "[[main]]", text: "Hi" } as unknown as CommentRecord;
    const reply = { path: "comments/reply.md", text: "Re" } as unknown as CommentRecord;
    let confirm!: (record: CommentRecord) => void;
    backend.createComment = () => new Promise(resolve => { confirm = (record) => resolve(ok(record)); });
    // The refresh started by the write's echo answers before the create's readback does.
    backend.comments = async () => ok([comment]);
    const added = workspace.addComment({ record: "main.md" }, "Hi");
    await workspace.loadComments();
    confirm(comment);
    expect((await added).ok).toBe(true);
    expect(workspace.getSnapshot().comments.map((c) => c.path)).toEqual(["comments/new.md"]);
    // The same for a reply, with the refresh still in flight when the reply is confirmed.
    let answer!: () => void;
    backend.comments = () => new Promise(resolve => { answer = () => resolve(ok([comment, reply])); });
    const replied = workspace.reply({ root: comment } as unknown as CommentThread, "Re");
    const refreshed = workspace.loadComments();
    confirm(reply);
    await replied;
    answer(); await refreshed;
    expect(workspace.getSnapshot().comments.map((c) => c.path)).toEqual(["comments/new.md", "comments/reply.md"]);
  });
  it("never lets an older account check replace a newer one (issue 91)", async () => {
    const { backend, open } = await fixture();
    const workspace = open(); await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().commentsLoad.phase).toBe("ready"));
    const answers: ((people: Awaited<ReturnType<WriterBackend["people"]>>) => void)[] = [];
    backend.people = () => new Promise(resolve => { answers.push(resolve); });
    const comments = workspace.loadComments();
    const refreshed = workspace.refreshPeople();
    answers[1]!({ ...NO_PEOPLE, me: { link: "[[people/me]]", name: "Me" }, signing: { kind: "linked" } });
    await refreshed;
    answers[0]!({ ...NO_PEOPLE, signing: { kind: "unlinked" } });
    await comments;
    expect(workspace.getSnapshot().commentsLoad.phase).toBe("ready");
    expect(workspace.getSnapshot().people.signing).toEqual({ kind: "linked" });
  });
  it("sends only worker deltas and no unchanged collection data for unrelated edits", async () => {
    const { backend, open } = await fixture();
    const known = { key: "known", path: "sources/known.md", title: "Known", item: { id: "known", type: "book", title: "Known" } };
    backend.library = async () => ok([known]);
    let listener!: (delta: CollectionDelta) => void;
    backend.onCollectionChange = (next) => { listener = next; return () => {}; };
    const workspace = open(); await ready(workspace);
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "init" })));
    await workspace.exportBundle();
    const send = vi.mocked(workspace["compile"].send);
    send.mockClear();
    const index = workspace.getSnapshot().recordIndex;
    listener({ paths: ["notes/unrelated.md"] });
    expect(workspace.getSnapshot().recordIndex).toBe(index);
    expect(send).not.toHaveBeenCalled();
    const added = { key: "added", path: "sources/added.md", title: "Added", item: { id: "added", type: "book", title: "Added" } };
    const previous = workspace.getSnapshot();
    listener({ paths: [added.path], library: [known, added], index: { recordPaths: [...previous.recordPaths, added.path], filePaths: previous.filePaths, notePaths: [] } });
    expect(send).toHaveBeenCalledWith({ type: "library-delta", upsert: [added.item], remove: [] });
    // Record paths no longer reach the worker: the collection answers again about links instead.
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "collection-delta" }));
    expect(send.mock.calls.some(([m]) => ["library", "collection", "quotations"].includes(m.type))).toBe(false);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "links", reset: true })));
    send.mockClear();
    listener({ paths: [added.path], library: [known], index: { recordPaths: previous.recordPaths, filePaths: previous.filePaths, notePaths: [] } });
    expect(send).toHaveBeenCalledWith({ type: "library-delta", upsert: [], remove: ["added"] });
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "collection-delta" }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "links", reset: true })));
  });

  it("keeps ready discovery visible across save echoes, atomically replaces it, and reports real refresh failures", async () => {
    const { backend, open } = await fixture();
    let changed!: (delta: CollectionDelta) => void;
    backend.onCollectionChange = (listener) => { changed = listener; return () => {}; };
    const workspace = open();
    expect(workspace.getSnapshot()).toMatchObject({ indexLoad: { phase: "loading" }, libraryLoad: { phase: "loading" }, annotationsLoad: { phase: "loading" } });
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot()).toMatchObject({ indexLoad: { phase: "ready" }, libraryLoad: { phase: "ready" }, annotationsLoad: { phase: "ready" } }));
    const previous = workspace.getSnapshot();
    const states: string[][] = [];
    workspace.subscribe(() => { const snapshot = workspace.getSnapshot(); states.push([snapshot.indexLoad.phase, snapshot.libraryLoad.phase, snapshot.annotationsLoad.phase]); });
    let finishIndex!: (value: Awaited<ReturnType<WriterBackend["index"]>>) => void;
    let finishLibrary!: (value: Awaited<ReturnType<WriterBackend["library"]>>) => void;
    let finishAnnotations!: (value: Awaited<ReturnType<WriterBackend["annotationPaths"]>>) => void;
    backend.index = () => new Promise(resolve => { finishIndex = resolve; });
    backend.library = () => new Promise(resolve => { finishLibrary = resolve; });
    backend.annotationPaths = () => new Promise(resolve => { finishAnnotations = resolve; });
    changed({ paths: ["main.md"], reset: true });
    expect(states.every(phases => !phases.includes("loading"))).toBe(true);
    expect(workspace.getSnapshot().recordIndex).toBe(previous.recordIndex);
    expect(workspace.getSnapshot().library).toBe(previous.library);
    expect(workspace.getSnapshot().annotationPaths).toBe(previous.annotationPaths);
    finishIndex(ok({ recordPaths: ["main.md"], filePaths: [], notePaths: [] }));
    const source = { key: "new", path: "sources/new.md", title: "New", item: { id: "new", type: "book", title: "New" } };
    finishLibrary(ok([source]));
    finishAnnotations(ok(["annotations/new.md"]));
    await vi.waitFor(() => expect(workspace.getSnapshot()).toMatchObject({ recordPaths: ["main.md"], library: [source] }));
    expect(workspace.getSnapshot().annotationPaths).toEqual(new Set(["annotations/new.md"]));
    expect(states.every(phases => !phases.includes("loading"))).toBe(true);
    const latest = workspace.getSnapshot();
    backend.index = async () => { throw new MdbaseError({ code: "invalid_request", recovery: "fix_request", reason: "cursor_stale", message: "raw_server_failure" }); };
    backend.library = async () => ok([source]);
    backend.annotationPaths = async () => ok(["annotations/new.md"]);
    changed({ paths: [], reset: true });
    await vi.waitFor(() => expect(workspace.getSnapshot().indexLoad).toEqual({ phase: "failed", problem: "The library changed while loading. Try again.", details: "invalid_request: cursor_stale" }));
    expect(workspace.getSnapshot().recordIndex).toBe(latest.recordIndex);
    expect(states.every(phases => !phases.includes("loading"))).toBe(true);
    backend.index = async () => ok({ recordPaths: ["main.md"], filePaths: [], notePaths: [] });
    changed({ paths: [], reset: true });
    await vi.waitFor(() => expect(workspace.getSnapshot().indexLoad.phase).toBe("ready"));
    expect(states.every(phases => !phases.includes("loading"))).toBe(true);
    const differentIdentity = (await fixture()).open();
    expect(differentIdentity.getSnapshot()).toMatchObject({ indexLoad: { phase: "loading" }, libraryLoad: { phase: "loading" }, annotationsLoad: { phase: "loading" } });
  });

  it("expands comment scope when a late nested chapter opens", async () => {
    const { backend, replica, client, open } = await fixture();
    const index = backend.index;
    backend.index = async () => { const result = await index(); return result.ok ? ok({ ...result.value, recordPaths: [...result.value.recordPaths, "chapters/late.md"] }) : result; };
    replica.seed({ path: "chapters/late.md", body: "New chapter" });
    const comments = vi.fn<WriterBackend["comments"]>(async () => ok([]));
    backend.comments = comments;
    const workspace = open(); await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().records.has("chapters/two.md")).toBe(true));
    await workspace.activateChapter("chapters/two.md");
    workspace.setBody("chapters/two.md", "![[late]]\n");
    await vi.waitFor(() => expect(comments.mock.calls.some(([scope]) => scope?.includes("chapters/late.md"))).toBe(true));
  });

  it("does not report missing collection data as definitive while discovery is pending or failed", () => {
    const base = { record: "main.md", from: 0, to: 1, origin: "writer" as const, severity: "error" as const };
    const diagnostics = [{ ...base, metadata: "index" as const, message: "Missing embed" }, { ...base, metadata: "library" as const, message: "Unknown citekey" }, { ...base, message: "Invalid Markdown" }];
    const pending = { indexLoad: { phase: "loading" as const }, libraryLoad: { phase: "failed" as const, problem: "Denied" }, annotationsLoad: { phase: "ready" as const } };
    expect(discoveredDiagnostics(diagnostics, pending)).toEqual([diagnostics[2]]);
    expect(discoveredDiagnostics(diagnostics, { indexLoad: { phase: "ready" }, libraryLoad: { phase: "ready" }, annotationsLoad: { phase: "ready" } })).toEqual(diagnostics);
  });
  it("reports library, annotation and comment failures without disabling writing", async () => {
    const { backend, open } = await fixture();
    backend.library = async () => fail("Sources denied");
    backend.annotationPaths = async () => fail("Annotation metadata unavailable");
    backend.comments = async () => fail("Comments unavailable");
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().commentsLoad.phase).toBe("failed"));
    expect(workspace.getSnapshot()).toMatchObject({ phase: "ready", libraryLoad: { phase: "failed", problem: "Sources denied" }, annotationsLoad: { phase: "failed", problem: "Annotation metadata unavailable" }, commentsLoad: { phase: "failed", problem: "Comments unavailable" } });
    workspace.setBody("main.md", "Writing still works");
    expect(workspace.getSnapshot().records.get("main.md")?.snapshot.body).toBe("Writing still works");
    await expect(workspace.exportBundle()).rejects.toThrow("Sources denied");
  });

  it("opens mapped text, its chapters and drafts before slow metadata", async () => {
    const { backend, open } = await fixture();
    const index = backend.index;
    let finishIndex!: () => void;
    backend.index = () => new Promise((resolve) => { finishIndex = () => { void index().then(resolve); }; });
    let finishLibrary!: () => void;
    backend.library = () => new Promise((resolve) => { finishLibrary = () => resolve(ok([])); });
    const workspace = open();
    await ready(workspace);
    expect(workspace.getSnapshot().records.get("main.md")?.snapshot.frontmatter["title"]).toBe("Mapped title");
    expect(workspace.getSnapshot().indexLoad.phase).toBe("loading");
    expect(workspace.getSnapshot().libraryLoad.phase).toBe("loading");
    // The collection answers where embeds lead without Writer's index.
    await vi.waitFor(() => expect(workspace.getSnapshot().records.has("chapters/two.md")).toBe(true));
    expect(workspace.dependencyDiagnostics()).toEqual([]);
    expect(workspace["compile"].send).toHaveBeenCalledWith({ type: "prepare", baseUrl: "/" });
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "prepare-citations" })));
    expect(workspace["compile"].send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "init" }));
    let exported = false;
    const exportJob = workspace.exportBundle().then(() => { exported = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(exported).toBe(false);
    finishIndex();
    await vi.waitFor(() => expect(workspace.getSnapshot().records.has("chapters/two.md")).toBe(true));
    expect(workspace.getSnapshot().libraryLoad.phase).toBe("loading");
    finishLibrary();
    await exportJob;
  });
  it("previews self-contained text before the collection index, but exports still wait", async () => {
    const { backend, replica, client, open } = await fixture();
    replica.editElsewhere("main.md", { body: "# Self-contained\n\nPlain text.\n" });
    const index = backend.index;
    let finishIndex!: () => void;
    backend.index = () => new Promise((resolve) => { finishIndex = () => { void index().then(resolve); }; });
    const workspace = open(); await ready(workspace);
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "init" })));
    expect(workspace.getSnapshot().indexLoad.phase).toBe("loading");
    expect(workspace["compile"].send).toHaveBeenCalledWith({ type: "collection", filePaths: [] });
    let exported = false;
    const job = workspace.exportBundle().then(() => { exported = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(exported).toBe(false);
    finishIndex(); await job;
    expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "collection-delta", fileUpsert: ["chapters/image.svg"] }));
  });

  it.each([
    { body: "![[same]]", patch: {} },
    { body: "![Figure](figure.svg)", patch: {} },
    { body: "Plain text", patch: { template: "custom.typ" } },
    { body: "Plain text", patch: { local_style: "custom.csl" } },
  ])("still waits for a complete index for dependencies: $body $patch", async ({ body, patch }) => {
    const { backend, replica, client, open } = await fixture();
    replica.editElsewhere("main.md", { body, frontmatter: patch });
    let finishIndex!: () => void;
    backend.index = () => new Promise((resolve) => { finishIndex = () => resolve(ok({ recordPaths: ["main.md", "one/same.md", "two/same.md"], notePaths: [], filePaths: [] })); });
    const workspace = open(); await ready(workspace);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(workspace["compile"].send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "init" }));
    finishIndex();
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "init" })));
    expect(workspace.getSnapshot().records.size).toBe(1); // ambiguous "same" opens neither candidate
  });

  it("rechecks dependencies added while waiting for library metadata", async () => {
    const { backend, replica, client, open } = await fixture();
    replica.editElsewhere("main.md", { body: "Plain text" });
    const index = backend.index;
    let finishIndex!: () => void, finishLibrary!: () => void;
    backend.index = () => new Promise((resolve) => { finishIndex = () => { void index().then(resolve); }; });
    backend.library = () => new Promise((resolve) => { finishLibrary = () => resolve(ok([])); });
    const workspace = open(); await ready(workspace);
    workspace.setBody("main.md", "![[chapters/one]]");
    finishLibrary(); await new Promise((resolve) => setTimeout(resolve, 30));
    expect(workspace["compile"].send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "init" }));
    finishIndex();
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "init" })));
  });

  it.each(["index", "library"] as const)("restarts preview after a reconnect restores %s discovery", async domain => {
    const { backend, open } = await fixture();
    let reconnected!: (delta: CollectionDelta) => void;
    backend.onCollectionChange = listener => { reconnected = listener; return () => {}; };
    vi.spyOn(backend, domain).mockImplementationOnce(async () => ({ ok: false as const, message: "Collection temporarily unreachable" }));
    const workspace = open();
    await ready(workspace);
    const first = workspace["compile"];
    await vi.waitFor(() => expect(workspace.getSnapshot()).toMatchObject({
      phase: "ready", previewProblem: "Collection temporarily unreachable", compiling: false,
    }));
    expect(first.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "init" }));

    // The native backend emits this reset once the replacement watch is active.
    reconnected({ paths: [], reset: true });
    reconnected({ paths: [], reset: true });
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "init" })));
    expect(workspace.getSnapshot()).toMatchObject({ previewProblem: undefined, indexLoad: { phase: "ready" }, libraryLoad: { phase: "ready" } });
    expect(vi.mocked(workspace["compile"].send).mock.calls.filter(([message]) => message.type === "init")).toHaveLength(1);
    expect(workspace.getSnapshot().records.get("chapters/one.md")?.snapshot.body).toContain("First chapter");
  });

  it("initializes preview before annotation discovery, then sends late quotation paths", async () => {
    const { backend, open } = await fixture();
    let finish!: () => void;
    backend.annotationPaths = () => new Promise((resolve) => { finish = () => resolve(ok(["annotations/later.md"])); });
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "init" })));
    expect(workspace.getSnapshot().annotationsLoad.phase).toBe("loading");
    expect(workspace.getSnapshot().previewProblem).toBeUndefined();
    let exported = false;
    const job = workspace.exportBundle().then(() => { exported = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(exported).toBe(false);
    finish();
    await job;
    expect(workspace["compile"].send).toHaveBeenCalledWith({ type: "quotations-delta", annotationUpsert: ["annotations/later.md"], annotationRemove: [], sourceUpsert: [], sourceRemove: [] });
  });

  it("exports a collection without annotations, and keeps transient discovery failures non-blocking", async () => {
    const { backend, open } = await fixture();
    const paths = vi.fn(async () => ok([] as string[]));
    backend.annotationPaths = paths;
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "init" })));
    expect(workspace.getSnapshot().annotationsLoad.phase).toBe("ready");
    expect(workspace.getSnapshot().records.get("main.md")?.snapshot.frontmatter["csl"]).toBe("ieee");
    expect((await workspace.exportBundle()).problems).toEqual([]);
    paths.mockImplementationOnce(async () => fail("Temporary annotation failure"));
    await workspace.retryMetadata();
    expect(workspace.getSnapshot().annotationsLoad).toEqual({ phase: "failed", problem: "Temporary annotation failure" });
    expect(workspace.getSnapshot().previewProblem).toBeUndefined();
    const incomplete = await workspace.exportBundle();
    expect(incomplete.problems.join("\n")).toContain("Temporary annotation failure");
    expect(incomplete.problems.join("\n")).toContain("could not verify the type of chapters/one.md");
    expect(workspace.chapterPaths()).toEqual(["chapters/one.md"]);
    expect(new TextDecoder().decode(incomplete.bytes)).not.toContain("Complete text.");
    await workspace.retryMetadata();
    expect(workspace.getSnapshot().annotationsLoad.phase).toBe("ready");
    const recovered = await workspace.exportBundle();
    expect(recovered.problems).toEqual([]);
    expect(new TextDecoder().decode(recovered.bytes)).toContain("Complete text.");
  });

  it("normalizes custom embedded annotations without loading unrelated bodies", async () => {
    const { backend, replica, client, open } = await fixture();
    replica.seed({ path: "quotes/custom.md", types: ["highlight"], frontmatter: { type: "highlight", reading: "[[sources/book]]", page: { label: "p. 12" } }, body: "> Quoted evidence.\n\nPrivate annotation note.\n" });
    replica.editElsewhere("main.md", { body: "# Main\n\n![[quotes/custom]]\n" });
    const index = backend.index;
    backend.index = async () => {
      const result = await index();
      return result.ok ? ok({ ...result.value, recordPaths: [...result.value.recordPaths, "quotes/custom.md"] }) : result;
    };
    backend.annotationPaths = async () => ok(["quotes/custom.md"]);
    backend.annotationFields = (path) => path === "quotes/custom.md" ? { source: "reading", locator: "page" } : {};
    backend.annotationsForSource = vi.fn(async () => ok([]));
    backend.library = async () => ok([{ key: "book", path: "sources/book.md", title: "Book", item: { id: "book", type: "book", title: "Book" } }]);
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().records.get("quotes/custom.md")?.snapshot.frontmatter["source"]).toBe("[[sources/book]]"));
    expect(workspace.readingOrder()).toEqual(["main.md"]);
    const bundle = new TextDecoder().decode((await workspace.exportBundle()).bytes);
    expect(bundle).toContain("Quoted evidence.");
    expect(bundle).not.toContain("Private annotation note");
    await vi.waitFor(() => expect(workspace["compile"].send).toHaveBeenCalledWith(expect.objectContaining({ type: "init" })));
    await workspace.activateChapter("quotes/custom.md");
    workspace.setBody("quotes/custom.md", "> Revised evidence.\nContinued line.\n\nCommentary.");
    await vi.waitFor(() => {
      const records = vi.mocked(workspace["compile"].send).mock.calls.flatMap(([message]) =>
        message.type === "records" ? message.upsert.filter(record => record.path === "quotes/custom.md") : []);
      expect(records.map(record => record.body)).toEqual(expect.arrayContaining(["> Quoted evidence.", "> Revised evidence.\nContinued line."]));
      expect(records.every(record => !record.body.includes("note") && !record.body.includes("Commentary"))).toBe(true);
    });
    expect(backend.annotationsForSource).not.toHaveBeenCalled();
  });

  it("does not export a deleted annotation session's retained backup body", async () => {
    const { backend, replica, client, open } = await fixture();
    replica.seed({ path: "quotes/deleted.md", types: ["reader-annotation"], frontmatter: { type: "reader-annotation", source: "[[sources/book]]" }, body: "> Old quotation.\n\nPrivate note.\n" });
    replica.editElsewhere("main.md", { body: "# Main\n\n![[quotes/deleted]]\n" });
    backend.index = async () => ok({ recordPaths: ["main.md", "quotes/deleted.md"], filePaths: [], notePaths: [] });
    backend.annotationPaths = async () => ok(["quotes/deleted.md"]);
    backend.library = async () => ok([{ key: "book", path: "sources/book.md", title: "Book", item: { id: "book", type: "book", title: "Book" } }]);
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().records.has("quotes/deleted.md")).toBe(true));
    await workspace.activateChapter("quotes/deleted.md");
    replica.deleteElsewhere("quotes/deleted.md");
    await vi.waitFor(() => expect(workspace.getSnapshot().records.get("quotes/deleted.md")?.snapshot.state).toBe("deleted"));
    const result = await workspace.exportBundle();
    expect(new TextDecoder().decode(result.bytes)).not.toContain("Old quotation");
    expect(result.problems.join("\n")).toContain("Not loaded");
  });

  it("keeps mapped embedded quotations private when annotation discovery fails", async () => {
    const { backend, replica, client, open } = await fixture();
    replica.seed({ path: "quotes/custom.md", types: ["highlight"], frontmatter: { type: "highlight", reading: "[[sources/book]]" }, body: "> Public quotation.\n\nPrivate reading note.\n" });
    replica.editElsewhere("main.md", { body: "# Main\n\n![[quotes/custom]]\n" });
    backend.index = async () => ok({ recordPaths: ["main.md", "quotes/custom.md"], filePaths: [], notePaths: [] });
    backend.annotationPaths = async () => fail("Discovery temporarily unavailable");
    backend.annotationFields = (_path, types) => types?.includes("highlight") ? { source: "reading" } : {};
    backend.library = async () => ok([{ key: "book", path: "sources/book.md", title: "Book", item: { id: "book", type: "book", title: "Book" } }]);
    const workspace = open();
    await ready(workspace);
    const result = await workspace.exportBundle();
    const text = new TextDecoder().decode(result.bytes);
    expect(text).toContain("Public quotation");
    expect(text).not.toContain("Private reading note");
    expect(result.problems.join("\n")).toContain("Discovery temporarily unavailable");
  });

  it("applies the quotation rule across manuscript outputs for an unread Reader format", async () => {
    const path = "extracts/one.md";
    const app = await createDemoApp({ name: "Manuscript", contracts: demoContracts.map(contract =>
      contract.type === "reader-annotation" ? { ...contract, type: "extract", version: "9.0.0" } : contract),
      records: [
        demoRecord("main.md", { type: "writer-manuscript", csl: "ieee" }, "# Opening\n\n![[extracts/one]]\n\n![[chapter]]"),
        demoRecord("chapter.md", {}, "# Chapter\n\nOrdinary passage."),
        { path, types: ["extract"], frontmatter: { kind: "extract" }, body: "> Sample quotation.\n\nSample commentary." },
      ] });
    const connection = app.mdbase.connection(app.client().collection)!;
    const backend = new NativeWriterBackend(connection, { collectionName: "Manuscript", signal: new AbortController().signal });
    const workspace = new ManuscriptWorkspace(backend, "main.md");
    try {
      await ready(workspace);
      const check = (text: string, problems: readonly string[]) => {
        expect(text).toContain("Ordinary passage");
        expect(text).not.toContain("Sample quotation");
        expect(text).not.toContain("Sample commentary");
        expect(problems.join("\n")).toContain(`could not verify the type of ${path}`);
      };
      const pdf = await workspace.exportPdf();
      const [sources] = vi.mocked(workspace["compile"].exportPdf).mock.calls.at(-1)!;
      check(JSON.stringify(sources), pdf.problems);
      const word = await workspace.exportDocx();
      check(vi.mocked(toDocx).mock.calls.at(-1)![0], word.problems);
      for (const includes of [false, true]) {
        const article = await workspace.exportBundle(undefined, { includes });
        check(new TextDecoder().decode(article.bytes), article.problems);
      }
      workspace.patchFrontmatter("main.md", { template: "thesis" });
      const book = await workspace.exportBundle();
      const text = new TextDecoder().decode(book.bytes);
      expect(text).toContain("type: book");
      check(text, book.problems);
      const sent = vi.mocked(workspace["compile"].send).mock.calls.flatMap(([message]) =>
        message.type === "records" ? message.upsert.filter(record => record.path === path) : []);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.every(record => record.body === "")).toBe(true);
    } finally {
      await workspace.dispose();
      backend.dispose();
      await app.close();
    }
  });

  it("normalizes custom fields for the editor and compiler and maps settings back", async () => {
    const { replica, client, open } = await fixture();
    const workspace = open();
    await ready(workspace);
    expect(workspace.getSnapshot().records.get("main.md")?.snapshot.frontmatter["title"]).toBe("Mapped title");
    workspace.patchFrontmatter("main.md", { title: "New title", authors: [{ name: "Writer" }] });
    expect((await workspace.retrySave()).ok).toBe(true);
    expect((await client.get({path: "main.md"}, {include: {body: true}}))?.frontmatter).toMatchObject({ local_title: "New title", local_authors: [{ name: "Writer" }] });
    expect((await client.get({path: "main.md"}, {include: {body: true}}))?.frontmatter).not.toHaveProperty("title");
  });
  it("exports both cited bibliographies when their filenames match", async () => {
    const { backend, replica, open } = await fixture();
    const sources = new Map([
      ["history/refs.bib", "@book{past, title={History}}"],
      ["methods/refs.bib", "@book{method, title={Methods}}"],
    ]);
    const paths = [...sources.keys()];
    replica.editElsewhere("main.md", { frontmatter: { bibliography: paths }, body: "See [@past; @method]." });
    backend.index = async () => ok({ recordPaths: ["main.md"], filePaths: paths, notePaths: [] });
    backend.readFile = async (path) => ok(new TextEncoder().encode(sources.get(path)));
    const workspace = open();
    await ready(workspace);

    const archive = await unzip((await workspace.exportBundle()).bytes);
    const read = (path: string) => new TextDecoder().decode(archive.get(path));
    const { frontmatter } = splitFrontmatter(read("manuscript.qmd"));
    const bibliography = frontmatter["bibliography"] as string[];
    expect(bibliography.flatMap((path) => parseBibliography(path, read(path)).items.map((item) => item.id))).toEqual(["past", "method"]);
  });

  it("loads all nested chapters and images for an early export without a preview result", async () => {
    const { backend, open } = await fixture();
    const read = backend.records.read.bind(backend.records);
    vi.spyOn(backend.records, "read").mockImplementation(async path => { await new Promise(resolve => setTimeout(resolve, 15)); return read(path); });
    const workspace = open();
    await ready(workspace);
    expect(workspace.getSnapshot().result).toBeUndefined();
    const bundle = await workspace.exportBundle();
    expect(bundle.problems).toEqual([]);
    // ZIP entries are stored without compression, so their text remains inspectable.
    const text = new TextDecoder().decode(bundle.bytes);
    expect(text).toContain("Complete text.");
    expect(text).toContain("Mapped title");
    expect(text).toContain("media/chapters/image.svg");
    expect(backend.readFile).toHaveBeenCalledWith("chapters/image.svg");
  });
  it("opens chapter 110 and exports all 120 chapters within the SDK session budget", async () => {
    const { backend, replica, open } = await fixture();
    const paths = Array.from({ length: 120 }, (_, i) => `chapters/ch${i + 1}.md`);
    const body = (path: string) => `Passage from ${path}.`;
    for (const path of paths) replica.seed({ path, body: body(path) });
    replica.editElsewhere("main.md", { body: paths.map(path => `![[${path}]]`).join("\n\n") });
    backend.index = async () => ok({ recordPaths: ["main.md", ...paths], filePaths: [], notePaths: [] });
    const opened = vi.spyOn(backend.records, "open");
    const workspace = open();
    await ready(workspace);
    const bundle = await workspace.exportBundle();
    expect(bundle.problems).toEqual([]);
    expect(workspace.readingOrder()).toEqual(["main.md", ...paths]);
    const { records, library } = workspace.getSnapshot();
    expect(new ManuscriptStats().derive(workspace.readingOrder(), records, library).words)
      .toBe(paths.reduce((total, path) => total + wordCount(body(path)), 0));
    const result = searchManuscript(body(paths[109]!), workspace.readingOrder(), path => records.get(path)?.snapshot.body);
    expect(result.groups.map(group => group.record)).toEqual([paths[109]]);
    expect(opened.mock.calls.map(([path]) => path)).toEqual(["main.md"]);
    const markdown = new TextDecoder().decode((await unzip(bundle.bytes)).get("manuscript.qmd"));
    expect(markdown.match(/Passage from chapters\/ch\d+\.md\./g)).toEqual(paths.map(body));
    for (const path of paths.slice(0, 110)) {
      expect(await workspace.activateChapter(path)).toBe(true);
    }
    expect(paths.filter(path => workspace.isEditing(path))).toEqual(["chapters/ch110.md"]);
    workspace.setBody("chapters/ch110.md", "Revised chapter 110.");
    await workspace.activateChapter(paths[0]!);
    expect((await workspace.retrySave()).ok).toBe(true);
    await vi.waitFor(() => expect(workspace.isEditing("chapters/ch110.md")).toBe(false));
    const revised = new TextDecoder().decode((await unzip((await workspace.exportBundle()).bytes)).get("manuscript.qmd"));
    expect(revised).toContain("Revised chapter 110.");
    expect(revised.match(/Passage from chapters\/ch\d+\.md\./g)).toHaveLength(119);
  });

  it("refreshes a closed chapter before export and ignores a superseded read", async () => {
    const { backend, replica, open } = await fixture();
    let change!: (delta: CollectionDelta) => void;
    backend.onCollectionChange = listener => { change = listener; return () => {}; };
    const workspace = open();
    await ready(workspace);
    const path = "chapters/two.md";
    await vi.waitFor(() => expect(workspace.getSnapshot().records.has(path)).toBe(true));
    const read = backend.records.read.bind(backend.records);
    const stale = await read(path);
    let finish!: () => void;
    vi.spyOn(backend.records, "read").mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(stale);
    }));
    change({ paths: [path] });
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(workspace.firstUnavailableChapter()).toBe(path);
    replica.editElsewhere(path, { body: "Replacement text in a closed chapter." });
    change({ paths: [path] });
    const out = await workspace.exportBundle();
    finish();
    await Promise.resolve();
    expect(new TextDecoder().decode(out.bytes)).toContain("Replacement text in a closed chapter.");
    expect(workspace.getSnapshot().records.get(path)?.snapshot.body).toBe("Replacement text in a closed chapter.");
    expect(workspace.isEditing(path)).toBe(false);
  });

  it("blocks every export if an indexed nested chapter cannot open", async () => {
    const { backend, open } = await fixture();
    const read = backend.records.read.bind(backend.records);
    const path = "chapters/two.md";
    const refused = vi.spyOn(backend.records, "read").mockImplementation(async target => {
      if (target === path) throw new Error("Unavailable");
      return read(target);
    });
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().recordProblems.has(path)).toBe(true));
    expect(workspace.firstUnavailableChapter()).toBe(path);
    for (const run of [() => workspace.exportPdf(), () => workspace.exportDocx(), () => workspace.exportBundle()]) {
      await expect(run()).rejects.toThrow(path);
    }
    expect(workspace["compile"].exportPdf).not.toHaveBeenCalled();
    refused.mockRestore();
    await workspace.retryRecords();
    expect(workspace.firstUnavailableChapter()).toBeUndefined();
    expect(new TextDecoder().decode((await workspace.exportBundle()).bytes)).toContain("Complete text.");
  });

  it.each([false, true])("stops Quarto export when an embedded chapter contains a split figure (includes=%s)", async includes => {
    const { replica, open } = await fixture();
    replica.editElsewhere("chapters/two.md", {
      body: "![Caption\n\n![Second](image.svg){#fig-second}\n\n](image.svg){#fig-first}\n",
    });
    const workspace = open();
    await ready(workspace);
    await expect(workspace.exportBundle(undefined, { includes })).rejects.toThrow(/chapters\/two\.md.*figure/i);
  });

  it("reports failed images on the Markdown range and lets a retry repair the export", async () => {
    const { backend, open } = await fixture();
    let failing = true;
    backend.readFile = async () => failing ? fail("Temporary download failure") : ok(new Uint8Array([1]));
    const workspace = open();
    await ready(workspace);
    const first = await workspace.exportBundle();
    expect(first.problems.join("\n")).toContain("Temporary download failure");
    expect(workspace.dependencyDiagnostics()).toEqual([expect.objectContaining({ record: "chapters/two.md", from: expect.any(Number), message: expect.stringContaining("Temporary download failure") })]);
    failing = false;
    await workspace.retryAssets();
    expect(workspace.dependencyDiagnostics()).toEqual([]);
    expect((await workspace.exportBundle()).problems).toEqual([]);
  });
  it("exports the original image to Word while another figure finishes storing", async () => {
    const app = await createDemoApp({ name: "Manuscript", records: [
      demoRecord("main.md", { type: "writer-manuscript", csl: "ieee" }, "![Original](figures/original.png){#fig-original}"),
    ] });
    const connection = app.mdbase.connection(app.client().collection)!;
    const backend = new NativeWriterBackend(connection, { collectionName: "Manuscript", signal: new AbortController().signal });
    const original = new Uint8Array([1, 2, 3]);
    const uploaded = await connection.files.upload("figures/original.png", original);
    await uploaded.confirmed;
    const workspace = new ManuscriptWorkspace(backend, "main.md");
    const download = connection.files.download.bind(connection.files);
    let resume!: () => void;
    const stored = new Promise<void>(resolve => { resume = resolve; });
    const held = vi.spyOn(connection.files, "download").mockImplementationOnce(async (...args) => {
      const bytes = await download(...args);
      await stored;
      return bytes;
    });
    try {
      await ready(workspace);
      const word = workspace.exportDocx();
      await vi.waitFor(() => expect(held).toHaveBeenCalledOnce());
      const changed = vi.fn();
      const unsubscribe = backend.onExternalChange(changed);
      try {
        expect(await workspace.addFigure({ name: "new.png", bytes: new Uint8Array([4, 5, 6]) }, "main.md")).toEqual(ok({ path: "figures/new.png", link: "figures/new.png" }));
        await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(["figures/new.png"]));
        // A figure for a record in a folder is stored beside it and linked from that folder.
        expect(await workspace.addFigure({ name: "Deep Sea.png", bytes: new Uint8Array([7]) }, "chapters/one.md")).toEqual(ok({ path: "chapters/figures/deep-sea.png", link: "figures/deep-sea.png" }));
      } finally {
        unsubscribe();
        resume();
      }
      const result = await word;
      expect(result.problems).toEqual([]);
      expect(result.bytes).toBeDefined();
      expect(vi.mocked(toDocx).mock.calls.at(-1)![1]).toContainEqual(["media/figures/original.png", original]);
      expect(held).toHaveBeenCalledTimes(1);
    } finally {
      resume();
      held.mockRestore();
      await workspace.dispose();
      backend.dispose();
      await app.close();
    }
  });

  it("reports the same actionable missing-image problem once in PDF, Word and bundles", async () => {
    const { replica, client, open } = await fixture();
    replica.editElsewhere("main.md", { body: "# Introduction\n\n![Figure](gone.png){#fig-gone}\n\nRefer to @fig-gone.\n" });
    const workspace = open();
    await ready(workspace);
    const problem = "main.md: Image “gone.png” is missing. Add it to the collection or correct its path.";
    expect((await workspace.exportPdf()).problems).toEqual([problem]);
    expect((await workspace.exportDocx()).problems).toEqual([problem]);
    expect((await workspace.exportBundle()).problems).toEqual([problem]);
  });
  it("warns that a custom PDF template does not carry over to Word", async () => {
    const { backend, open } = await fixture();
    const index = backend.index;
    backend.index = async () => { const result = await index(); return result.ok ? ok({ ...result.value, filePaths: [...result.value.filePaths, "custom.typ"] }) : result; };
    const read = backend.readFile;
    backend.readFile = async (path) => path === "custom.typ" ? ok(new TextEncoder().encode("#let template(title: none, subtitle: none, authors: (), abstract: none, date: none, body) = body")) : read(path);
    const workspace = open();
    await ready(workspace);
    workspace.patchFrontmatter("main.md", { template: "custom.typ" });
    const out = await workspace.exportDocx();
    expect(out.bytes).toBeDefined();
    expect(out.problems.join("\n")).toContain("Word uses the article styles");
  });
  it("requires explicit review of persisted drafts and preserves unrelated remote metadata", async () => {
    const { backend, replica, client, open } = await fixture();
    const saved = (await client.get({path: "main.md"}, {include: {body: true}}))!;
    replica.editElsewhere("main.md", { frontmatter: { unrelated: "new remote value" } });
    const draft: LocalDraft = { version: 1, body: "Recovered text", frontmatter: { ...saved.frontmatter, local_title: "Recovered title" }, baseFrontmatter: saved.frontmatter, baseBody: saved.body ?? "", revision: saved.revision, updated: "2026-01-01" };
    new DraftStore(backend.draftNamespace!).write("main.md", draft);
    const workspace = open();
    await ready(workspace);
    expect(workspace.getSnapshot().recoveredDrafts.has("main.md")).toBe(true);
    workspace.setBody("main.md", "Must not overwrite recovery");
    expect(workspace.getSnapshot().records.get("main.md")?.snapshot.body).toBe(saved.body);
    expect((await workspace.retrySave()).ok).toBe(false);
    workspace.restoreDraft("main.md");
    expect((await workspace.retrySave()).ok).toBe(true);
    expect((await client.get({path: "main.md"}, {include: {body: true}}))?.body).toBe("Recovered text");
    expect((await client.get({path: "main.md"}, {include: {body: true}}))?.frontmatter).toMatchObject({ local_title: "Recovered title", unrelated: "new remote value" });
    expect(new DraftStore(backend.draftNamespace!).read("main.md")).toBeNull();
  });
  it("surfaces failed flushes and retains the unsent draft until retry succeeds", async () => {
    const { backend, replica, client, open } = await fixture();
    const workspace = open();
    await ready(workspace);
    workspace.setBody("main.md", "Unsent draft");
    replica.failNextRead("get", { code: "unavailable", recovery: "retry", message: "Offline for this test" });
    expect((await workspace.retrySave()).ok).toBe(false);
    expect(new DraftStore(backend.draftNamespace!).read("main.md")?.body).toBe("Unsent draft");
    expect((await workspace.retrySave()).ok).toBe(true);
    expect(new DraftStore(backend.draftNamespace!).read("main.md")).toBeNull();
  });
  it("backs up a setting mid-pause and flushes it before navigation or export", async () => {
    const { backend, replica, client, open } = await fixture();
    const workspace = open();
    await ready(workspace);
    workspace.stageFrontmatter("main.md", { title: "Uncommitted title" });
    expect(workspace.getSnapshot().pendingSettings).toBe(true);
    expect(new DraftStore(backend.draftNamespace!).read("main.md")?.frontmatter["local_title"]).toBe("Uncommitted title");
    expect((await client.get({path: "main.md"}, {include: {body: true}}))?.frontmatter["local_title"]).toBe("Mapped title");
    expect((await workspace.retrySave()).ok).toBe(true);
    expect((await client.get({path: "main.md"}, {include: {body: true}}))?.frontmatter["local_title"]).toBe("Uncommitted title");
    expect(workspace.getSnapshot().pendingSettings).toBe(false);
  });
  it("keeps a focused setting downloadable when the record is deleted elsewhere", async () => {
    const { backend, replica, client, open } = await fixture();
    const workspace = open();
    await ready(workspace);
    workspace.stageFrontmatter("main.md", { title: "Unsent title before deletion" });
    replica.deleteElsewhere("main.md");
    await vi.waitFor(() => expect(workspace.getSnapshot().records.get("main.md")?.snapshot.state).toBe("deleted"));
    expect((await workspace.retrySave()).ok).toBe(false);
    expect(workspace.localDrafts().find(([path]) => path === "main.md")?.[1]).toContain("Unsent title before deletion");
    expect(new DraftStore(backend.draftNamespace!).read("main.md")?.frontmatter["local_title"]).toBe("Unsent title before deletion");
  });
  it("offers saved local drafts even if opening the collection fails", async () => {
    const { backend, open } = await fixture();
    new DraftStore(backend.draftNamespace!).write("main.md", { version: 1, body: "Missing collection draft", frontmatter: {}, baseBody: "", baseFrontmatter: {}, revision: "old", updated: new Date().toISOString() });
    backend.index = async () => { throw new Error("Collection temporarily unavailable"); };
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().indexLoad.phase).toBe("failed"));
    expect(workspace.getSnapshot().recoveredDrafts.has("main.md")).toBe(true);
    expect(workspace.localDrafts()[0]).toEqual(["main.md", "---\n{}\n---\n\nMissing collection draft"]);
  });
  it("keeps writing after a metadata failure and retries discovery", async () => {
    const { backend, open } = await fixture();
    const index = backend.index;
    backend.index = async () => { throw new Error("Index temporarily unavailable"); };
    const workspace = open();
    await ready(workspace);
    await vi.waitFor(() => expect(workspace.getSnapshot().indexLoad.phase).toBe("failed"));
    expect(workspace.getSnapshot().indexLoad.problem).toBe("Writer could not load the library. Try again.");
    expect(workspace.getSnapshot().problem).toBeUndefined();
    workspace.setBody("main.md", "Still editable");
    expect(workspace.getSnapshot().records.get("main.md")?.snapshot.body).toBe("Still editable");
    await expect(workspace.exportBundle()).rejects.toThrow("Writer could not load the library. Try again.");
    backend.index = index;
    await workspace.retryMetadata();
    expect(workspace.getSnapshot().indexLoad.phase).toBe("ready");
  });
});
