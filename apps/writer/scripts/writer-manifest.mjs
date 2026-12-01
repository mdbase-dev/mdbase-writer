// Builds the mdbase writer application manifest and its type pack.
//
// The pack provisions the writer's manuscript contract and also Reader's
// source contract (byte-identical copies of Reader's resources): the writer
// resolves citations against Reader sources, and shipping the same bytes
// makes provisioning a no-op in collections that already use Reader.
//
// It also provisions the published mdbase.comment pack, embedded exactly as
// mdbase contracts publishes it (dist/packs), so every app that comments
// installs the same bytes.
//
// Seed types belong to the collection once installed. Version 1 of the
// reader-source starter (pack beta.3) declared `type: { const: reader-source }`
// and required `type`, which fails in collections whose
// settings.explicit_type_keys record the type elsewhere (such as
// `[mdbase_type]`). Version 2 drops the pin, matching Reader's pack beta.4, and
// lists the exact bytes of every earlier reader-source starter, newest first
// (`upgrade_from`), so Connect can offer a reviewed upgrade from any of them: an
// unedited starter is replaced, and an edited one is merged three-way against
// the starter it was installed from, keeping collection edits. The list is
// Reader's own, byte for byte, kept under the same paths: baselines are named
// for the Reader pack version that first shipped them (Writer's beta.1 and
// beta.2 shipped Reader's beta.1 starter, its beta.3 Reader's beta.3 starter;
// Reader's beta.2 starter is listed because a collection may hold it). They are
// released bytes: never edit them.
//
// The writer-manuscript starter's baselines are named for the Writer pack that
// first shipped them: version 1, implementing manuscript contract
// 1.0.0-beta.2, shipped in beta.3 to beta.5. (Writer's beta.1 and beta.2
// starters implemented contract 1.0.0-beta.1, which no released pack has
// carried since beta.3.)
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { contractDigest } from "@mdbase-dev/mdbase";
import { parse as parseYaml } from "yaml";

import { writerDeployments } from "./deployment-environment.mjs";

// beta.5 ships the same starters as beta.4 and lists every earlier starter as an upgrade baseline.
// beta.6 adds manuscript contract 1.0.0-beta.3, whose fields are Quarto's document options
// (`author`, `affiliations`, `keywords`, `bibliography`, `nocite`, `number-sections`, `toc`,
// `lof`, `lot`), and version 2 of the writer-manuscript starter, which implements it. The
// 1.0.0-beta.2 contract stays in the pack, unchanged, for collections whose own manuscript
// type still implements it; the app requires 1.0.0-beta.3 and reads either.
export const WRITER_TYPE_PACK_VERSION = "1.0.0-beta.6";

const projectRoot = resolve(import.meta.dirname, "..");
export const packResources = [
  { kind: "contract", mode: "managed", source: "contracts/dev.mdbase.writer.manuscript.md", target: "_contracts/dev.mdbase.writer.manuscript.md" },
  {
    kind: "contract",
    mode: "managed",
    source: "contracts/dev.mdbase.writer.manuscript/1.0.0-beta.3.md",
    target: "_contracts/dev.mdbase.writer.manuscript/1.0.0-beta.3.md",
  },
  { kind: "contract", mode: "managed", source: "contracts/dev.mdbase.reader.source.md", target: "_contracts/dev.mdbase.reader.source.md" },
  {
    kind: "type",
    mode: "seed",
    source: "types/writer-manuscript.md",
    target: "_types/writer-manuscript.md",
    upgradeFrom: ["baselines/1.0.0-beta.3/types/writer-manuscript.md"],
  },
  {
    kind: "type",
    mode: "seed",
    source: "types/reader-source.md",
    target: "_types/reader-source.md",
    upgradeFrom: [
      "baselines/1.0.0-beta.3/types/reader-source.md",
      "baselines/1.0.0-beta.2/types/reader-source.md",
      "baselines/1.0.0-beta.1/types/reader-source.md",
    ],
  },
];

/** Earlier contract versions the pack keeps for collections whose types still implement them. */
export const RETAINED_CONTRACTS = new Set(["contracts/dev.mdbase.writer.manuscript.md"]);

/** The published comment pack: `{ manifest, resources, provides }`, as mdbase contracts builds it. */
export const COMMENT_PACK = "packs/mdbase.comment-1.0.1.json";

export async function buildWriterManifest({ origin = "https://writer.mdbase.dev", basePath = "/" } = {}) {
  const appUrl = new URL(normalizeBasePath(basePath), `${origin.replace(/\/$/u, "")}/`).href;
  const resources = await Promise.all(
    packResources.map(async (resource) => {
      const document = await readFile(resolve(projectRoot, "mdbase", resource.source), "utf8");
      const baselines = await Promise.all(
        (resource.upgradeFrom ?? []).map(async (path) => {
          const baseline = await readFile(resolve(projectRoot, "mdbase", path), "utf8");
          return { digest: sha256(baseline), version: parseFrontmatter(baseline).version, document: baseline };
        }),
      );
      return {
        ...resource,
        digest: sha256(document),
        document,
        ...(baselines.length === 0 ? {} : { upgrade_from: baselines }),
        ...(resource.kind === "contract" ? { contractDigest: (await contractDigest({ source: document, path: resource.target })).digest } : {}),
      };
    }),
  );
  // The pack provides, and the app requires, each contract's newest version.
  const contracts = resources
    .filter((r) => r.kind === "contract" && !RETAINED_CONTRACTS.has(r.source))
    .map((r) => {
      const contract = parseFrontmatter(r.document);
      return { id: contract.id, version: contract.version, digest: r.contractDigest };
    });
  const commentPack = JSON.parse(await readFile(resolve(projectRoot, "mdbase", COMMENT_PACK), "utf8"));
  return {
    manifest_version: 1,
    id: "dev.mdbase.writer",
    name: "mdbase writer",
    homepage: appUrl,
    icon: new URL("favicon.svg", appUrl).href,
    redirect_uris: [appUrl],
    // Every environment's exact app origin, from the deployment table, so the
    // same declaration can be installed in lab, staging and production.
    installation_origins: Object.fromEntries(
      Object.entries(writerDeployments).map(([environment, deployment]) => [
        environment,
        { "app-runtime": [deployment.origin] },
      ]),
    ),
    requirements: {
      access: "full_collection",
      contracts: [...contracts, ...commentPack.provides],
      // Capability groups (v2). The writer reads the collection, creates
      // manuscripts and comments, edits records and deletes documents on
      // explicit user confirmation (a withdrawn comment is kept, emptied).
      capabilities: {
        contract_version: 2,
        required: ["collection.read", "records.create", "records.edit", "records.delete"],
      },
      // Add is requested through SDK incremental consent, in the gesture that
      // adds an image or imports a Quarto project.
      // Next accounts approve each record capability together with its file
      // actions, so editing and deleting records also declare replace, move and delete.
      files: { required: ["list", "read", "replace", "move", "delete"], optional: ["add"], scope: { kind: "collection" } },
      // The signed-in account, to sign comments with its person record. Optional:
      // without it, comments are unsigned.
      people: { version: 1, optional: ["identity"] },
    },
    provisions: {
      type_packs: [
        {
          provides: contracts,
          manifest: {
            kind: "mdbase.type-pack",
            id: "dev.mdbase.writer",
            version: WRITER_TYPE_PACK_VERSION,
            name: "mdbase writer",
            description: "Writer manuscripts, and the Reader source contract citations resolve against.",
            resources: resources.map(({ kind, mode, source, target, digest, upgrade_from }) => ({ kind, mode, source, target, digest, ...(upgrade_from ? { upgrade_from } : {}) })),
          },
          resources: resources.map(({ source, document }) => ({ source, document })),
        },
        commentPack,
      ],
    },
  };
}

function sha256(value) {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function parseFrontmatter(document) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(document);
  if (!match?.[1]) throw new Error("Pack resource has no YAML frontmatter.");
  return parseYaml(match[1]);
}

function normalizeBasePath(value) {
  return `/${value.replace(/^\/+|\/+$/gu, "")}/`.replace(/^\/\/$/u, "/");
}
