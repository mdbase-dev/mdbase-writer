// Vendors the Typst Universe packages Writer's bundled layouts import into
// assets/typst-packages/<namespace>/<name>/<version>, the layout of Typst's
// own package cache, with every package they import in turn. Writer typesets
// offline from these copies, and exports them inside each layout's Quarto
// extension (`typst/packages`) so `quarto render` uses the same ones.
//
// Each package keeps its library files and licence; its starter template,
// documentation and the files its typst.toml excludes are left out.
// assets/typst-packages/packages.json records each archive's SHA-256.
//
//   node packages/core/scripts/vendor-typst-packages.mjs @preview/name:version ...
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, cpSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../assets/typst-packages");
const scratch = resolve(import.meta.dirname, "../.typst-packages-work");
const IMPORT = /@(preview)\/([a-z0-9-]+):(\d+\.\d+\.\d+)/g;
/**
 * Licence texts for packages whose archive carries none (only typst.toml's
 * `license` field), from the package's repository: the copy must keep the
 * copyright notice.
 */
const UPSTREAM_LICENCES = {
  "preview/arkheion/0.1.2": "https://raw.githubusercontent.com/mgoulao/arkheion/main/LICENSE",
};

const specs = process.argv.slice(2).map((arg) => {
  const m = /^@(preview)\/([a-z0-9-]+):(\d+\.\d+\.\d+)$/.exec(arg);
  if (!m) throw new Error(`not a package spec: ${arg}`);
  return { namespace: m[1], name: m[2], version: m[3] };
});
if (!specs.length) {
  console.error("usage: node vendor-typst-packages.mjs @preview/name:version ...");
  process.exit(2);
}

const manifestPath = join(root, "packages.json");
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));

/** Glob patterns from typst.toml's `exclude`, as regular expressions over package-relative paths. */
function excluded(toml) {
  const list = /^exclude\s*=\s*\[([^\]]*)\]/m.exec(toml)?.[1] ?? "";
  return [...list.matchAll(/"([^"]+)"/g)].map(([, glob]) => {
    const body = glob.replace(/^\.?\//, "").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*");
    return new RegExp(`^${body}(/.*)?$`);
  });
}

rmSync(scratch, { recursive: true, force: true });
mkdirSync(scratch, { recursive: true });
const queue = [...specs];
const seen = new Set();
try {
  while (queue.length) {
    const spec = queue.shift();
    const id = `${spec.namespace}/${spec.name}/${spec.version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const response = await fetch(`https://packages.typst.org/${spec.namespace}/${spec.name}-${spec.version}.tar.gz`);
    if (!response.ok) throw new Error(`${id}: HTTP ${response.status}`);
    const archive = Buffer.from(await response.arrayBuffer());
    const unpacked = mkdtempSync(join(scratch, "pkg-"));
    writeFileSync(join(unpacked, "..", `${spec.name}-${spec.version}.tar.gz`), archive);
    execFileSync("tar", ["-xzf", join(unpacked, "..", `${spec.name}-${spec.version}.tar.gz`), "-C", unpacked]);
    const toml = readFileSync(join(unpacked, "typst.toml"), "utf8");
    const templateDir = /^\[template\][^[]*?^path\s*=\s*"([^"]+)"/ms.exec(toml)?.[1];
    const drop = [
      ...excluded(toml),
      ...(templateDir ? [new RegExp(`^${templateDir.replace(/^\.?\//, "").replace(/[.]/g, "\\.")}(/.*)?$`)] : []),
      /^docs?(\/.*)?$/,
      /^examples?(\/.*)?$/,
      /^thumbnail[^/]*$/,
      /^\.[^/]+/,
    ];
    const target = join(root, spec.namespace, spec.name, spec.version);
    rmSync(target, { recursive: true, force: true });
    for (const file of walk(unpacked)) {
      const path = relative(unpacked, file);
      if (drop.some((re) => re.test(path))) continue;
      mkdirSync(join(target, path, ".."), { recursive: true });
      cpSync(file, join(target, path));
    }
    if (!readdirSync(target).some((f) => /^(licen[cs]e|copying)/i.test(f))) {
      const url = UPSTREAM_LICENCES[id];
      if (!url) throw new Error(`${id} has no licence file: add its repository's to UPSTREAM_LICENCES`);
      const licence = await fetch(url);
      if (!licence.ok) throw new Error(`${id}: licence ${url}: HTTP ${licence.status}`);
      writeFileSync(join(target, "LICENSE"), await licence.text());
    }
    manifest[id] = { sha256: createHash("sha256").update(archive).digest("hex"), license: /^license\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? null };
    // Packages this one imports, from the files it keeps.
    for (const file of walk(target).filter((f) => f.endsWith(".typ"))) {
      for (const [, namespace, name, version] of readFileSync(file, "utf8").matchAll(IMPORT)) {
        if (namespace && name && version && !(name === spec.name && version === spec.version)) queue.push({ namespace, name, version });
      }
    }
    console.log(`vendored ${id} (${manifest[id].license})`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
writeFileSync(manifestPath, `${JSON.stringify(Object.fromEntries(Object.entries(manifest).sort()), null, 2)}\n`);
