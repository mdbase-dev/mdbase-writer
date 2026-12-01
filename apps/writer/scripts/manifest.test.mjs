import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { applyTypePack, assessTypePack, loadCatalog, validateRecord } from "@mdbase-dev/mdbase";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { buildWriterManifest, COMMENT_PACK, packResources } from "./writer-manifest.mjs";

const root = resolve(import.meta.dirname, "..");
// The exact released beta.5 pack, the last whose manuscript starter implements contract 1.0.0-beta.2.
const releasedBeta5 = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/writer-pack-beta5.json"), "utf8"));

// CI supplies a pinned checkout. Locally, compare against a sibling Reader's published main.
const pinnedReader = process.env.WRITER_READER_CHECKOUT;
const reader = pinnedReader || resolve(root, "../../../mdbase-reader");
test("the Reader resources are byte-identical to Reader's published resources", {
  skip: !pinnedReader && !existsSync(resolve(reader, ".git")),
}, () => {
  const ref = pinnedReader ? "HEAD" : "origin/main";
  for (const r of packResources.filter((p) => p.source.includes("reader"))) {
    for (const source of [r.source, ...(r.upgradeFrom ?? [])]) {
      const expected = execFileSync("git", ["-C", reader, "show", `${ref}:apps/reader/mdbase/${source}`]);
      assert.deepEqual(readFileSync(resolve(root, "mdbase", source)), expected, source);
    }
  }
});

test("the manifest declares exactly the contracts its pack provides", async () => {
  const manifest = await buildWriterManifest();
  assert.deepEqual(manifest.requirements.contracts.map((c) => c.id), ["dev.mdbase.writer.manuscript", "dev.mdbase.reader.source", "mdbase.comment"]);
  assert.deepEqual(manifest.provisions.type_packs.flatMap((p) => p.provides), manifest.requirements.contracts);
  assert.equal(manifest.requirements.contracts[0].version, "1.0.0-beta.3");
  // The earlier manuscript contract stays in the pack for types that still implement it.
  const pack = manifest.provisions.type_packs.find((p) => p.manifest.id === "dev.mdbase.writer");
  const contracts = pack.resources.filter(({ source }) => source.startsWith("contracts/dev.mdbase.writer.manuscript")).map(({ document }) => frontmatter(document).version);
  assert.deepEqual(contracts, ["1.0.0-beta.2", "1.0.0-beta.3"]);
  assert.deepEqual(manifest.requirements.capabilities.required, ["collection.read", "records.create", "records.edit", "records.delete"]);
});

test("the architecture guide lists the current required and optional permissions", async () => {
  const { requirements } = await buildWriterManifest();
  const lines = readFileSync(resolve(root, "../../docs/architecture.md"), "utf8").split("\n");
  for (const [label, expected] of [
    ["Required capability groups (v2)", requirements.capabilities.required],
    ["Required file actions", requirements.files.required],
    ["Optional file actions", requirements.files.optional],
  ]) {
    const line = lines.find(line => line.startsWith(`- ${label}:`));
    assert.ok(line, `Missing ${label} in the architecture guide`);
    assert.deepEqual(Array.from(line.matchAll(/`([^`]+)`/g), match => match[1]), expected);
  }
});

const publishedCommentPack = resolve(root, "../../../mdbase-contracts/dist", COMMENT_PACK.replace("packs/mdbase.comment-", "packs/mdbase.comment/"));

test("the comment pack is byte-identical to the one mdbase contracts publishes", { skip: !existsSync(publishedCommentPack) }, () => {
  assert.equal(readFileSync(resolve(root, "mdbase", COMMENT_PACK), "utf8"), readFileSync(publishedCommentPack, "utf8"));
});

test("the manifest declares exact installation origins for lab, staging and production", async () => {
  const manifest = await buildWriterManifest();
  assert.deepEqual(manifest.installation_origins, {
    lab: { "app-runtime": ["https://lab.mdbase-writer.pages.dev"] },
    staging: { "app-runtime": ["https://staging.mdbase-writer.pages.dev"] },
    production: { "app-runtime": ["https://writer.mdbase.dev"] },
  });
});

test("a staging build keeps the same app identity, scopes and installation origins", async () => {
  const staging = await buildWriterManifest({ origin: "https://staging.mdbase-writer.pages.dev" });
  const production = await buildWriterManifest();
  assert.equal(staging.homepage, "https://staging.mdbase-writer.pages.dev/");
  assert.equal(staging.id, production.id);
  assert.equal(staging.name, production.name);
  assert.deepEqual(staging.requirements, production.requirements);
  assert.deepEqual(staging.installation_origins, production.installation_origins);
});

test("identity is optional: comments are unsigned without it", async () => {
  const manifest = await buildWriterManifest();
  assert.deepEqual(manifest.requirements.people, { version: 1, optional: ["identity"] });
});

test("image insertion declares add OPTIONAL without widening startup file access", async () => {
  const manifest = await buildWriterManifest();
  assert.deepEqual(manifest.requirements.files, {
    required: ["list", "read", "replace", "move", "delete"], optional: ["add"], scope: { kind: "collection" },
  });
});

// Published identities must not change. Add a new version/digest instead of updating this pin.
// Pack digests are SHA-256 over the canonical (sorted-key) JSON of the whole pack manifest,
// `upgrade_from` included; the beta.4 and beta.5 pins were confirmed with the mdbase CLI's `packs assess`.
const releasedDigests = {
  "1.0.0-beta.4": "sha256:b8334c4a7b602b7a84737450c33a5de645f4c5c15e49f445dbfc568ec6542689",
  "1.0.0-beta.5": "sha256:21dfd856f03330244d2675ef0dc983461adf6ad71262a570256c7dd706dcf4e4",
  "1.0.0-beta.6": "sha256:ef4eb3f3ad5ba5315932eb1b0319d44805b1fdfd47e4a0bd9ac5350d9b5a0cf7",
};
// Every earlier starter, newest first. writer-manuscript: version 1, which Writer's beta.3 to
// beta.5 shipped. reader-source, by the Reader pack that first shipped it: Reader's (and
// Writer's) beta.3, Reader's beta.2, and Reader's beta.1 (Writer's beta.1 and beta.2).
const earlierStarters = {
  "types/writer-manuscript.md": ["sha256:5481b8a06765d5d4098baf131bb3fb19cdccb576b7203707dcae717916ab6660"],
  "types/reader-source.md": [
    "sha256:82869c12234662297cc273aab993732d35827b8a2ba8ad74bec18975cadf0c1a",
    "sha256:54f46e7c3bb70e1cea5a37afa458406a0acf2be7f195c8893160782d87254990",
    "sha256:e8a3fca643d335e684810c2e83bc9e9c3fc702ecf5a23d29283615902e0cfa55",
  ],
};

function sha256(value) {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function frontmatter(document) {
  return parseYaml(/^---\n([\s\S]*?)\n---\n/u.exec(document)[1]);
}

async function writerPack() {
  const manifest = await buildWriterManifest();
  return manifest.provisions.type_packs.find((pack) => pack.manifest.id === "dev.mdbase.writer");
}

test("the released Writer pack digest stays immutable and is independent of deployment origin", async () => {
  const pack = await writerPack();
  assert.equal(
    sha256(canonicalJson(pack.manifest)),
    releasedDigests[pack.manifest.version],
    "Type-pack contents changed: publish a new pack version and add its digest; do not alter an existing release pin.",
  );
  const staging = await buildWriterManifest({ origin: "https://staging.writer.mdbase.dev" });
  assert.deepEqual(staging.provisions.type_packs[0], pack);
});

test("each seed lists every earlier starter, newest first, as exact bytes", async () => {
  const pack = await writerPack();
  const documents = new Map(pack.resources.map(({ source, document }) => [source, document]));
  const seeds = pack.manifest.resources.filter((resource) => resource.upgrade_from);
  assert.deepEqual(seeds.map((seed) => seed.source), Object.keys(earlierStarters));
  for (const seed of seeds) {
    assert.equal(seed.kind, "type");
    assert.equal(seed.mode, "seed");
    assert.deepEqual(seed.upgrade_from.map(({ digest }) => digest), earlierStarters[seed.source]);
    const type = frontmatter(documents.get(seed.source));
    for (const { digest, document, version } of seed.upgrade_from) {
      assert.equal(sha256(document), digest);
      assert.notEqual(digest, seed.digest);
      const starter = frontmatter(document);
      assert.equal(starter.kind, type.kind);
      assert.equal(starter.name, type.name);
      assert.equal(version, starter.version);
      assert.equal(version, 1);
    }
  }
});

// What beta.6 added: manuscript contract 1.0.0-beta.3 and version 2 of the manuscript starter.
const manuscriptContract = "contracts/dev.mdbase.writer.manuscript/1.0.0-beta.3.md";
const manuscriptStarter = "types/writer-manuscript.md";

// A pack as it was before beta.6: no manuscript contract 1.0.0-beta.3, and the version-1 starter.
function beforeBeta6(manifest) {
  const pack = structuredClone(manifest);
  pack.resources = pack.resources.filter(({ source }) => source !== manuscriptContract);
  const seed = pack.resources.find(({ source }) => source === manuscriptStarter);
  seed.digest = seed.upgrade_from[0].digest;
  delete seed.upgrade_from;
  return pack;
}

test("the beta.5 pack is the current one without what beta.6 added", async () => {
  assert.equal(sha256(canonicalJson(releasedBeta5.manifest)), releasedDigests["1.0.0-beta.5"]);
  const pack = beforeBeta6((await writerPack()).manifest);
  pack.version = "1.0.0-beta.5";
  assert.deepEqual(pack, releasedBeta5.manifest);
});

// Rebuilt from its baseline, beta.4 (one baseline object, no version) keeps its released pin.
test("the beta.4 pack is reproducible from the listed beta.3 baseline", async () => {
  const pack = beforeBeta6((await writerPack()).manifest);
  pack.version = "1.0.0-beta.4";
  for (const resource of pack.resources.filter(({ upgrade_from }) => upgrade_from)) {
    const { digest, document } = resource.upgrade_from[0];
    resource.upgrade_from = { digest, document };
  }
  assert.equal(sha256(canonicalJson(pack)), releasedDigests["1.0.0-beta.4"]);
});

test("starter types neither declare nor require the type key", async () => {
  // A collection records a record's type under its own settings.explicit_type_keys, which
  // need not be `type` (some use [mdbase_type] because `type` holds CSL data).
  const manifest = await buildWriterManifest();
  for (const pack of manifest.provisions.type_packs) {
    const documents = new Map(pack.resources.map(({ source, document }) => [source, document]));
    for (const resource of pack.manifest.resources.filter(({ kind }) => kind === "type")) {
      const schema = frontmatter(documents.get(resource.source)).schema.value;
      for (const key of ["type", "types"]) {
        assert.equal(Object.hasOwn(schema.properties ?? {}, key), false, `${resource.source} declares ${key}`);
        assert.equal((schema.required ?? []).includes(key), false, `${resource.source} requires ${key}`);
      }
    }
  }
});

for (const typeKeys of ["[type]", "[mdbase_type]"]) {
  test(`records created by type name are valid where explicit_type_keys is ${typeKeys}`, async () => {
    // Connect's engine installs the packs (and applies the seed upgrades); this loads the
    // Writer pack's resources at their targets so the mdbase helpers can validate records
    // against them. The comment starter is mdbase contracts' to test.
    const pack = await writerPack();
    const documents = new Map(pack.resources.map(({ source, document }) => [source, document]));
    const resources = {
      "mdbase.yaml": `spec_version: 0.3.0\nsettings:\n  explicit_type_keys: ${typeKeys}\n`,
      ...Object.fromEntries(pack.manifest.resources.map(({ source, target }) => [target, documents.get(source)])),
    };
    const catalog = await loadCatalog(resources);
    assert.equal(catalog.valid, true, JSON.stringify(catalog.issues));
    // Writer creates a record by sending its fields with the selected type; Connect's runtime
    // records that type under the collection's first explicit type key.
    const fields = {
      id: "src_example",
      title: "Example source",
      kind: "document",
      saved_at: "2026-08-09T14:21:00+10:00",
      // In a [mdbase_type] collection `type` is ordinary data, such as a CSL type.
      ...(typeKeys === "[mdbase_type]" ? { type: "article-journal" } : {}),
    };
    const source = `---\n${stringifyYaml({ ...fields, [catalog.settings.explicit_type_keys[0]]: "reader-source" })}---\n`;
    const result = await validateRecord({ resources, path: "sources/example.md", source });
    assert.deepEqual(result.types, ["reader-source"]);
    assert.deepEqual(result.issues, []);
  });
}

// A collection is its files by collection path; apply returns the writes and deletes.
const packInput = (pack) => ({
  manifest: JSON.stringify(pack.manifest),
  sources: Object.fromEntries(pack.resources.map(({ source, document }) => [source, document])),
});
const installOptions = { installed_by: "dev.mdbase.writer" };
async function assess(files, pack) {
  return await assessTypePack({ pack: packInput(pack), resources: files, options: installOptions });
}
async function apply(files, pack, assessment) {
  assert.equal(assessment.applicable, true);
  const applied = await applyTypePack({ pack: packInput(pack), resources: files, options: installOptions, expectedDigest: assessment.assessment_digest });
  for (const { path, document } of applied.writes) files[path] = document;
  for (const path of applied.deletes) delete files[path];
}

for (const edited of [false, true]) {
  test(`upgrades ${edited ? "an edited" : "an unedited"} beta.5 manuscript starter to contract 1.0.0-beta.3`, async () => {
    const files = { "mdbase.yaml": "spec_version: 0.3.0\n" };
    await apply(files, releasedBeta5, await assess(files, releasedBeta5));
    const target = "_types/writer-manuscript.md";
    if (edited) files[target] = files[target].replace("\ndescription: ", "\ndescription: Collection edit. ");
    const manuscript = "manuscripts/paper.md";
    files[manuscript] = "---\ntype: writer-manuscript\ntitle: Paper\nauthors: [Ada]\n---\n\nText.\n";
    const current = await writerPack();
    const upgrade = await assess(files, current);
    assert.equal(upgrade.status, "upgrade");
    const actions = Object.fromEntries(upgrade.resources.map(({ source, action }) => [source, action]));
    assert.equal(actions[manuscriptContract], "create");
    assert.equal(actions[manuscriptStarter], "update");
    assert.equal(actions["contracts/dev.mdbase.writer.manuscript.md"], "unchanged");
    await apply(files, current, upgrade);
    const type = frontmatter(files[target]);
    assert.equal(type.version, 2);
    assert.deepEqual(type.implements.map(({ version }) => version), ["1.0.0-beta.3"]);
    if (edited) assert.match(type.description, /^Collection edit\. /u);
    assert.equal((await assess(files, current)).status, "current");
    const catalog = await loadCatalog(files);
    assert.equal(catalog.valid, true, JSON.stringify(catalog.issues));
    // The existing manuscript is still valid, and so is one with Quarto's options.
    for (const source of [files[manuscript], `---\n${stringifyYaml(quartoManuscript)}---\n`]) {
      const result = await validateRecord({ resources: files, path: manuscript, source });
      assert.deepEqual(result.types, ["writer-manuscript"]);
      assert.deepEqual(result.issues, []);
    }
  });
}

const quartoManuscript = {
  type: "writer-manuscript",
  title: "Paper",
  author: [{ name: { given: "Ada", family: "Lovelace" }, affiliations: [{ ref: "uni" }], corresponding: true }, "Grace Hopper"],
  affiliations: [{ id: "uni", name: "Somewhere" }],
  keywords: "reefs",
  bibliography: ["refs.bib", "more.json"],
  nocite: "@*",
  "number-sections": true,
  toc: true,
  lof: false,
  lot: false,
  crossref: { chapters: true },
  format: { "writer-thesis-typst": { papersize: "a4" } },
};
