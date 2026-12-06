// Development/test data over Writer's production SDK backend. No account or network.
import type { JsonObject } from "@mdbase-dev/sdk";
import { createTestApp, type MemoryContract, type TestApp, type TestAppCollection } from "@mdbase-dev/sdk/testing";
import manifest from "../generated/mdbase-app.json";
import { domainContract, type Domain } from "./collection.js";
import { NativeWriterBackend } from "./native.js";
import type { WriterBackend } from "./types.js";

const definitions: readonly [Domain, string, readonly string[]][] = [
  ["manuscript", "writer-manuscript", ["title", "subtitle", "author", "affiliations", "authors", "abstract", "date", "keywords", "lang", "csl", "bibliography", "nocite", "template", "number-sections", "toc", "lof", "lot"]],
  ["source", "reader-source", ["title", "csl"]],
  ["annotation", "reader-annotation", ["source", "locator"]],
  ["comment", "comment", ["document", "motivation", "status", "created_at", "created_by", "in_reply_to", "target", "suggestion", "resolved_at", "resolved_by", "modified_at", "deleted_at"]],
  ["person", "person", ["name", "identities"]],
];
export const demoContracts: MemoryContract[] = definitions.map(([domain, type, fields]) => {
  const contract = domainContract(domain);
  const digest = manifest.requirements.contracts.find(candidate => candidate.id === contract.id)?.digest;
  return { ...contract, type, fields: Object.fromEntries(fields.map(field => [field, field])), ...(digest ? { contractDigest: digest } : {}) };
});
export function demoRecord(path: string, frontmatter: JsonObject, body: string) {
  const type = frontmatter["type"];
  const types = typeof type === "string" ? [type] : Array.isArray(type) ? type.filter((t): t is string => typeof t === "string") : [];
  return { path, types, frontmatter, body };
}

export class DemoWriterBackend extends NativeWriterBackend {
  override readonly kind: WriterBackend["kind"] = "demo";
  readonly replica;
  private readonly fixtureLifetime;
  private readonly demoConnection;
  constructor(readonly fixture: TestApp, override readonly draftNamespace: string) {
    const client = fixture.client();
    const connection = fixture.mdbase.connection(client.collection);
    if (!connection) throw new Error("Missing demo collection");
    // The demo owns this connection; a real view borrows its SDK connection.
    const lifetime = new AbortController();
    super(connection, { collectionName: connection.displayName, signal: lifetime.signal });
    this.fixtureLifetime = lifetime;
    this.demoConnection = connection;
    this.replica = fixture.replica();
  }
  /** Adds files (path → URL of their bytes) to the demo collection, so it lists and links them like any other. */
  async addFiles(files: ReadonlyMap<string, string>): Promise<this> {
    const uploads = await Promise.all([...files].map(async ([path, url]) => {
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      return this.demoConnection.files.upload(path, bytes, { signal: this.fixtureLifetime.signal });
    }));
    this.replica.confirmAll();
    await Promise.all(uploads.map((upload) => upload.confirmed));
    return this;
  }
  override dispose() {
    super.dispose();
    this.fixtureLifetime.abort();
    void this.fixture.close();
  }
}

export async function createDemoApp(collection: TestAppCollection) {
  return createTestApp({
    declaration: { id: "writer.demo", name: "Writer demo", origin: "https://lab.mdbase-writer.pages.dev", environment: "lab", manifest },
    collections: [{ ...collection, contracts: collection.contracts ?? demoContracts }],
    people: [{ name: "Jordan Ellis", role: "owner" }],
  });
}
