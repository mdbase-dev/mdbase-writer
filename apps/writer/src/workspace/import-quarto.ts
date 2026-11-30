// Brings a Quarto project (a zip file or a chosen folder) into the
// collection: records first, then the manuscript that embeds them, so the
// manuscript never lists before its chapters exist. Files (images,
// bibliographies, extensions) are uploaded when the person has let Writer
// add files (asked in the click that chose the project), and otherwise
// listed for the user to copy.
import { t } from "@lingui/core/macro";
import type { JsonObject } from "@mdbase-dev/sdk";
import { importQuartoProject, projectRoot, QuartoImportError } from "@mdbase-writer/core/quarto-import";

import { loadStyles } from "../compile/styles.js";
import { unzip, UnzipError } from "../export/unzip.js";
import { diagnosticMessage } from "../i18n/diagnostics.js";
import { UserFacingError } from "../async.js";
import { manuscriptSlug, type WriterBackend } from "../backend/types.js";

export interface QuartoImportResult {
  readonly path: string;
  readonly problems: readonly string[];
}

const TEXT = /\.(?:qmd|md|ya?ml|csl)$/i;

/** The project's files from a zip file. */
export async function zipProject(file: Blob): Promise<Map<string, Uint8Array>> {
  try {
    return await unzip(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    if (error instanceof UnzipError) throw new UserFacingError(t`Writer could not read this zip file. Choose a zip file of a Quarto project.`);
    throw error;
  }
}

/** The project's files from a folder chosen with a directory picker (paths relative to it). */
export async function folderProject(files: Iterable<File>): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  for (const file of files) out.set(file.webkitRelativePath || file.name, new Uint8Array(await file.arrayBuffer()));
  return out;
}

export async function importQuarto(backend: WriterBackend, project: ReadonlyMap<string, Uint8Array>, name: string, intent: string): Promise<QuartoImportResult> {
  if (!backend.importManuscript) throw new UserFacingError(t`This collection cannot import manuscripts.`);
  const decoder = new TextDecoder();
  const texts = new Map([...project].filter(([path]) => TEXT.test(path)).map(([path, bytes]) => [path, decoder.decode(bytes)]));
  const index = await backend.index();
  if (!index.ok) throw new UserFacingError(index.message);
  const taken = [...index.value.recordPaths, ...index.value.filePaths];
  const root = projectRoot(project.keys());
  const stem = manuscriptSlug(root || name.replace(/\.zip$/i, "")) || "quarto";
  let folder = `manuscripts/${stem}`;
  for (let n = 2; taken.some((p) => p.startsWith(`${folder}/`)); n++) folder = `manuscripts/${stem}-${n}`;
  const { styles } = await loadStyles();
  let imported;
  try {
    imported = importQuartoProject({ paths: project.keys(), texts, folder, styles, formatProblem: diagnosticMessage });
  } catch (error) {
    if (error instanceof QuartoImportError) throw new UserFacingError(t`The project has no .qmd document to import.`);
    throw error;
  }
  const problems = [...imported.problems];
  for (const record of imported.records) {
    const created = await backend.createRecord(record.path, record.body, `${intent}:${record.path}`);
    if (!created.ok) throw new UserFacingError(created.message);
    if (created.value !== record.path) problems.push(t`${record.path} was taken, so the chapter was saved as ${created.value}; update its embed.`);
  }
  const missing: string[] = [];
  for (const [from, to] of imported.files) {
    const bytes = project.get(from);
    if (!bytes) continue;
    if (!backend.writeFile) { missing.push(to); continue; }
    const written = await backend.writeFile(to, bytes);
    if (!written.ok) missing.push(to);
    else if (written.value !== to) problems.push(t`${to} was taken, so the file was saved as ${written.value}; update links to it.`);
  }
  if (missing.length) problems.push(t`Writer did not add these files to the collection; copy them in from the project: ${missing.join(", ")}`);
  // YAML settings are plain JSON values.
  const created = await backend.importManuscript({ ...imported.manuscript, frontmatter: imported.manuscript.frontmatter as JsonObject, intent });
  if (!created.ok) throw new UserFacingError(created.message);
  return { path: created.value, problems };
}
