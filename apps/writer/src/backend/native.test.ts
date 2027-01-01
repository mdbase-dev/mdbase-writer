import { afterEach, describe, expect, it, vi } from "vitest";
import { MdbaseError, MdbasePeopleClient, type Change, type ChangesWatch, type DescribeResult, type MdbaseAccessResult, type MdbaseApplicationConnection, type MdbaseClient } from "@mdbase-dev/sdk";
import { MemoryReplica, type MemoryContract } from "@mdbase-dev/sdk/testing";
import manifest from "../generated/mdbase-app.json";
import { annotationContracts } from "./collection.js";
import { createDemoApp, demoContracts, demoRecord } from "./demo-fixture.js";
import { NativeWriterBackend } from "./native.js";
import { nativeObject, nativeWriterSchema } from "./native-schema.js";
import { byRecentlyEdited } from "../ui/names.js";

// Native catalog/type metadata are explicit stand-ins. All record/file/session
// operations use actual public SDK over MemoryReplica, not native acceptance.
const clients: MdbaseClient[] = [];
const backends: NativeWriterBackend[] = [];
afterEach(() => {for (const backend of backends.splice(0)) backend.dispose(); for (const client of clients.splice(0)) client.close(); vi.restoreAllMocks();});
/** The collection's manuscript type: the contract version it implements and the fields it maps. */
interface ManuscriptTypeOptions {readonly version?: string; readonly fields?: Readonly<Record<string, string>>}
// Manuscript contract 1.0.0-beta.2 is not in the manifest (Writer requires beta.3); any digest stands in for it.
const MANUSCRIPT_BETA_2 = {id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.2", digest: `sha256:${"2".repeat(64)}`};
function catalog(manuscriptType: ManuscriptTypeOptions = {}): DescribeResult {
  const required = manifest.requirements.contracts.map((contract, index) => ({contract, type: ["native-manuscript", "native-source", "native-comment"][index] ?? "unknown"}));
  // A collection that kept its manuscript type from before beta.3 declares both versions, and its type implements beta.2.
  const definitions = manuscriptType.version === MANUSCRIPT_BETA_2.version
    ? [{contract: MANUSCRIPT_BETA_2, type: "native-manuscript"}, ...required.map(entry => entry.type === "native-manuscript" ? {...entry, type: ""} : entry)]
    : required;
  const mappings: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    "native-manuscript": manuscriptType.fields ?? {title: "/meta/heading", template: "layout", csl: "style"},
    "native-source": {title: "heading", csl: "citation"},
    "native-comment": {document: "document", motivation: "motivation", status: "/review/state", created_at: "created_at", created_by: "created_by", in_reply_to: "in_reply_to", target: "target", suggestion: "suggestion", resolved_at: "resolved_at", resolved_by: "resolved_by", modified_at: "/review/modified", deleted_at: "/review/deleted"},
  };
  return {specVersion: "0.3.0", settings: {explicit_type_keys: ["type"]}, inclusion: {include: ["image"]}, issues: [],
    contracts: definitions.map(({contract, type}) => ({...contract, path: `_contracts/${contract.id}/${contract.version}.md`, contractType: "record", implementedBy: type ? [type] : []})),
    types: definitions.filter(({type}) => type).map(({contract, type}) => ({name: type, path: `_types/${type}.md`, implements: [{contract: contract.id, version: contract.version, fields: {...mappings[type]}}]}))};
}
async function fixture(beforeBackend?: (client: MdbaseClient) => void, manuscriptType?: ManuscriptTypeOptions) {
  const description = catalog(manuscriptType);
  const contracts: MemoryContract[] = description.types.flatMap(type => (type.implements ?? []).map(implementation => {
    const contract = description.contracts.find(candidate => candidate.id === implementation.contract && candidate.version === implementation.version);
    if (!contract || !implementation.version) throw new Error("Missing exact fixture contract");
    return {id: contract.id, version: implementation.version, type: type.name, contractDigest: contract.digest, fields: implementation.fields ?? {}};
  }));
  const replica = new MemoryReplica({confirmDelayMs: 0, contracts});
  const manuscript = replica.seed({path: "manuscripts/original.md", types: ["native-manuscript"], frontmatter: {type: "native-manuscript", meta: new Map([["heading", "Original"]]), layout: "article", style: "apa"}, body: "Original manuscript\n"});
  replica.seed({path: "sources/paper.md", types: ["native-source"], frontmatter: {type: "native-source", heading: "Citation source", citation: new Map([["id", "paper"], ["type", "article-journal"], ["title", "Citation source"]])}, body: "Lazy source body\n"});
  replica.seed({path: "notes/chapter.md", frontmatter: {custom: "keep"}, body: "# A chapter\n"});
  const client = await replica.client({app: {name: "writer-native-test", version: "test"}}); clients.push(client);
  vi.spyOn(client, "describe").mockResolvedValue(description);
  const metadata = vi.fn(async () => {throw new Error("Identity was not approved");});
  const current = vi.fn(() => true);
  const connection: MdbaseApplicationConnection = {id: client.collection, displayName: "Writing", scope: {account: "fixture-account", installation: "fixture-installation", collection: client.collection}, generation: "fixture-generation", records: client, files: client.files,
    people: new MdbasePeopleClient(client, {collection: client.collection, request: metadata, isCurrent: current}), isCurrent: current};
  const caller = new AbortController();
  beforeBackend?.(client);
  const backend = new NativeWriterBackend(connection, {collectionName: "Writing", signal: caller.signal}); backends.push(backend);
  return {replica, client, description, metadata, current, caller, backend, manuscript, connection};
}

const linked = {account: {id: "fixture-account", displayName: "Fixture", identities: []}, me: {status: "linked", person: {id: "p", path: "people/me.md", name: "Me", identities: [], typeNames: ["person"]}}, people: [], invalid: []} as never;

// Public watch lifecycle stand-ins only; no private SDK fault hooks.
function controlledWatch(initialState: ChangesWatch["state"] = "active", ready: Promise<void> = Promise.resolve()) {
  let state = initialState;
  const listeners = new Set<Parameters<ChangesWatch["subscribe"]>[0]>();
  const stop = vi.fn(() => {state = "closed";});
  const watch: ChangesWatch = Object.assign(stop, {ready, state, error: null, cursor: undefined,
    subscribe: (listener: Parameters<ChangesWatch["subscribe"]>[0]) => {listeners.add(listener); return () => {listeners.delete(listener);};}});
  Object.defineProperty(watch, "state", {get: () => state});
  return {watch, stop, listeners, publish(next: ChangesWatch["state"]) {state = next; for (const listener of listeners) listener(next, null);}};
}

describe("native Writer domain backend", () => {
  it.each([false, true])("lists attachment pages and flags a full legacy terminal page (legacy=%s)", async legacy => {
    const f = await fixture();
    const receipt = await f.client.files.upload("sample.bin", new Uint8Array([0]));
    await receipt.confirmed;
    const sample = await f.client.files.get({path: "sample.bin"});
    const list = vi.spyOn(f.connection.files, "listPage");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const files = Array.from({ length: 1200 }, (_, n) => ({
      ...sample, id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      path: `attachments/t8-attachment-${String(n).padStart(4, "0")}.bin`
    }));
    list.mockImplementation(async options => {
      const start = options?.cursor ? Number(options.cursor) : 0;
      expect(options?.limit).toBe(500);
      const end = start + 500;
      return { files: files.slice(start, end), ...(legacy || end >= files.length
        ? { complete: true } : { complete: false, cursor: String(end) }) };
    });
    const expected = files.slice(0, legacy ? 500 : 1200).map(file => file.path);
    const index = await f.backend.index();
    expect(index.ok && index.value.filePaths).toEqual(expected);
    expect(list.mock.calls.map(([options]) => options?.cursor)).toEqual(legacy ? [undefined] : [undefined, "500", "1000"]);
    expect(warn.mock.calls.filter(([message]) => String(message).includes("file inventory may be incomplete"))).toHaveLength(legacy ? 1 : 0);
  });

  it("asks the collection where links lead, as spec 08 reads them", async () => {
    const paths = ["book/main.md", "book/a.md", "a.md", "book/sub/b.md", "sub/b.md", "c.md"];
    const app = await createDemoApp({name: "Links", records: paths.map(path => demoRecord(path, {}, ""))});
    const client = app.client();
    const connection = app.mdbase.connection(client.collection)!;
    const backend = new NativeWriterBackend(connection, {collectionName: "Links", signal: new AbortController().signal});
    backends.push(backend);
    const record = (path: string) => ({kind: "record", path});
    try {
      expect(await backend.resolveLinks("book/main.md", ["[[a]]", "[[sub/b]]", "[[./sub/b]]", "[[../c]]", "[[../../d]]", "[[missing]]", "[](a.md)", "[](/a.md)", `[[${"x".repeat(5000)}]]`])).toEqual({ok: true, value: [
        record("book/a.md"), record("sub/b.md"), record("book/sub/b.md"), record("c.md"), null, null, record("book/a.md"), record("a.md"), null,
      ]});
      // Where a link leads depends only on the folder it is written in, even for a record that does not exist yet.
      expect(await backend.resolveLinks("book/new.md", ["[[a]]"])).toEqual({ok: true, value: [record("book/a.md")]});
    } finally {
      await app.close();
    }
  });

  it("lists annotation identities immediately and shares a retryable source-link projection", async () => {
    const source = "sources/paper.md";
    const highlight = "annotations/one.md";
    const app = await createDemoApp({name: "Highlights", records: [
      demoRecord(source, {type: "reader-source", title: "Paper", csl: {id: "paper", type: "book"}}, ""),
      demoRecord(highlight, {type: "reader-annotation", source: "[[sources/paper]]"}, "> A passage"),
    ]});
    const client = app.client();
    const connection = app.mdbase.connection(client.collection)!;
    const backend = new NativeWriterBackend(connection, {collectionName: "Highlights", signal: new AbortController().signal});
    const original = connection.records.queryContract.bind(connection.records);
    let attempts = 0;
    vi.spyOn(connection.records, "queryContract").mockImplementation(async (contract, options) => {
      const result = await original(contract, options);
      if (contract.id.endsWith(".annotation") && ++attempts === 1) return {...result, records: []};
      return result;
    });
    try {
      expect(await backend.annotationPaths()).toEqual({ok: true, value: [highlight]});
      expect(attempts).toBe(0);
      expect((await backend.annotationsForSource(source)).ok).toBe(false);
      const results = await Promise.all([backend.annotationsForSource(source), backend.annotationsForSource(source)]);
      for (const result of results) expect(result).toMatchObject({ok: true, value: [{path: highlight, quote: "A passage"}]});
      expect(attempts).toBe(2);
    } finally {
      backend.dispose();
      await app.close();
    }
  });

  // Reader moves its annotation type to the newest contract version and leaves
  // the older contract file declared; a collection Reader has not opened since
  // still implements the older one. Highlights load in both.
  it.each([
    {name: "the newest annotation contract beside an older one no type implements", implemented: annotationContracts[0].version, declaredOnly: annotationContracts[1].version},
    {name: "only an older annotation contract", implemented: annotationContracts[1].version, declaredOnly: undefined},
  ])("reads highlights from a collection with $name", async ({implemented, declaredOnly}) => {
    const source = "sources/paper.md";
    const highlight = "annotations/one.md";
    const app = await createDemoApp({name: "Highlights", contracts: demoContracts.map(contract => contract.id === annotationContracts[0].id ? {...contract, version: implemented} : contract), records: [
      demoRecord(source, {type: "reader-source", title: "Paper", csl: {id: "paper", type: "book"}}, ""),
      demoRecord(highlight, {type: "reader-annotation", source: "[[sources/paper|Paper]]", locator: {label: "p. 6"}}, "> A passage"),
    ]});
    const connection = app.mdbase.connection(app.client().collection)!;
    const describe = connection.records.describe.bind(connection.records);
    vi.spyOn(connection.records, "describe").mockImplementation(async (...args) => {
      const catalog = await describe(...args);
      const annotation = catalog.contracts.find(contract => contract.id === annotationContracts[0].id)!;
      expect(annotation.version).toBe(implemented);
      return declaredOnly ? {...catalog, contracts: [{...annotation, version: declaredOnly, implementedBy: []}, ...catalog.contracts]} : catalog;
    });
    const queried = vi.spyOn(connection.records, "queryContract");
    const backend = new NativeWriterBackend(connection, {collectionName: "Highlights", signal: new AbortController().signal});
    try {
      expect(await backend.annotationPaths()).toEqual({ok: true, value: [highlight]});
      const counts = await backend.annotationCounts();
      expect(counts.ok && [...counts.value]).toEqual([[source, 1]]);
      expect(backend.setupStatus).toMatchObject({annotations: true, annotationsUnread: false});
      expect(await backend.annotationsForSource(source)).toMatchObject({ok: true, value: [{path: highlight, quote: "A passage", locator: "p. 6"}]});
      expect(queried.mock.calls.filter(([contract]) => contract.id === annotationContracts[0].id).map(([contract]) => contract.version)).toEqual([implemented]);
    } finally {
      backend.dispose();
      await app.close();
    }
  });

  it("reads each highlight of a source once, and again only after that highlight changes", async () => {
    const paper = "sources/paper.md", other = "sources/other.md";
    const app = await createDemoApp({name: "Highlights", records: [
      demoRecord(paper, {type: "reader-source", title: "Paper", csl: {id: "paper", type: "book"}}, ""),
      demoRecord(other, {type: "reader-source", title: "Other", csl: {id: "other", type: "book"}}, ""),
      demoRecord("annotations/h1.md", {type: "reader-annotation", source: "[[sources/paper|Paper]]", locator: {label: "p. 6"}}, "> First passage\n\nA note"),
      demoRecord("annotations/h2.md", {type: "reader-annotation", source: "[[sources/paper]]"}, "> Second passage"),
      demoRecord("annotations/h3.md", {type: "reader-annotation", source: "[[sources/paper]]"}, "> Third passage"),
      demoRecord("annotations/h4.md", {type: "reader-annotation", source: "[[sources/other]]"}, "> Elsewhere"),
    ]});
    const connection = app.mdbase.connection(app.client().collection)!;
    const backend = new NativeWriterBackend(connection, {collectionName: "Highlights", signal: new AbortController().signal});
    const get = vi.spyOn(connection.records, "get"), getContract = vi.spyOn(connection.records, "getContract");
    const quotes = async (source: string) => {
      const result = await backend.annotationsForSource(source);
      if (!result.ok) throw new Error(result.message);
      return result.value.map(annotation => annotation.quote);
    };
    try {
      expect(await backend.annotationsForSource(paper)).toEqual({ok: true, value: [
        {path: "annotations/h1.md", source: "[[sources/paper]]", quote: "First passage", note: "A note", locator: "p. 6"},
        {path: "annotations/h2.md", source: "[[sources/paper]]", quote: "Second passage", note: ""},
        {path: "annotations/h3.md", source: "[[sources/paper]]", quote: "Third passage", note: ""},
      ]});
      // One read per highlight; its fields came with the query that grouped them.
      expect(get).toHaveBeenCalledTimes(3);
      expect(getContract).not.toHaveBeenCalled();
      expect(await quotes(paper)).toHaveLength(3);
      expect(get).toHaveBeenCalledTimes(3);

      // Another record changing reloads the collection, and no highlight is read again.
      const changed = vi.fn(); backend.onCollectionChange(changed);
      app.replica().editElsewhere(other, {body: "A new abstract\n"});
      await vi.waitFor(() => expect(changed).toHaveBeenCalled());
      get.mockClear();
      expect(await quotes(paper)).toEqual(["First passage", "Second passage", "Third passage"]);
      expect(get).not.toHaveBeenCalled();

      // A highlight that changed is the only one read again.
      changed.mockClear();
      app.replica().editElsewhere("annotations/h2.md", {body: "> Second passage, corrected"});
      await vi.waitFor(() => expect(changed).toHaveBeenCalled());
      await vi.waitFor(async () => expect(await quotes(paper)).toEqual(["First passage", "Second passage, corrected", "Third passage"]));
      expect(get.mock.calls.length).toBeGreaterThanOrEqual(1);
      get.mockClear();
      expect(await quotes(paper)).toHaveLength(3);
      expect(await quotes(other)).toEqual(["Elsewhere"]);
      expect(get).toHaveBeenCalledTimes(1);
    } finally {
      backend.dispose();
      await app.close();
    }
  });

  it("reads every source's highlights in pages, and one by one when the pages stop early", async () => {
    const sources = ["a", "b", "c"].map(key => `sources/${key}.md`);
    const records = [
      ...sources.map((path, index) => demoRecord(path, {type: "reader-source", title: `Source ${index}`, csl: {id: `s${index}`, type: "book"}}, "")),
      ...Array.from({length: 150}, (_, index) => demoRecord(`annotations/${String(index).padStart(3, "0")}.md`, {type: "reader-annotation", source: `[[${sources[index % 2]!.replace(/\.md$/, "")}]]`}, `> Passage ${index}`)),
      // A highlight on no known source is in no group, and its body is not kept.
      demoRecord("annotations/stray.md", {type: "reader-annotation", source: "[[sources/missing]]"}, "> Stray"),
    ];
    for (const stale of [false, true]) {
      const app = await createDemoApp({name: "Highlights", records});
      const connection = app.mdbase.connection(app.client().collection)!;
      const backend = new NativeWriterBackend(connection, {collectionName: "Highlights", signal: new AbortController().signal});
      try {
        expect((await backend.annotationCounts()).ok).toBe(true);
        const get = vi.spyOn(connection.records, "get");
        const pages = connection.records.pages.bind(connection.records);
        const paged = vi.spyOn(connection.records, "pages").mockImplementation(async function* (query, options) {
          // A changing collection ends each attempt's continuation after its first page.
          let served = 0;
          for await (const page of pages({...query, limit: 50}, options)) {
            if (stale && served++ === 1) throw new MdbaseError({code: "invalid_request", reason: "cursor_stale", message: "The collection changed.", recovery: "retry"});
            yield page;
          }
        });
        const all = await backend.allAnnotations();
        if (!all.ok) throw new Error(all.message);
        expect([...all.value.keys()]).toEqual(sources.slice(0, 2));
        expect(all.value.get(sources[0]!)!.map(annotation => annotation.quote)).toEqual(Array.from({length: 75}, (_, index) => `Passage ${index * 2}`));
        expect(all.value.get(sources[1]!)).toHaveLength(75);
        // Pages that stop are started again once; then the first page's fifty are in hand and the other hundred are read singly.
        expect(paged).toHaveBeenCalledTimes(stale ? 2 : 1);
        expect(paged.mock.calls[0]![0]).toMatchObject({types: ["reader-annotation"]});
        expect(get).toHaveBeenCalledTimes(stale ? 100 : 0);
        get.mockClear(); paged.mockClear();
        expect(await backend.annotationsForSource(sources[0]!)).toMatchObject({ok: true, value: {length: 75}});
        expect(await backend.allAnnotations()).toBe(all);
        expect(get).not.toHaveBeenCalled();
        expect(paged).not.toHaveBeenCalled();
      } finally {
        backend.dispose();
        await app.close();
        vi.restoreAllMocks();
      }
    }
  });

  it("says when a collection keeps its highlights in a version of Reader's format it does not read", async () => {
    const source = "sources/paper.md";
    const app = await createDemoApp({name: "Highlights", contracts: demoContracts.map(contract => contract.id === annotationContracts[0].id ? {...contract, version: "9.0.0"} : contract), records: [
      demoRecord(source, {type: "reader-source", title: "Paper", csl: {id: "paper", type: "book"}}, ""),
      demoRecord("annotations/one.md", {type: "reader-annotation", source: "[[sources/paper]]"}, "> A passage"),
    ]});
    const connection = app.mdbase.connection(app.client().collection)!;
    const backend = new NativeWriterBackend(connection, {collectionName: "Highlights", signal: new AbortController().signal});
    try {
      expect(await backend.annotationPaths()).toEqual({ok: true, value: []});
      expect(await backend.annotationsForSource(source)).toEqual({ok: true, value: []});
      expect(backend.setupStatus).toMatchObject({annotations: false, annotationsUnread: true});
    } finally {
      backend.dispose();
      await app.close();
    }
  });

  it("discovers mapped manuscripts/library/index without bodies or identity requests", async () => {
    const h = await fixture(); const query = vi.spyOn(h.client, "query"); const get = vi.spyOn(h.client, "get");
    const projected = await h.client.queryContract({id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.3"}, {pageSize: 128});
    expect(projected.records[0]?.implementations[0]?.fields["title"]).toBe("Original");
    const manuscripts = await h.backend.listManuscripts();
    expect(manuscripts).toEqual({ok: true, value: [{path: "manuscripts/original.md", title: "Original", template: "article", style: "apa"}]});
    const library = await h.backend.library();
    expect(library.ok && library.value[0]?.key).toBe("paper");
    const index = await h.backend.index();
    expect(index.ok && index.value.recordPaths).toContain("sources/paper.md");
    expect(index.ok && index.value.notePaths).not.toContain("sources/paper.md");
    expect(index.ok && index.value.notePaths).toContain("notes/chapter.md");
    expect(query.mock.calls.every(call => !call[1]?.include?.body && !call[1]?.include?.document)).toBe(true);
    expect(get).not.toHaveBeenCalled(); expect(h.metadata).not.toHaveBeenCalled();
    expect("writeFile" in h.backend).toBe(true);
  });
  it("loads every source when a larger source page must be retried at a smaller size", async () => {
    const h = await fixture();
    for (let index = 0; index < 500; index++) {
      const key = `source-${index}`;
      h.replica.seed({path: `sources/${key}.md`, types: ["native-source"], frontmatter: {
        type: "native-source", heading: key, citation: new Map([["id", key], ["type", "article-journal"], ["title", key]]),
      }});
    }
    const original = h.client.queryContract.bind(h.client);
    const requests: (number | undefined)[] = [];
    vi.spyOn(h.client, "queryContract").mockImplementation(async (contract, options) => {
      if (contract.id === "dev.mdbase.reader.source") {
        requests.push(options?.pageSize);
        if (options?.pageSize === 1_000) throw new MdbaseError({code: "too_large", recovery: "none", message: "Contract projection exceeds its page budget.", reason: "contract_projection_budget"});
      }
      return original(contract, options);
    });

    const library = await h.backend.library();
    expect(library.ok && new Set(library.value.map(entry => entry.key))).toEqual(new Set(["paper", ...Array.from({length: 500}, (_, index) => `source-${index}`)]));
    expect(requests).toEqual([1_000, 500, 500]);
  });
  it("lists manuscripts by paging the manuscript contract alone without scanning the full collection", async () => {
    const h = await fixture();
    const second = h.replica.seed({path: "manuscripts/second.md", types: ["native-manuscript"], frontmatter: {type: "native-manuscript", meta: new Map([["heading", "Second"]]), layout: "thesis", style: "chicago-author-date"}, body: "Second\n"});
    const upload = await h.client.files.upload("figures/chart.png", new Uint8Array([1, 2, 3]));
    await upload.confirmed;
    const times = new Map([[h.manuscript.id, Date.parse("2026-01-01T00:00:00Z")], [second.id, Date.parse("2026-02-01T00:00:00Z")]]);
    const describeSpy = vi.mocked(h.client.describe); describeSpy.mockClear();
    const pages = vi.spyOn(h.client, "pages");
    const query = vi.spyOn(h.client, "query");
    const listPage = vi.spyOn(h.client.files, "listPage");
    const originalContract = h.client.queryContract.bind(h.client);
    const queryContract = vi.spyOn(h.client, "queryContract").mockImplementation(async (...args) => {
      const result = await originalContract(...args);
      return {...result, page: {...result.page, records: result.page.records.map(record => ({...record, ...(times.has(record.id) ? {mtime: times.get(record.id)!} : {})}))}};
    });

    expect((await h.backend.flushChanges()).ok).toBe(true);
    const manuscripts = await h.backend.listManuscripts();
    expect(manuscripts).toEqual({ok: true, value: [
      {path: "manuscripts/original.md", title: "Original", template: "article", style: "apa", modified: "2026-01-01T00:00:00.000Z"},
      {path: "manuscripts/second.md", title: "Second", template: "thesis", style: "chicago-author-date", modified: "2026-02-01T00:00:00.000Z"},
    ]});
    expect(byRecentlyEdited(manuscripts.ok ? manuscripts.value : []).map(m => m.path)).toEqual(["manuscripts/second.md", "manuscripts/original.md"]);
    expect(h.backend.setupStatus).toEqual({sources: true, annotations: false, comments: true, annotationsUnread: false});
    expect(describeSpy).toHaveBeenCalledTimes(1);
    expect(queryContract).toHaveBeenCalledTimes(1);
    expect(queryContract).toHaveBeenCalledWith({id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.3"}, expect.objectContaining({pageSize: 200, signal: expect.any(AbortSignal)}));
    expect(pages).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(listPage).not.toHaveBeenCalled();

    // Loading the rest of the collection afterwards reuses the catalog and never re-queries manuscripts.
    const index = await h.backend.index();
    const library = await h.backend.library();
    expect(index.ok && index.value.filePaths).toContain("figures/chart.png");
    expect(library.ok && library.value.map(entry => entry.key)).toEqual(["paper"]);
    expect(describeSpy).toHaveBeenCalledTimes(1);
    expect(pages).toHaveBeenCalledTimes(1);
    expect(listPage).toHaveBeenCalledTimes(1);
    expect(queryContract.mock.calls.map(call => call[0].id)).toEqual(["dev.mdbase.writer.manuscript", "dev.mdbase.reader.source"]);
  });
  it("keeps per-record SDK modification times through projection and refreshes after local and synced edits", async () => {
    const h = await fixture();
    const second = h.replica.seed({path: "manuscripts/second.md", types: ["native-manuscript"], frontmatter: {type: "native-manuscript", meta: new Map([["heading", "A second paper"]])}, body: "Second\n"});
    // MemoryReplica does not supply mtime. Stand in only for that public query
    // metadata; edits, sessions, projections and watch delivery use the SDK.
    const times = new Map([[h.manuscript.id, Date.parse("2026-01-01T00:00:00Z")], [second.id, Date.parse("2026-02-01T00:00:00Z")]]);
    const pages = vi.spyOn(h.client, "pages");
    const queryContract = h.client.queryContract.bind(h.client);
    vi.spyOn(h.client, "queryContract").mockImplementation(async (...args) => {
      const result = await queryContract(...args);
      return {...result, page: {...result.page, records: result.page.records.map(record => ({...record, ...(times.has(record.id) ? {mtime: times.get(record.id)!} : {})}))}};
    });
    const listed = async () => {
      const result = await h.backend.listManuscripts();
      if (!result.ok) throw new Error(result.message);
      return byRecentlyEdited(result.value);
    };
    expect((await listed()).map(record => [record.path, record.modified])).toEqual([
      [second.path, "2026-02-01T00:00:00.000Z"], [h.manuscript.path, "2026-01-01T00:00:00.000Z"],
    ]);
    expect(pages).not.toHaveBeenCalled();
    const changed = vi.fn(); h.backend.onCollectionChange(changed);
    const opened = await h.backend.records.open(h.manuscript.path, {autosave: false});
    if (!opened.ok) throw new Error("Missing native lease");
    times.set(h.manuscript.id, Date.parse("2026-03-01T00:00:00Z"));
    opened.value.session.setBody("Locally edited\n");
    expect((await opened.value.session.flush()).ok).toBe(true);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await vi.waitFor(async () => expect((await listed())[0]).toMatchObject({path: h.manuscript.path, modified: "2026-03-01T00:00:00.000Z"}));
    changed.mockClear();
    times.set(second.id, Date.parse("2026-04-01T00:00:00Z"));
    h.replica.editElsewhere(second.id, {body: "Synced edit\n"});
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await vi.waitFor(async () => expect((await listed())[0]).toMatchObject({path: second.path, modified: "2026-04-01T00:00:00.000Z"}));
    // A newer collection snapshot from an unrelated edit must not retime papers.
    changed.mockClear();
    h.replica.editElsewhere("notes/chapter.md", {body: "Unrelated sync\n"});
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await vi.waitFor(async () => expect((await listed()).map(record => record.modified)).toEqual(["2026-04-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z"]));
    expect(pages).not.toHaveBeenCalled();
    opened.value.release();
  });
  it("keeps collection metadata after a chapter edit and reads its latest confirmed body", async () => {
    const h = await fixture();
    const path = "chapters/typed.md";
    const chapter = h.replica.seed({path, types: ["note"], body: "Original chapter"});
    const pages = vi.spyOn(h.client, "pages");
    const index = await h.backend.index();
    const library = await h.backend.library();
    if (!index.ok || !library.ok) throw new Error("Missing fixture metadata");
    const changed = vi.fn(); h.backend.onCollectionChange(changed);

    h.replica.editElsewhere(chapter.id, {body: "Edited chapter"});
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith({paths: [path]}));
    expect(await h.backend.readBody(path)).toEqual({ok: true, value: "Edited chapter"});
    const currentIndex = await h.backend.index();
    const currentLibrary = await h.backend.library();
    expect(currentIndex.ok && currentIndex.value).toBe(index.value);
    expect(currentLibrary.ok && currentLibrary.value).toBe(library.value);
    expect(pages).toHaveBeenCalledOnce();

    const get = h.client.get.bind(h.client);
    const getSpy = vi.spyOn(h.client, "get");
    getSpy.mockImplementationOnce(async (...args) => {
      const record = await get(...args);
      return {...record, state: {...record.state, unresolved: 1}};
    });
    expect((await h.backend.readBody(path)).ok).toBe(false);
    getSpy.mockImplementationOnce(async (...args) => {
      const record = await get(...args);
      changed.mockClear();
      h.replica.editElsewhere(chapter.id, {body: "Newer chapter"});
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith({paths: [path]}));
      return record;
    });
    expect((await h.backend.readBody(path)).ok).toBe(false);
    getSpy.mockRestore();
    expect(await h.backend.readBody(path)).toEqual({ok: true, value: "Newer chapter"});

    h.replica.renameElsewhere(chapter.id, "chapters/renamed.md");
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith({paths: [path], reset: true}));
    const moved = await h.backend.index();
    expect(moved.ok && moved.value.recordPaths).toContain("chapters/renamed.md");
    expect(moved.ok && moved.value.recordPaths).not.toContain(path);
    expect(pages).toHaveBeenCalledTimes(2);
  });
  it("reloads metadata when a watch batch has an unknown type, changed type or different identity", async () => {
    const watch = controlledWatch();
    const h = await fixture(client => {vi.spyOn(client, "watchChanges").mockReturnValue(watch.watch);});
    const chapter = h.replica.seed({path: "chapters/typed.md", types: ["note"]});
    const onChange = vi.mocked(h.client.watchChanges).mock.calls[0]?.[0];
    if (!onChange) throw new Error("Missing watch callback");
    const changed = vi.fn(); h.backend.onCollectionChange(changed);
    const pages = vi.spyOn(h.client, "pages");
    const put = {id: chapter.id, path: chapter.path, kind: "put", entity: "record", version: 1} as const;
    await h.backend.index();

    for (const uncertain of [put, {...put, types: ["native-source"]}, {...put, types: ["note"], id: crypto.randomUUID()}]) {
      onChange({changes: [{...put, types: ["note"]}, uncertain], cursor: "change", reset: false});
      expect(changed).toHaveBeenLastCalledWith({paths: [chapter.path, chapter.path], reset: true});
      expect((await h.backend.index()).ok).toBe(true);
    }
    expect(pages).toHaveBeenCalledTimes(4);
  });
  it("unrelated invalid definitions do not hide Writer records or untyped notes", async () => {
    const h = await fixture();
    h.description.issues.push({code: "type_invalid", severity: "error", message: "An unrelated custom type is invalid", details: {path: "_types/unrelated.md"}});
    expect(await h.backend.listManuscripts()).toMatchObject({ok: true, value: [{path: "manuscripts/original.md"}]});
    expect(await h.backend.index()).toMatchObject({ok: true, value: {notePaths: expect.arrayContaining(["notes/chapter.md"])}});
    expect(await h.backend.readBody("notes/chapter.md")).toEqual({ok: true, value: "# A chapter\n"});
    const first = h.description.contracts[0]; if (!first) throw new Error("Missing original contract");
    first.digest = `sha256:${"f".repeat(64)}`;
    expect(() => nativeWriterSchema(h.description)).toThrow("exact native contracts");
  });
  it("opens a catalog whose contract digests use the wire's sha256: form", async () => {
    // UX-001: a fresh collection's describe reports `sha256:<hex>` digests,
    // the same form as the manifest. Writer must not require bare hex.
    const h = await fixture();
    expect(h.description.contracts.every(contract => contract.digest.startsWith("sha256:"))).toBe(true);
    expect(await h.backend.listManuscripts()).toMatchObject({ok: true, value: [{path: "manuscripts/original.md"}]});
    expect((await h.backend.index()).ok).toBe(true);
    expect((await h.backend.library()).ok).toBe(true);
  });
  it("opens a collection whose catalog has no settings (null)", async () => {
    // UX-001: a fresh collection without mdbase.yaml settings reports `settings: null`;
    // Writer failed "Writer requires a native field map." and loaded nothing.
    const h = await fixture();
    (h.description as {settings: unknown}).settings = null;
    expect(await h.backend.listManuscripts()).toMatchObject({ok: true, value: [{path: "manuscripts/original.md"}]});
    expect((await h.backend.index()).ok).toBe(true);
  });
  it("lists untyped records as untyped notes rather than dropping them", async () => {
    const h = await fixture();
    const index = await h.backend.index();
    expect(index.ok && index.value.untypedPaths).toEqual(["notes/chapter.md"]);
    expect(index.ok && index.value.notePaths).toContain("notes/chapter.md");
  });
  it("an error in one of Writer's own types makes only that type unavailable", async () => {
    const h = await fixture();
    h.description.issues.push({code: "type_invalid", severity: "error", message: "Bad comment type", details: {path: "_types/native-comment.md"}});
    expect(await h.backend.listManuscripts()).toMatchObject({ok: true, value: [{path: "manuscripts/original.md"}]});
    expect((await h.backend.library()).ok).toBe(true);
    const index = await h.backend.index();
    expect(index).toMatchObject({ok: true, value: {notePaths: expect.arrayContaining(["notes/chapter.md"]),
      unavailableTypes: [{name: "native-comment", message: expect.stringContaining("Comments")}]}});
    expect(await h.backend.comments()).toMatchObject({ok: false, message: expect.stringContaining("native-comment")});
    expect(await h.backend.createComment({document: "manuscripts/original.md", text: "Hi"})).toMatchObject({ok: false, message: expect.stringContaining("native-comment")});
  });
  it("recognizes an unavailable annotation by the collection's explicit type key", async () => {
    const h = await fixture();
    const contract = annotationContracts[0];
    h.description.settings = { explicit_type_keys: ["kind"] };
    h.description.contracts.push({ ...contract, path: "_contracts/highlight.md", digest: "3".repeat(64), contractType: "record", implementedBy: ["extract"] });
    h.description.types.push({ name: "extract", path: "_types/extract.md", implements: [{ contract: contract.id, version: contract.version, fields: { source: "reading" } }] });
    h.description.issues.push({ code: "type_invalid", severity: "error", message: "Unavailable definition", details: { path: "_types/extract.md" } });
    expect((await h.backend.index()).ok).toBe(true);
    expect(h.backend.annotationFields("a.md", [], { kind: ["Extract"] })).toBeNull();
    expect(h.backend.annotationFields("a.md", [], { kind: "unresolved" })).toBeNull();
    expect(h.backend.annotationFields("a.md", [], {})).toEqual({});
  });

  it("an error in the manuscript type leaves notes and sources usable", async () => {
    const h = await fixture();
    h.description.issues.push({code: "type_invalid", severity: "error", message: "Bad manuscript type", details: {path: "_types/native-manuscript.md"}});
    expect(await h.backend.listManuscripts()).toMatchObject({ok: false, message: expect.stringContaining("native-manuscript")});
    expect(await h.backend.library()).toMatchObject({ok: true, value: [{key: "paper"}]});
    const index = await h.backend.index();
    expect(index.ok && index.value.notePaths).not.toContain("manuscripts/original.md");
    expect(index.ok && index.value.notePaths).toContain("notes/chapter.md");
    expect(await h.backend.readBody("notes/chapter.md")).toEqual({ok: true, value: "# A chapter\n"});
  });
  it("one record with an invalid projection does not block the collection", async () => {
    const h = await fixture();
    const original = h.client.queryContract.bind(h.client);
    vi.spyOn(h.client, "queryContract").mockImplementation(async (contract, options) => {
      const result = await original(contract, options);
      return {...result, records: result.records.map(record => ({...record, implementations: record.implementations.map(implementation => ({...implementation, issues: [{code: "field_invalid", severity: "error" as const, message: "bad"}]}))}))};
    });
    expect((await h.backend.index()).ok).toBe(true);
    expect(await h.backend.listManuscripts()).toMatchObject({ok: true, value: [{path: "manuscripts/original.md"}]});
  });
  it("recreates an ended watch in the background with backoff and never duplicates it", async () => {
    const initial = controlledWatch(), second = controlledWatch("starting"), third = controlledWatch("starting");
    const h = await fixture(client => {vi.spyOn(client, "watchChanges").mockReturnValueOnce(initial.watch).mockReturnValueOnce(second.watch).mockReturnValueOnce(third.watch);});
    const watch = vi.mocked(h.client.watchChanges);
    expect((await h.backend.index()).ok).toBe(true);
    const notified = vi.fn(); h.backend.onExternalChange(notified);
    vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
    try {
      initial.publish("stale");
      expect(notified).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(499); expect(watch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1); expect(watch).toHaveBeenCalledTimes(2);
      expect(initial.stop).toHaveBeenCalledOnce(); expect(initial.listeners.size).toBe(0);
      second.publish("active");
      expect(notified).toHaveBeenCalledTimes(2); // Reconnected: reload what changed meanwhile.
      second.publish("failed");
      expect(notified).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(500); expect(watch).toHaveBeenCalledTimes(3);
      third.publish("failed"); // Never active: retry later, doubling the wait.
      await vi.advanceTimersByTimeAsync(999); expect(watch).toHaveBeenCalledTimes(3);
      // A read while a retry is pending recreates once and cancels the timer.
      const read = h.backend.index(); await vi.advanceTimersByTimeAsync(0);
      expect((await read).ok).toBe(true);
      expect(watch).toHaveBeenCalledTimes(4); expect(third.stop).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(60_000); expect(watch).toHaveBeenCalledTimes(4);
      h.backend.dispose();
      await vi.advanceTimersByTimeAsync(120_000); expect(watch).toHaveBeenCalledTimes(4);
    } finally {vi.useRealTimers();}
  });
  it.each(["stale", "failed"] as const)("recreates its own %s watch on discovery and fences its retired callbacks", async state => {
    const initial = controlledWatch();
    const h = await fixture(client => {vi.spyOn(client, "watchChanges").mockReturnValueOnce(initial.watch);});
    const watch = vi.mocked(h.client.watchChanges); const close = vi.spyOn(h.client, "close");
    expect((await h.backend.index()).ok).toBe(true);
    const notified = vi.fn(); h.backend.onExternalChange(notified);
    initial.publish(state);
    expect((await h.backend.index()).ok).toBe(true);
    expect(watch).toHaveBeenCalledTimes(2); expect(initial.stop).toHaveBeenCalledOnce(); expect(initial.listeners.size).toBe(0);
    const old = watch.mock.calls[0]?.[0]; if (!old) throw new Error("Missing original watch callback");
    const calls = notified.mock.calls.length;
    old({changes: [], cursor: "retired-watch", reset: true});
    expect(notified).toHaveBeenCalledTimes(calls);
    const current = watch.mock.results[1]?.value;
    h.backend.dispose(); expect(current.state).toBe("closed"); expect(close).not.toHaveBeenCalled();
  });
  it("a replacement watch failure fails the pending read without an invalidation/retry loop", async () => {
    const initial = controlledWatch(); let reject!: (error: Error) => void;
    const replacement = controlledWatch("starting", new Promise<void>((_, failed) => {reject = failed;}));
    const h = await fixture(client => {vi.spyOn(client, "watchChanges").mockReturnValueOnce(initial.watch).mockReturnValueOnce(replacement.watch);});
    expect((await h.backend.index()).ok).toBe(true);
    const notified = vi.fn(); h.backend.onExternalChange(notified);
    initial.publish("failed");
    const read = h.backend.index();
    replacement.publish("failed"); reject(new Error("Replacement watch refused"));
    expect(await read).toMatchObject({ok: false});
    expect(notified).toHaveBeenCalledOnce(); expect(h.client.watchChanges).toHaveBeenCalledTimes(2);
  });
  it("refuses unsupported contract metadata without projecting raw fields locally", async () => {
    const h = await fixture();
    const query = vi.spyOn(h.client, "queryContract").mockRejectedValue(new MdbaseError({code: "upgrade_required", recovery: "upgrade", message: "Contract queries unsupported", reason: "contract_query_unsupported"}));
    expect(await h.backend.listManuscripts()).toEqual({ok: false, message: "Update mdbase Connect, then try again.", details: "upgrade_required: contract_query_unsupported"});
    expect(query).toHaveBeenCalledWith({id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.3"}, expect.objectContaining({pageSize: 200, signal: expect.any(AbortSignal)}));
  });
  it("discovers all records across actual SDK pages rather than truncating the native index", async () => {
    const h = await fixture();
    for (let index = 0; index < 1_001; index++) h.replica.seed({path: `notes/page-${index}.md`, body: `Note ${index}`});
    for (let index = 0; index < 201; index++) h.replica.seed({path: `manuscripts/page-${index}.md`, types: ["native-manuscript"], frontmatter: {meta: new Map([["heading", `Book ${index}`]])}});
    const query = vi.spyOn(h.client, "queryContract");
    const records = vi.spyOn(h.client, "query");
    const result = await h.backend.index();
    expect(result.ok && result.value.recordPaths).toHaveLength(1_205);
    expect(result.ok && result.value.recordPaths).toContain("notes/page-1000.md");
    expect(records.mock.calls.map(([request]) => request)).toEqual([{limit: 1_000}, {limit: 1_000, cursor: expect.any(String)}]);
    const manuscripts = await h.backend.listManuscripts();
    expect(manuscripts.ok && manuscripts.value).toHaveLength(202);
    expect(manuscripts.ok && manuscripts.value.some(book => book.path === "manuscripts/page-200.md" && book.title === "Book 200")).toBe(true);
    expect(query.mock.calls.some(call => call[1]?.cursor !== undefined)).toBe(true);
  });
  it("restarts the record inventory at the default page size on a producer budget refusal", async () => {
    const h = await fixture();
    for (let index = 0; index < 1_001; index++) h.replica.seed({path: `notes/page-${index}.md`, body: `Note ${index}`});
    const original = h.client.query.bind(h.client);
    const query = vi.spyOn(h.client, "query").mockImplementation(async (request, options) => {
      if (request.limit === 1_000 && request.cursor) {
        throw new MdbaseError({code: "too_large", recovery: "none", message: "Query exceeds its page budget.", reason: "query_budget_exceeded"});
      }
      return original(request, options);
    });
    const index = await h.backend.index();
    expect(index.ok && index.value.recordPaths).toHaveLength(1_004);
    expect(query.mock.calls.map(([request]) => [request.limit, Boolean(request.cursor)])).toEqual([
      [1_000, false], [1_000, true], [500, false], [500, true], [500, true],
    ]);
  });
  it("asks for smaller contract pages when the producer refuses a page as over its budget", async () => {
    const h = await fixture();
    for (let index = 0; index < 201; index++) h.replica.seed({path: `manuscripts/page-${index}.md`, types: ["native-manuscript"], frontmatter: {meta: new Map([["heading", `Book ${index}`]])}});
    const original = h.client.queryContract.bind(h.client);
    const sizes: number[] = [];
    vi.spyOn(h.client, "queryContract").mockImplementation(async (contract, options) => {
      const size = options?.pageSize ?? 200;
      if (contract.id === "dev.mdbase.writer.manuscript") sizes.push(size);
      // The second page is the over-budget one until pages hold 50 records.
      if (size > 50 && options?.cursor) throw new MdbaseError({code: "too_large", recovery: "none", message: "Contract projection exceeds its page budget.", reason: "contract_projection_budget"});
      return original(contract, options);
    });
    const manuscripts = await h.backend.listManuscripts();
    expect(manuscripts.ok && manuscripts.value).toHaveLength(202);
    expect(manuscripts.ok && manuscripts.value.some(book => book.path === "manuscripts/page-200.md" && book.title === "Book 200")).toBe(true);
    // Each refusal restarts the domain at half the size: a cursor is bound to its page size.
    expect(sizes).toEqual([200, 200, 100, 100, 50, 50, 50, 50, 50]);
    // A reload starts from the size that worked.
    sizes.length = 0;
    h.replica.seed({path: "manuscripts/later.md", types: ["native-manuscript"], frontmatter: {meta: new Map([["heading", "Later"]])}});
    await vi.waitFor(async () => {const reloaded = await h.backend.listManuscripts(); expect(reloaded.ok && reloaded.value).toHaveLength(203);});
    expect(sizes.length).toBeGreaterThan(0);
    expect(new Set(sizes)).toEqual(new Set([50]));
  });
  it("reports the refusal reason when a single record exceeds the producer's contract budget", async () => {
    const h = await fixture();
    const query = vi.spyOn(h.client, "queryContract").mockRejectedValue(new MdbaseError({code: "too_large", recovery: "none", message: "Contract projection exceeds its page budget.", reason: "contract_projection_budget"}));
    expect(await h.backend.listManuscripts()).toEqual({ok: false, message: "This library is too large to index at once. Try opening a smaller collection.", details: "too_large: contract_projection_budget"});
    expect(query.mock.calls.map(call => call[1]?.pageSize)).toEqual([200, 100, 50, 25, 13, 7, 4, 2, 1]);
  });
  it.each(["changed snapshot", "repeated cursor"]) ("refuses unsafe metadata pagination: %s", async failure => {
    const h = await fixture(); const actual = await h.client.query({}, {include: {effective: true}});
    vi.spyOn(h.client, "pages").mockImplementation(async function* () {
      yield {...actual, records: [], complete: false, cursor: "original-cursor"};
      yield {...actual, records: [], complete: false, ...(failure === "changed snapshot" ? {asOf: actual.asOf + 1, cursor: "next-cursor"} : {cursor: "original-cursor"})};
      throw new Error("The repository must stop before requesting another unsafe page");
    });
    const expected = failure === "changed snapshot"
      ? {ok: false, message: "The library changed while loading. Try again.", details: "Writer's native query snapshot changed."}
      : {ok: false, message: "Writer could not load the library. Try again.", details: "Writer's native record cursor repeated."};
    const [index, image] = await Promise.all([h.backend.index(), h.backend.readFile("figures/example.png")]);
    expect(index).toMatchObject(expected);
    expect(image).toMatchObject(expected);
  });
  // Connect #1502: a save's acknowledgement changes the view mid-load. The replica ends
  // the continuation (`cursor_stale`) or a later page reports another snapshot; Writer
  // starts the whole load over instead of showing an error until Retry.
  it("restarts the load when a save mid-load ends a contract continuation with cursor_stale", async () => {
    const h = await fixture();
    for (let index = 0; index < 201; index++) h.replica.seed({path: `manuscripts/page-${index}.md`, types: ["native-manuscript"], frontmatter: {meta: new Map([["heading", `Book ${index}`]])}});
    const original = h.client.queryContract.bind(h.client);
    let saved = false; const refusals: unknown[] = [];
    vi.spyOn(h.client, "queryContract").mockImplementation(async (contract, options) => {
      // The second manuscript page follows a save. Connect's replica binds a contract
      // cursor to its view version (replica-client-api §4.1.1) and refuses it; the SDK's
      // MemoryReplica stopped modelling that in 0.2.13, so the refusal is stated here.
      if (!saved && options?.cursor && contract.id === "dev.mdbase.writer.manuscript") {
        saved = true; h.replica.editElsewhere("notes/chapter.md", {body: "Saved\n"});
        const stale = new MdbaseError({code: "invalid_request", recovery: "fix_request", message: "restart from the first query page", reason: "cursor_stale"});
        refusals.push(stale); throw stale;
      }
      try {return await original(contract, options);}
      catch (error) {refusals.push(error); throw error;}
    });
    const manuscripts = await h.backend.listManuscripts();
    expect(refusals).toEqual([expect.objectContaining({code: "invalid_request", reason: "cursor_stale"})]);
    expect(manuscripts.ok && manuscripts.value).toHaveLength(202);
    expect(await h.backend.readBody("notes/chapter.md")).toEqual({ok: true, value: "Saved\n"});
  });
  it("restarts manuscript loading once when the contract snapshot advances between pages", async () => {
    const h = await fixture();
    for (let index = 0; index < 201; index++) h.replica.seed({path: `manuscripts/page-${index}.md`, types: ["native-manuscript"], frontmatter: {meta: new Map([["heading", `Book ${index}`]])}});
    const pages = vi.spyOn(h.client, "pages");
    const original = h.client.queryContract.bind(h.client);
    let shifted = false;
    const spy = vi.spyOn(h.client, "queryContract").mockImplementation(async (contract, options) => {
      const result = await original(contract, options);
      if (!shifted && options?.cursor && contract.id === "dev.mdbase.writer.manuscript") {
        shifted = true;
        return {...result, page: {...result.page, asOf: result.page.asOf + 1}};
      }
      return result;
    });
    const manuscripts = await h.backend.listManuscripts();
    expect(manuscripts.ok && manuscripts.value).toHaveLength(202);
    expect(spy).toHaveBeenCalledTimes(4);
    expect(pages).not.toHaveBeenCalled();
  });
  it("restarts the load once when the record pages' snapshot advances between pages", async () => {
    const h = await fixture(); const actual = await h.client.query({}, {include: {effective: true}});
    const pages = h.client.pages.bind(h.client);
    const spy = vi.spyOn(h.client, "pages").mockImplementationOnce(async function* () {
      yield {...actual, records: [], complete: false, cursor: "first-cursor"};
      yield {...actual, records: [], complete: false, asOf: actual.asOf + 1, cursor: "next-cursor"};
      throw new Error("The repository must stop before requesting another page of a changed snapshot");
    }).mockImplementation((...args) => pages(...args));
    expect(await h.backend.index()).toMatchObject({ok: true, value: {recordPaths: expect.arrayContaining(["manuscripts/original.md"])}});
    expect(spy).toHaveBeenCalledTimes(2);
  });
  it("settles watch bursts and reloads all discovery consumers from a fresh snapshot", async () => {
    const watch = controlledWatch();
    const h = await fixture(client => {vi.spyOn(client, "watchChanges").mockReturnValue(watch.watch);});
    for (let index = 0; index < 1_001; index++) h.replica.seed({path: `notes/churn-${index}.md`});
    const onChange = vi.mocked(h.client.watchChanges).mock.calls[0]?.[0];
    if (!onChange) throw new Error("Missing watch callback");
    const original = h.client.pages.bind(h.client);
    let reads = 0;
    vi.spyOn(h.client, "pages").mockImplementation(async function* (...args) {
      const read = ++reads;
      let pageIndex = 0;
      for await (const page of original(...args)) {
        if (++pageIndex === 2 && read <= 3) {
          const change = {kind: "put", entity: "record", path: "notes/chapter.md", id: h.manuscript.id, version: read} as const;
          onChange({changes: [change], cursor: `put-${read}`, reset: false});
          setTimeout(() => onChange({changes: [], cursor: `reset-${read}`, reset: true}), 100);
        }
        yield page;
      }
    });

    vi.useFakeTimers();
    try {
      const pending = Promise.all([h.backend.index(), h.backend.library(), h.backend.annotationPaths()]);
      await vi.advanceTimersByTimeAsync(3_000);
      const [index, library, annotations] = await pending;
      expect(index.ok && index.value.recordPaths).toHaveLength(1_004);
      expect(library.ok).toBe(true);
      expect(annotations.ok).toBe(true);
      expect(reads).toBe(4);
    } finally {vi.useRealTimers();}
  });
  it("surfaces staleness with no change behind it after a bounded number of restarts", async () => {
    const watch = controlledWatch();
    const h = await fixture(client => {vi.spyOn(client, "watchChanges").mockReturnValue(watch.watch);});
    const describe = vi.mocked(h.client.describe); describe.mockClear();
    const query = vi.spyOn(h.client, "queryContract").mockRejectedValue(new MdbaseError({code: "invalid_request", recovery: "fix_request", message: "restart from the first query page", reason: "cursor_stale"}));
    vi.useFakeTimers();
    try {
      const pending = h.backend.listManuscripts();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toEqual({ok: false, message: "The library changed while loading. Try again.", details: "invalid_request: cursor_stale"});
    } finally {vi.useRealTimers();}
    expect(query).toHaveBeenCalledTimes(5);
    expect(describe).toHaveBeenCalledTimes(5);
  });
  // A large library takes long enough to load that someone writing saves again
  // before it finishes. Each save ends the continuation; the load keeps waiting for
  // a pause instead of giving up after a fixed number of tries.
  it("keeps restarting a load that goes stale while saves keep arriving, then loads", async () => {
    const watch = controlledWatch();
    const h = await fixture(client => {vi.spyOn(client, "watchChanges").mockReturnValue(watch.watch);});
    const onChange = vi.mocked(h.client.watchChanges).mock.calls[0]?.[0];
    if (!onChange) throw new Error("Missing watch callback");
    const original = h.client.queryContract.bind(h.client);
    let saves = 0;
    const query = vi.spyOn(h.client, "queryContract").mockImplementation(async (contract, options) => {
      if (saves < 8) {
        const version = ++saves;
        onChange({changes: [{kind: "put", entity: "record", path: h.manuscript.path, id: h.manuscript.id, types: ["native-manuscript"], version}], cursor: `save-${version}`, reset: false});
        throw new MdbaseError({code: "invalid_request", recovery: "fix_request", message: "restart from the first query page", reason: "cursor_stale"});
      }
      return original(contract, options);
    });
    vi.useFakeTimers();
    try {
      const pending = h.backend.listManuscripts();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await pending).toMatchObject({ok: true, value: [{path: h.manuscript.path}]});
    } finally {vi.useRealTimers();}
    expect(query).toHaveBeenCalledTimes(9);
  });
  it("keeps discovery when a manuscript is saved, and lists the saved manuscript", async () => {
    const h = await fixture();
    const pages = vi.spyOn(h.client, "pages");
    const index = await h.backend.index();
    const library = await h.backend.library();
    if (!index.ok || !library.ok) throw new Error("Missing fixture metadata");
    expect(await h.backend.listManuscripts()).toMatchObject({ok: true, value: [{title: "Original"}]});
    const changed = vi.fn(); h.backend.onCollectionChange(changed);
    h.replica.editElsewhere(h.manuscript.id, {frontmatter: {type: "native-manuscript", meta: new Map([["heading", "Renamed"]]), layout: "article", style: "apa"}, body: "Saved manuscript\n"});
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith({paths: [h.manuscript.path]}));
    const currentIndex = await h.backend.index();
    const currentLibrary = await h.backend.library();
    expect(currentIndex.ok && currentIndex.value).toBe(index.value);
    expect(currentLibrary.ok && currentLibrary.value).toBe(library.value);
    expect(pages).toHaveBeenCalledOnce();
    expect(await h.backend.listManuscripts()).toMatchObject({ok: true, value: [{title: "Renamed"}]});
    expect(await h.backend.readBody(h.manuscript.path)).toEqual({ok: true, value: "Saved manuscript\n"});
  });
  it.each([
    ["a manuscript save", false],
    ["a record it did not read", true],
  ] as const)("checks %s delivered during the load against what the load read", async (_, restarts) => {
    const watch = controlledWatch();
    const h = await fixture(client => {vi.spyOn(client, "watchChanges").mockReturnValue(watch.watch);});
    for (let index = 0; index < 1_001; index++) h.replica.seed({path: `notes/page-${index}.md`});
    const onChange = vi.mocked(h.client.watchChanges).mock.calls[0]?.[0];
    if (!onChange) throw new Error("Missing watch callback");
    const original = h.client.pages.bind(h.client);
    let reads = 0;
    vi.spyOn(h.client, "pages").mockImplementation(async function* (...args) {
      const read = ++reads; let pageIndex = 0;
      for await (const page of original(...args)) {
        if (++pageIndex === 2 && read === 1) {
          const change: Change = restarts
            ? {kind: "put", entity: "record", path: "notes/new.md", id: crypto.randomUUID(), types: [], version: 1}
            : {kind: "put", entity: "record", path: h.manuscript.path, id: h.manuscript.id, types: ["native-manuscript"], version: 1};
          onChange({changes: [change], cursor: "during-load", reset: false});
        }
        yield page;
      }
    });
    const index = await h.backend.index();
    expect(index.ok && index.value.recordPaths).toHaveLength(1_004);
    expect(reads).toBe(restarts ? 2 : 1);
  });
  it("accepts sources read at a newer snapshot than the record inventory when they are unchanged", async () => {
    const h = await fixture();
    const pages = vi.spyOn(h.client, "pages");
    const original = h.client.queryContract.bind(h.client);
    vi.spyOn(h.client, "queryContract").mockImplementation(async (contract, options) => {
      const result = await original(contract, options);
      // A manuscript save landed after the inventory: the snapshot moved on.
      return {...result, page: {...result.page, asOf: result.page.asOf + 1}};
    });
    expect(await h.backend.library()).toMatchObject({ok: true, value: [{path: "sources/paper.md"}]});
    expect(pages).toHaveBeenCalledOnce();
  });
  it("starts over when a source changed between the record inventory and its projection", async () => {
    const h = await fixture();
    const pages = vi.spyOn(h.client, "pages");
    const original = h.client.queryContract.bind(h.client);
    let edited = false;
    vi.spyOn(h.client, "queryContract").mockImplementation(async (contract, options) => {
      if (!edited && contract.id !== "dev.mdbase.writer.manuscript") {
        edited = true;
        h.replica.editElsewhere("sources/paper.md", {frontmatter: {type: "native-source", heading: "Edited source", citation: new Map([["id", "paper"], ["type", "article-journal"], ["title", "Edited source"]])}});
      }
      return original(contract, options);
    });
    expect(await h.backend.library()).toMatchObject({ok: true, value: [{path: "sources/paper.md", title: "Edited source"}]});
    expect(pages).toHaveBeenCalledTimes(2);
  });
  it("does not restart the load for other refusals", async () => {
    const h = await fixture();
    const query = vi.spyOn(h.client, "queryContract").mockRejectedValue(new MdbaseError({code: "invalid_request", recovery: "fix_request", message: "Bad request", reason: "bad_selector"}));
    expect(await h.backend.listManuscripts()).toEqual({ok: false, message: "Writer could not load the library. Try again.", details: "invalid_request: bad_selector"});
    expect(query).toHaveBeenCalledTimes(1);
  });
  it.each(["protected", "wrong identity"]) ("does not expose a lazy body from %s native readback", async failure => {
    const h = await fixture(); await h.backend.index();
    const get = h.client.get.bind(h.client);
    vi.spyOn(h.client, "get").mockImplementation(async (...args) => {
      const record = await get(...args);
      return failure === "protected" ? {...record, state: {...record.state, unresolved: 1}} : {...record, id: crypto.randomUUID()};
    });
    expect((await h.backend.readBody("manuscripts/original.md")).ok).toBe(false);
  });
  it("refuses changed exact contract digest and never uses starter-name fallback", async () => {
    const h = await fixture(); const first = h.description.contracts[0]; if (!first) throw new Error("Missing fixture contract");
    first.digest = `sha256:${"f".repeat(64)}`;
    expect((await h.backend.listManuscripts()).ok).toBe(false);
    first.digest = manifest.requirements.contracts[0]?.digest ?? "";
    const schema = nativeWriterSchema(h.description);
    expect(schema.roles(["writer-manuscript"]).size).toBe(0);
    expect(schema.roles(["native-manuscript"]).has("manuscript")).toBe(true);
  });
  it("opens the same native record session, saves/readbacks, and never closes a peer lease/client", async () => {
    const h = await fixture(); const close = vi.spyOn(h.client, "close");
    const peer = await h.client.records.open({path: "manuscripts/original.md"}, {autosave: false});
    const opened = await h.backend.records.open("manuscripts/original.md", {autosave: false}); if (!opened.ok) throw new Error("Native lease missing");
    expect(opened.value.session.getNativeSnapshot().record.id).toBe(h.manuscript.id);
    opened.value.session.setBody("Changed through native lease\n");
    expect((await opened.value.session.flush()).ok).toBe(true);
    expect((await h.client.get(h.manuscript.id, {include: {body: true}})).body).toBe("Changed through native lease\n");
    h.backend.dispose(); expect(close).not.toHaveBeenCalled();
    peer.session.setBody("Peer still active\n"); expect((await peer.session.flush()).ok).toBe(true); peer.release();
  });
  it("refuses unsupported contract projection without using raw comment fields as a fallback", async () => {
    const h = await fixture();
    const row = h.replica.seed({path: "comments/unsupported.md", types: ["native-comment"], frontmatter: {type: "native-comment", document: "manuscripts/original.md", motivation: "commenting", status: "open", created_at: "2026-06-10T12:00:00Z"}, body: "Unconfirmed contract text\n"});
    // A comment's fields come only from the contract query that loads the collection.
    const query = h.client.queryContract.bind(h.client);
    const read = vi.spyOn(h.client, "queryContract").mockImplementation((contract, options) => contract.id === "mdbase.comment"
      ? Promise.reject(new MdbaseError({code: "upgrade_required", recovery: "upgrade", message: "Contract records unsupported", reason: "contract_records_unsupported"}))
      : query(contract, options));
    const body = vi.spyOn(h.client, "get");
    expect(await h.backend.comments()).toMatchObject({ok: false, message: "Update mdbase Connect, then try again.", details: "upgrade_required: contract_records_unsupported"});
    expect(read).toHaveBeenCalledWith({id: "mdbase.comment", version: "1.0.0"}, expect.anything());
    expect(body.mock.calls.some(([selector]) => selector === row.id)).toBe(false);
  });
  it("creates a mapped manuscript and chapter only after confirmed current native readback", async () => {
    const h = await fixture();
    const created = await h.backend.createManuscript({title: "Launch", template: "article", style: "apa"});
    expect(created).toEqual({ok: true, value: "manuscripts/launch.md"});
    const actual = await h.client.get({path: "manuscripts/launch.md"}, {include: {body: true}});
    expect(nativeObject(actual.frontmatter)["meta"]).toMatchObject({heading: "Launch"}); expect(actual.state.state).toBe("confirmed");
    const chapter = await h.backend.createRecord("notes/chapter.md", "# New chapter\n");
    expect(chapter).toEqual({ok: true, value: "notes/chapter-2.md"});
  });
  it("imports a manuscript with its contract fields mapped and Quarto's settings kept", async () => {
    const h = await fixture();
    const imported = await h.backend.importManuscript({
      path: "manuscripts/paper/paper.md",
      body: "# Intro\n\n![[methods]]\n",
      frontmatter: {title: "Paper", csl: "apa", author: [{name: "Ada", affiliations: [{name: "Somewhere"}]}], "number-sections": true, crossref: {chapters: true}},
    });
    expect(imported).toEqual({ok: true, value: "manuscripts/paper/paper.md"});
    const actual = await h.client.get({path: "manuscripts/paper/paper.md"}, {include: {body: true}});
    const fields = nativeObject(actual.frontmatter);
    expect(fields["meta"]).toMatchObject({heading: "Paper"});
    expect(fields).toMatchObject({style: "apa", author: [{name: "Ada", affiliations: [{name: "Somewhere"}]}], "number-sections": true, crossref: {chapters: true}});
    expect(fields).not.toHaveProperty("title");
    expect(actual.body).toBe("# Intro\n\n![[methods]]\n");
  });
  it("writes Quarto's options through manuscript contract 1.0.0-beta.3 where the type maps them", async () => {
    const quarto = {author: "author", affiliations: "affiliations", keywords: "keywords", bibliography: "bibliography", nocite: "nocite", "number-sections": "number-sections", toc: "toc"};
    const h = await fixture(undefined, {fields: {title: "/meta/heading", template: "layout", csl: "style", ...quarto}});
    const create = vi.spyOn(h.client, "create");
    const frontmatter = {
      title: "Paper", csl: "apa", author: [{name: "Ada", affiliations: [{ref: "uni"}]}], affiliations: [{id: "uni", name: "Somewhere"}],
      bibliography: ["refs.bib"], nocite: "@*", "number-sections": true, keywords: "reefs",
      // Not values the contract accepts, or not fields it defines: the record's own fields.
      toc: "yes", lof: true, crossref: {chapters: true},
    };
    expect(await h.backend.importManuscript({path: "manuscripts/paper.md", body: "Text\n", frontmatter})).toEqual({ok: true, value: "manuscripts/paper.md"});
    const sent = create.mock.calls[0]![0];
    expect(sent.contract).toEqual({id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.3", type: "native-manuscript"});
    expect(sent.frontmatter).toEqual({title: "Paper", csl: "apa", author: frontmatter.author, affiliations: frontmatter.affiliations, bibliography: ["refs.bib"], nocite: "@*", "number-sections": true, keywords: "reefs"});
    const record = await h.client.get({path: "manuscripts/paper.md"});
    const projected = await h.client.getContract(record.id, {id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.3", type: "native-manuscript"});
    expect(nativeObject(projected.fields)).toMatchObject({title: "Paper", author: frontmatter.author, bibliography: ["refs.bib"], "number-sections": true, keywords: "reefs"});
    const actual = nativeObject(record.frontmatter);
    expect(actual).toMatchObject({toc: "yes", lof: true, crossref: {chapters: true}});
  });
  it("reads and writes a collection whose manuscript type still implements contract 1.0.0-beta.2", async () => {
    const h = await fixture(undefined, {version: "1.0.0-beta.2", fields: {title: "/meta/heading", template: "layout", csl: "style", author: "author"}});
    const query = vi.spyOn(h.client, "queryContract"); const create = vi.spyOn(h.client, "create");
    expect(await h.backend.listManuscripts()).toEqual({ok: true, value: [{path: "manuscripts/original.md", title: "Original", template: "article", style: "apa"}]});
    expect(query).toHaveBeenCalledWith({id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.2"}, expect.anything());
    const frontmatter = {title: "Paper", author: ["Ada"], "number-sections": true};
    expect(await h.backend.importManuscript({path: "manuscripts/paper.md", body: "Text\n", frontmatter})).toEqual({ok: true, value: "manuscripts/paper.md"});
    // beta.2 defines neither, so both are the record's own fields, whatever the type maps.
    expect(create.mock.calls[0]![0]).toMatchObject({contract: {id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.2", type: "native-manuscript"}, frontmatter: {title: "Paper"}});
    expect(nativeObject((await h.client.get({path: "manuscripts/paper.md"})).frontmatter)).toMatchObject({author: ["Ada"], "number-sections": true});
  });
  it("creates a manuscript when the confirmed receipt still carries the optimistic pending view", async () => {
    // UX-001 (LAB): the confirmed receipt had no records, so write.records kept the
    // submit-time pending view and Writer reported a failed create that had succeeded.
    const h = await fixture(); const create = h.client.create.bind(h.client);
    vi.spyOn(h.client, "create").mockImplementation(async (...args: Parameters<typeof create>) => {
      const write = await create(...args);
      const pending = write.records.map(record => ({...record, state: {state: "pending" as const, confirmedSeq: 0}}));
      Object.defineProperty(write, "confirmed", {value: write.confirmed.then(receipt => { write.receipt = {...write.receipt, records: pending}; return receipt; })});
      return write;
    });
    expect(await h.backend.createManuscript({title: "Pending view", template: "article", style: "apa"})).toEqual({ok: true, value: "manuscripts/pending-view.md"});
  });
  it("adopts a note with original UUID/body/custom metadata preserved by native CAS", async () => {
    const h = await fixture();
    const original = await h.client.get({path: "notes/chapter.md"}, {include: {body: true, document: true}});
    const update = vi.spyOn(h.client, "update");
    expect(await h.backend.adoptManuscript(original.path)).toEqual({ok: true, value: original.path});
    const changed = await h.client.get(original.id, {include: {body: true}});
    expect(changed.id).toBe(original.id); expect(changed.body).toBe(original.body);
    expect(changed.frontmatter["custom"]).toBe("keep"); expect(changed.types).toContain("native-manuscript");
    expect(nativeObject(changed.frontmatter)["meta"]).toMatchObject({heading: "A chapter"});
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[1]).toMatchObject({contract: {id: "dev.mdbase.writer.manuscript", version: "1.0.0-beta.3", type: "native-manuscript"}, promote: true, patch: {title: "A chapter"}, ifRevision: original.revision});
  });
  it("refuses typed-note adoption clearly before submitting any write", async () => {
    const h = await fixture();
    const note = h.replica.seed({path: "notes/typed.md", types: ["note"], frontmatter: {type: "note", custom: "keep"}, body: "# Typed note\n"});
    const original = await h.client.get(note.id, {include: {body: true, document: true}});
    const update = vi.spyOn(h.client, "update");
    expect(await h.backend.adoptManuscript(note.path)).toEqual({ok: false, message: "Writer can only use notes with no type as manuscripts. This note already has a type."});
    expect(update).not.toHaveBeenCalled();
    expect(await h.client.get(note.id, {include: {body: true, document: true}})).toEqual(original);
  });
  it("reads native files by original file UUID/digest", async () => {
    const h = await fixture(); const bytes = new Uint8Array([1, 2, 3]);
    const original = await h.client.files.upload("figures/image.png", bytes); await original.confirmed;
    const read = await h.backend.readFile("figures/image.png");
    expect(read).toEqual({ok: true, value: bytes});
  });
  it("rejects the downloaded bytes when the original figure itself was replaced", async () => {
    const h = await fixture();
    const path = "figures/original.png";
    const original = await h.client.files.upload(path, new Uint8Array([1, 2, 3]));
    await original.confirmed;
    const download = h.client.files.download.bind(h.client.files);
    vi.spyOn(h.client.files, "download").mockImplementationOnce(async (...args) => {
      const bytes = await download(...args);
      const replacement = await h.client.files.upload(path, new Uint8Array([4, 5, 6]), {fileId: original.fileId});
      await replacement.confirmed;
      return bytes;
    });
    expect(await h.backend.readFile(path)).toEqual({ok: false, message: "Writer's downloaded file changed or is protected."});
  });
  it("uploads files through the SDK, numbering a taken path, and resolves once confirmed", async () => {
    const h = await fixture(); const bytes = new Uint8Array([4, 5, 6]);
    const taken = await h.client.files.upload("figures/plot.png", new Uint8Array([1])); await taken.confirmed;
    const upload = vi.spyOn(h.client.files, "upload");
    expect(await h.backend.writeFile("figures/plot.png", bytes)).toEqual({ok: true, value: "figures/plot-2.png"});
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]?.[0]).toBe("figures/plot-2.png");
    const stored = await h.client.files.get({path: "figures/plot-2.png"});
    expect(new Uint8Array(await h.client.files.download(stored))).toEqual(bytes);
    expect(await h.backend.writeFile("figures/new.png", bytes)).toEqual({ok: true, value: "figures/new.png"});
  });
  it("reports an uncertain file settlement without linking the image or replaying it", async () => {
    const h = await fixture();
    const upload = vi.spyOn(h.client.files, "upload");
    const settle = vi.spyOn(h.client.files, "settle").mockRejectedValue(new MdbaseError({
      code: "outcome_unknown", recovery: "resolve_outcome", message: "The file has not been confirmed.",
    }));
    const result = await h.backend.writeFile("figures/pending.png", Uint8Array.of(1));
    expect(result.ok).toBe(false);
    expect(upload).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledWith(await upload.mock.results[0]!.value, {signal: expect.any(AbortSignal)});
  });
  it("says so when the collection refuses an upload", async () => {
    const h = await fixture();
    vi.spyOn(h.client.files, "upload").mockRejectedValue(new MdbaseError({code: "forbidden", recovery: "none", message: "upload refused", reason: "access_required"}));
    const result = await h.backend.writeFile("figures/plot.png", new Uint8Array([1]));
    expect(result).toEqual({ok: false, message: "Writer is not allowed to add files to this collection."});
  });
  it.each([
    ["private_relay", "Approve this Private collection again to allow Writer to add images, then try again."],
    ["until_connected", "Connect this collection before requesting file access."],
  ] as const)("explains unavailable file access for %s and accepts a later grant", async (reason, message) => {
    const h = await fixture();
    const requestAccess = vi.fn<() => Promise<MdbaseAccessResult>>()
      .mockResolvedValueOnce({status: "unavailable", reason})
      .mockResolvedValueOnce({status: "granted", actions: ["add"]});
    const backend = new NativeWriterBackend(h.connection, {collectionName: "Writing", signal: h.caller.signal, requestAccess});
    backends.push(backend);
    expect(await backend.allowFileWrites("Add an image")).toEqual({ok: false, message});
    expect(await backend.allowFileWrites("Add an image")).toEqual({ok: true, value: "allowed"});
  });
  it.each([null, "original-request"])("stops when the file-access receipt is unknown (%s)", async (requestId) => {
    const h = await fixture();
    const backend = new NativeWriterBackend(h.connection, {collectionName: "Writing", signal: h.caller.signal,
      requestAccess: async () => ({status: "outcome_unknown", requestId})});
    backends.push(backend);
    expect(await backend.allowFileWrites("Add an image")).toEqual({
      ok: false, message: "Writer could not confirm file access. Check the collection’s permissions.",
    });
  });
  it("asks for files:add through the SDK's incremental consent", async () => {
    const h = await fixture();
    const outcomes: MdbaseAccessResult[] = [{status: "granted", actions: ["list", "read", "add"]}, {status: "declined"}, {status: "cancelled", reason: "closed"}, {status: "granted", actions: ["list", "read"]}];
    const requestAccess = vi.fn(async () => outcomes.shift()!);
    const backend = new NativeWriterBackend(h.connection, {collectionName: "Writing", signal: h.caller.signal, requestAccess}); backends.push(backend);
    const reason = "Writer stores the images you add to a manuscript in this collection. ".repeat(3);
    const first = backend.allowFileWrites(reason);
    // Asked before any await, so Connect opens within the person's gesture.
    expect(requestAccess).toHaveBeenCalledTimes(1);
    expect(requestAccess).toHaveBeenCalledWith({files: ["add"]}, {reason: reason.slice(0, 140), signal: expect.any(AbortSignal)});
    expect(await first).toEqual({ok: true, value: "allowed"});
    expect(await backend.allowFileWrites("Images")).toEqual({ok: true, value: "declined"});
    expect(await backend.allowFileWrites("Images")).toEqual({ok: true, value: "cancelled"});
    expect(await backend.allowFileWrites("Images")).toEqual({ok: true, value: "declined"});
    expect(await h.backend.allowFileWrites("Images")).toEqual({ok: true, value: "allowed"});
  });
  it("creates/reads/resolves an unsigned native comment without inventing an account", async () => {
    const h = await fixture();
    const created = await h.backend.createComment({document: "manuscripts/original.md", text: "Review this sentence"});
    if (!created.ok) throw new Error(created.message);
    expect(created.value.createdBy).toBeUndefined();
    const listed = await h.backend.comments(["manuscripts/original.md"]);
    expect(listed.ok && listed.value.map(comment => comment.path)).toContain(created.value.path);
    const changed = await h.backend.changeComment(created.value, {kind: "resolve"});
    expect(changed.ok && changed.value.status).toBe("resolved");
    if (!changed.ok) throw new Error(changed.message);
    const update = vi.spyOn(h.client, "update");
    const withdrawn = await h.backend.changeComment(changed.value, {kind: "withdraw"});
    expect(withdrawn.ok).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[1]).toMatchObject({body: "", contract: {id: "mdbase.comment", version: "1.0.0", type: "native-comment"}});
    const raw = await h.client.get({path: changed.value.path}, {include: {body: true}});
    expect(raw.body).toBe("");
    expect(raw.frontmatter["review"]).toBeTypeOf("object");
    const review = nativeObject(raw.frontmatter)["review"];
    expect(review).toMatchObject({state: "resolved", deleted: expect.any(String), modified: expect.any(String)});
    expect(raw.frontmatter).not.toHaveProperty("deleted_at");
  });
  it("reloads comments without an error while a comment write is still pending (issue 91)", async () => {
    // The watch reports a write before it confirms, and the panel reloads at once.
    const h = await fixture();
    const created = await h.backend.createComment({document: "manuscripts/original.md", text: "First"});
    if (!created.ok) throw new Error(created.message);
    expect((await h.backend.comments(["manuscripts/original.md"])).ok).toBe(true);
    const changed = vi.fn(); h.backend.onCollectionChange(changed);
    h.replica.stallConfirmations();
    const writes = [h.backend.changeComment(created.value, {kind: "resolve"})];
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    const pendingChange = await h.backend.comments(["manuscripts/original.md"]);
    expect(pendingChange).toMatchObject({ok: true, value: [{path: created.value.path, status: "resolved"}]});
    h.replica.confirmAll(); expect((await writes[0])?.ok).toBe(true);
    changed.mockClear();
    const reply = h.backend.createComment({document: "manuscripts/original.md", text: "A reply", intent: "reply-1"});
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    const pendingCreate = await h.backend.comments(["manuscripts/original.md"]);
    expect(pendingCreate.ok && pendingCreate.value.map(comment => comment.text)).toEqual(expect.arrayContaining(["First", "A reply"]));
    h.replica.confirmAll(); h.replica.stallConfirmations(false);
    expect((await reply).ok).toBe(true);
  });
  it("checks the account again after its first identity READ is cut off (issue 91)", async () => {
    const h = await fixture();
    // What the SDK reports when the host's collection control closes mid-READ
    // (its /identity fetch is aborted), and when the one READ slot is busy.
    const fenced = new MdbaseError({code: "unauthenticated", recovery: "reauthorize", message: "people scope changed", reason: "people_fenced"});
    const busy = new MdbaseError({code: "unavailable", recovery: "retry", message: "people metadata request failed", reason: "people_busy"});
    const directory = vi.spyOn(MdbasePeopleClient.prototype, "directory").mockRejectedValueOnce(fenced).mockRejectedValueOnce(busy).mockResolvedValueOnce(linked);
    expect(await h.backend.people()).toMatchObject({signing: {kind: "linked"}, me: {name: "Me"}});
    expect(directory).toHaveBeenCalledTimes(3);
  });
  it("takes a refusal as the answer without retrying", async () => {
    const h = await fixture();
    const directory = vi.spyOn(MdbasePeopleClient.prototype, "directory").mockRejectedValue(new MdbaseError({code: "forbidden", recovery: "reauthorize", message: "no identity", reason: "people_access"}));
    expect((await h.backend.people()).signing?.kind).not.toBe("linked");
    expect(directory).toHaveBeenCalledOnce();
  });
  it("never signs a new comment from a failed account check (issue 91)", async () => {
    const h = await fixture();
    vi.useFakeTimers({toFake: ["setTimeout"]});
    try {
      const directory = vi.spyOn(MdbasePeopleClient.prototype, "directory").mockRejectedValue(new MdbaseError({code: "unavailable", recovery: "retry", message: "people metadata request failed", reason: "people_busy"}));
      const checked = h.backend.people();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await checked).toMatchObject({signing: {kind: "unavailable"}});
      expect(directory).toHaveBeenCalledTimes(4);
      directory.mockResolvedValue(linked);
    } finally {vi.useRealTimers();}
    const created = await h.backend.createComment({document: "manuscripts/original.md", text: "Signed"});
    if (!created.ok) throw new Error(created.message);
    expect(created.value.createdBy).toBe("[[people/me]]");
    expect(await h.backend.people()).toMatchObject({signing: {kind: "linked"}});
  });
  it("reads each comment's body once, and again only after that comment changes", async () => {
    const h = await fixture();
    const scope = ["manuscripts/original.md"];
    const comment = (name: string, text: string, extra: Record<string, string> = {}) => h.replica.seed({path: `comments/${name}.md`, types: ["native-comment"],
      frontmatter: {type: "native-comment", document: "[[manuscripts/original]]", motivation: "commenting", status: "open", created_at: `2026-06-10T12:0${name.length}:00Z`, ...extra}, body: `${text}\n`});
    comment("a", "First");
    const second = comment("bb", "Second");
    comment("ccc", "A reply", {in_reply_to: "[[comments/a]]"});
    const get = vi.spyOn(h.client, "get"), getContract = vi.spyOn(h.client, "getContract");
    const texts = async () => {
      const result = await h.backend.comments(scope);
      if (!result.ok) throw new Error(result.message);
      return result.value.map(entry => entry.text);
    };
    // One read per comment; its fields came with the query that loaded the collection.
    const [once, twice] = await Promise.all([texts(), texts()]);
    expect(once).toEqual(["First", "Second", "A reply"]);
    expect(twice).toEqual(once);
    expect(get).toHaveBeenCalledTimes(3);
    expect(getContract).not.toHaveBeenCalled();
    expect(await texts()).toHaveLength(3);
    expect(get).toHaveBeenCalledTimes(3);

    // Another record changing reloads the collection, and no comment is read again.
    const changed = vi.fn(); h.backend.onCollectionChange(changed);
    h.replica.editElsewhere("manuscripts/original.md", {body: "Changed elsewhere\n"});
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    get.mockClear();
    expect(await texts()).toEqual(["First", "Second", "A reply"]);
    expect(get).not.toHaveBeenCalled();

    // A comment that changed is the only one read again.
    changed.mockClear();
    h.replica.editElsewhere(second.path, {body: "Second, reworded\n"});
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await vi.waitFor(async () => expect(await texts()).toEqual(["First", "Second, reworded", "A reply"]));
    expect(get.mock.calls.map(([selector]) => selector)).toEqual([second.id]);
    get.mockClear();
    expect(await texts()).toHaveLength(3);
    expect(get).not.toHaveBeenCalled();
    expect(getContract).not.toHaveBeenCalled();
  });
  it("still refuses a held or conflicted comment body on a display read", async () => {
    const h = await fixture();
    const created = await h.backend.createComment({document: "manuscripts/original.md", text: "Held"});
    if (!created.ok) throw new Error(created.message);
    const get = h.client.get.bind(h.client);
    vi.spyOn(h.client, "get").mockImplementation(async (...args) => {const record = await get(...args); return {...record, state: {...record.state, unresolved: 1}};});
    expect(await h.backend.comments(["manuscripts/original.md"])).toMatchObject({ok: false, message: "Writer's selected record changed or is protected."});
  });
  it.each(["untyped", "sdk-mid", "mismatched-sdk-mid"])("recovers a %s lost create reply by the original SDK MID without creating a duplicate", async mode => {
    const h = await fixture();
    const original = h.client.create.bind(h.client);
    const submitted: string[] = [];
    vi.spyOn(h.client, "create").mockImplementationOnce(async (input, options) => {
      if (!options?.mutationId) throw new Error("Missing original MID");
      submitted.push(options.mutationId);
      const write = await original(input, options); await write.confirmed;
      if (mode === "untyped") throw new Error("Lost original reply");
      throw new MdbaseError({code: "outcome_unknown", recovery: "resolve_outcome", message: "Lost original reply"},
        {mutationId: mode === "sdk-mid" ? write.mutationId : crypto.randomUUID()});
    });
    const lost = await h.backend.createRecord("notes/unknown.md", "Original intent\n");
    expect(lost.ok).toBe(false);
    if (mode === "mismatched-sdk-mid") expect(lost).toMatchObject({message: "Writer lost the original mutation identity."});
    const receipt = vi.spyOn(h.client, "awaitReceipt");
    const recover = await h.backend.createRecord("notes/unknown.md", "Fresh retry must not submit\n");
    expect(recover).toMatchObject({ok: false, message: expect.stringContaining("recovered the original operation")});
    expect(receipt).toHaveBeenCalledWith(submitted[0], {timeoutMs: 5_000, signal: expect.any(AbortSignal)});
    expect(h.client.create).toHaveBeenCalledOnce();
    const queried = await h.client.query({}, {include: {body: true}});
    const records = queried.records.filter(record => record.path === "notes/unknown.md");
    expect(records).toHaveLength(1); expect(records[0]?.body).toBe("Original intent\n");
  });
  it("retries a lost create reply under the same intent into the one original record", async () => {
    const h = await fixture();
    const original = h.client.create.bind(h.client);
    const submitted: string[] = [];
    vi.spyOn(h.client, "create").mockImplementation(async (input, options) => {
      if (options?.mutationId !== undefined) return original(input, options); // the SDK's own MID-bound step
      const write = await original(input, options); submitted.push(write.mutationId);
      if (submitted.length > 1) return write;
      await write.confirmed; throw new Error("Lost original reply");
    });
    const intent = "new-manuscript-1";
    expect((await h.backend.createManuscript({title: "Launch", template: "article", style: "apa", intent})).ok).toBe(false);
    expect(await h.backend.createManuscript({title: "Launch", template: "article", style: "apa", intent})).toEqual({ok: true, value: "manuscripts/launch.md"});
    expect(submitted).toHaveLength(2); expect(submitted[1]).toBe(submitted[0]);
    const queried = await h.client.query({}, {});
    expect(queried.records.filter(record => record.path.startsWith("manuscripts/launch"))).toHaveLength(1);
  });
  it("retries a lost comment reply under the same intent into the one original comment", async () => {
    const h = await fixture();
    const original = h.client.create.bind(h.client);
    vi.spyOn(h.client, "create").mockImplementationOnce(async (input, options) => {
      const write = await original(input, options); await write.confirmed; throw new Error("Lost original reply");
    });
    const input = {document: "manuscripts/original.md", text: "Once", intent: "new-comment-1"};
    expect((await h.backend.createComment(input)).ok).toBe(false);
    const created = await h.backend.createComment(input);
    if (!created.ok) throw new Error(created.message);
    const listed = await h.backend.comments(["manuscripts/original.md"]);
    expect(listed.ok && listed.value.filter(comment => comment.text === "Once").map(comment => comment.path)).toEqual([created.value.path]);
  });
  it("fences late retired data and aborts only the repository watch/scope", async () => {
    const h = await fixture(); const close = vi.spyOn(h.client, "close");
    const pending = h.backend.listManuscripts(); h.current.mockReturnValue(false);
    expect((await pending).ok).toBe(false);
    h.caller.abort(); expect((await h.backend.readBody("manuscripts/original.md")).ok).toBe(false);
    expect(close).not.toHaveBeenCalled(); expect(h.client.link).toBe("open");
  });
  it("deletes a document via SDK with revision CAS and updates manuscripts and index (#210)", async () => {
    const h = await fixture();
    const second = h.replica.seed({path: "manuscripts/delete-me.md", types: ["native-manuscript"], frontmatter: {type: "native-manuscript", meta: new Map([["heading", "Delete Me"]]), layout: "article", style: "apa"}, body: "Draft\n"});
    const del = vi.spyOn(h.client, "delete");
    const result = await h.backend.deleteDocument(second.path);
    expect(result).toEqual({ok: true, value: undefined});
    expect(del).toHaveBeenCalledWith(expect.objectContaining({id: second.id, path: second.path}), expect.objectContaining({ifRevision: expect.any(String), signal: expect.any(AbortSignal)}));
    const manuscripts = await h.backend.listManuscripts();
    expect(manuscripts.ok && manuscripts.value.map(m => m.path)).toEqual(["manuscripts/original.md"]);
    const index = await h.backend.index();
    expect(index.ok && index.value.recordPaths).not.toContain(second.path);
  });
  it("surfaces clear errors when deleting without permission or on conflict without wedging later writes (#210)", async () => {
    const h = await fixture();
    vi.spyOn(h.client, "delete")
      .mockRejectedValueOnce(new MdbaseError({code: "forbidden", recovery: "reauthorize", message: "missing delete", reason: "capability_missing"}))
      .mockRejectedValueOnce(new MdbaseError({code: "conflict", recovery: "none", message: "changed", reason: "revision"}));
    expect(await h.backend.deleteDocument("manuscripts/original.md")).toEqual({
      ok: false, message: "Writer does not have permission to delete documents in this collection.",
    });
    expect(await h.backend.deleteDocument("manuscripts/original.md")).toEqual({
      ok: false, message: "This document changed elsewhere. Reload and try again.",
    });
    expect(await h.backend.deleteDocument("manuscripts/missing.md")).toEqual({
      ok: false, message: "This document has already been deleted.",
    });
    // Subsequent writes still succeed cleanly.
    expect((await h.backend.createRecord("notes/after-delete-error.md", "Still works\n")).ok).toBe(true);
  });
  it("recovers a lost delete reply by the original SDK MID without deleting twice (#210)", async () => {
    const h = await fixture();
    const original = h.client.delete.bind(h.client);
    const submitted: string[] = [];
    vi.spyOn(h.client, "delete").mockImplementationOnce(async (target, options) => {
      if (!options?.mutationId) throw new Error("Missing original MID");
      submitted.push(options.mutationId);
      const write = await original(target, options); await write.confirmed;
      throw new Error("Lost original reply");
    });
    const lost = await h.backend.deleteDocument("notes/chapter.md");
    expect(lost.ok).toBe(false);
    const receipt = vi.spyOn(h.client, "awaitReceipt");
    const recover = await h.backend.createRecord("notes/after-recovery.md", "Fresh write\n");
    expect(recover).toMatchObject({ok: false, message: expect.stringContaining("recovered the original operation")});
    expect(receipt).toHaveBeenCalledWith(submitted[0], {timeoutMs: 5_000, signal: expect.any(AbortSignal)});
    expect(h.client.delete).toHaveBeenCalledOnce();
  });
  it("reports incremental manuscript pages as multi-page contract queries arrive (#211)", async () => {
    const h = await fixture();
    for (let index = 0; index < 205; index++) {
      h.replica.seed({path: `manuscripts/page-${index}.md`, types: ["native-manuscript"], frontmatter: {meta: new Map([["heading", `Paper ${index}`]])}});
    }
    const progressCounts: number[] = [];
    const result = await h.backend.listManuscripts({
      onProgress: (progress) => {
        progressCounts.push(progress.loaded);
        expect(progress.manuscripts).toHaveLength(progress.loaded);
      },
    });
    expect(result.ok && result.value).toHaveLength(206);
    expect(progressCounts).toEqual([200]);
  });
});
