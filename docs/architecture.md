# Architecture

## Data

- **Manuscripts** implement `dev.mdbase.writer.manuscript` 1.0.0-beta.3:
  title, subtitle, `author` and `affiliations` (Quarto's author schema),
  `authors` (Writer's earlier form), abstract, date, keywords, `lang`, `csl`
  style, `bibliography`, `nocite`, `template`, `number-sections`, `toc`, `lof`
  and `lot`, under Quarto's names and in the shapes Quarto's schema accepts.
  The body is Markdown. `csl` and `template` name a bundled style or layout, a
  Quarto Typst extension in the collection, or a `.csl` or `.typ` file in the
  collection, loaded like images. Quarto's other settings (`crossref`,
  `format`, …) are plain fields of the record. Writer requires beta.3, so a
  collection takes pack 1.0.0-beta.6 before Writer opens it; the pack keeps
  contract 1.0.0-beta.2 for a manuscript type the collection kept from before,
  and Writer reads and writes either (`manuscriptContracts`). New and imported
  manuscripts write through the contract the fields its version defines and
  the type maps, and the rest as raw fields. See
  [quarto-compatibility.md](quarto-compatibility.md).
  A record is a manuscript because it declares the type
  (`type: writer-manuscript`, or in a list with its other types), not because
  of where it lives: the starter type has no path rule, only
  `match.where.type.contains: writer-manuscript` for collections that turn
  explicit type keys off. New manuscripts are created by the collection's
  implementing type (found through `describe()`), using that type's field
  names and the collection's explicit type key. Session fields are normalised
  for settings and compilation and mapped back for writes; "Use as manuscript" adds the
  type to an existing note. How manuscripts are recognised is configured in
  the collection's type file, not in the app.
- **Chapters** are any Markdown records, embedded by a line holding only
  `![[path]]`. They need no type.
- **Sources** are records implementing `dev.mdbase.reader.source`; the citekey
  is `csl.id`. The writer's type pack carries byte-identical copies of Reader's
  contract and starter type, so setting up a collection for the writer also
  makes it Reader-compatible, and doing so where Reader already runs is a
  no-op. `apps/writer/scripts/manifest.test.mjs` checks the copies still match
  Reader's. CI compares the contract, starter and upgrade baselines against the
  Reader commit pinned in Writer's CI workflow.
- **Annotations** are Reader's `dev.mdbase.reader.annotation` records. Writer
  reads every version listed in `annotationContracts` and uses the one the
  collection's types implement; add a version there when Reader publishes one,
  or highlights disappear from collections Reader has upgraded. Metadata
  discovery queries implementing types and maps their fields; only an absent
  contract falls back to Reader's starter type, if that type exists; collections
  without Reader have an empty, ready set. Bodies for expanded sources use paged
  implementing-type queries restricted to bounded path lists; embedded annotation
  sessions open normally. The workspace projects each session into the record map
  used by the preview worker and all exports. An annotation supplies its first
  authored blockquote under Reader's fence and lazy-continuation rules. An
  unreadable annotation binding supplies an empty embed with a diagnostic.
  For readable annotations, `locator.label` ("p. 12") becomes the citation's locator.
- **Comments** are records implementing `mdbase.comment` (from mdbase
  contracts, whose published pack the writer's manifest embeds unchanged).
  A thread's first comment carries its anchor, a quote of the record's body
  (`core/comments.ts` finds it again after edits, or reports it detached);
  replies link to it. A suggested edit is a comment with a replacement; the
  editor shows it as a tracked change, and accepting it edits the record
  through its session. Authors are links to the signed-in account's
  `mdbase.person` record, found through Connect's optional identity
  permission; without it, comments are unsigned. The comment and annotation
  body reads behind the panel accept a record that is still pending (the watch
  reports each write before it confirms, and the panel reloads at once); only a
  hold or an unresolved conflict refuses them. Writes and their readbacks still
  require a confirmed record. Account checks are applied in the order they were
  started, so a slow, older check never replaces a newer signing state. A
  transient people-directory failure (`unavailable`, `unauthenticated`/`people_fenced`,
  `cancelled`, `rate_limited`) is checked again after 250 ms, 1 s and 3 s before
  the notice says the account could not be checked, and a failed check is never
  reused: the next panel reload or new comment checks again, so a linked account
  never writes an unsigned comment from a stale failure. The SDK host's identity
  READ runs under its collection control's lifetime and shares one READ slot with
  launch readiness, so a replaced connection or a busy slot fails Writer's first
  check at startup.
- Writer loads the collection file index in pages of 500 until the runtime
  marks the inventory complete. Older runtimes can return a full final page
  without a cursor. Writer retains those files and logs a possible truncation.
- **Images** are collection files, referenced from the record's folder
  (`![Caption](figures/plot.png){#fig-plot}`), from the collection root with a
  leading `/`, or by wikilink (`![[plot.png]]`). Writer stores a new figure in a
  `figures` folder beside the record it goes into and links it from there.

Writer opens real Connect collections in production. Its manifest declares the
following collection access, including permission to delete a document after
confirmation.

- Required capability groups (v2): `collection.read`, `records.create`, `records.edit`, `records.delete`.
- Required file actions: `list`, `read`, `replace`, `move`, `delete`.
- Optional file actions: `add`, requested when inserting an image or importing project files.

## Pipeline

```text
record sessions (main thread)            compile worker
─────────────────────────────            ─────────────────────────────────────────
connection.records.open(path)  ──body──▶ translateRecord (per record, cached by body)
  one per manuscript record               └─ placeholders for citations, images, embeds
  and per embedded record                ManuscriptAssembler (whole manuscript)
                                           ├─ include order, cycle and missing checks
          ◀── unloaded records ──────────  ├─ @key → cross-reference or citation
          ◀── needed images ─────────────  ├─ citeproc (incremental) → Typst markup
                                           ├─ images → collection files or placeholders
                                           └─ source maps shifted through substitution
                                         Typst (WASM): compile → vector + block positions
canvas preview  ◀──── artifact ────────  raw-block isolation: a broken ```{=typst}``` block
  (pages near viewport only)               is replaced by an error box and recompiled
```

- **Translation** (`core/translate.ts`) walks the lezer tree of one body.
  Everything that depends on other records is a placeholder. Every emitted run
  records an anchor (Typst offset → body offset), and each top-level block gets
  an invisible `#metadata((md-file, offset))<md-src>` marker (inside headings,
  so it lands on the heading's page even when a template breaks the page).
- **Assembly** (`core/assemble.ts`) resolves placeholders across the
  manuscript and runs citeproc once over all clusters in document order, so
  note numbers, ibid and disambiguation are right across chapters. It follows
  Pandoc's rules: notes after punctuation, narrative citations as author plus
  author-suppressed note, full inline citations inside footnotes, capitalised
  notes.
- **Citeproc** (`core/citeproc.ts`) emits Typst through a custom citeproc-js
  output format. When one cluster is inserted or changed it uses
  `processCitationCluster` instead of re-running the document; a property test
  checks this equals a full rebuild after every edit. Unchanged sequences are
  cached, so typing never touches citeproc. Library deltas retain style engines;
  only a change to previously cited CSL items rebuilds the affected engine.
- **The worker** (`app/compile/worker.ts`) coalesces edits (it yields to the
  message queue before each compile), pushes only changed Typst files, maps
  Typst diagnostics back to records, and queries block positions for
  click-to-source. Initial library/path snapshots are followed by upsert/remove
  deltas (including quotation identities/source keys), not repeated unchanged lists.
  Writer's own fonts load up front; the others (for some layouts) are described
  to the compiler from `font-info.json` and fetched the first time a document
  uses one. Typst packages (`app/compile/packages.ts`) resolve synchronously,
  mid-compile: from a collection extension's `typst/packages/` once its files
  have loaded (until then the compile reports them needed and the next one
  finds them), then from the bundled packages, then by a synchronous download
  from Typst Universe, retried after a minute when it fails.
- **Recovery** (`app/workspace`) opens chapters independently of the compiler.
  Checked, time-bounded downloads, bounded asset retries and compiler/renderer
  retry controls keep writing available after preview failures; stale pages are
  labelled. Worker failures and timeouts settle outstanding export requests.
- **The preview** (`app/preview/Preview.tsx`) keeps one typst.ts render
  session, sizes a placeholder per page, and draws only pages near the
  viewport (IntersectionObserver), so update cost follows what is on screen.
  Sanitised renderer semantics overlay the canvas as positioned, selectable
  text, available to assistive technology.
- **The editor** (`app/editor`) uses the same lezer extensions as the
  translator. It never adopts an echo of its own earlier text from the session
  (that would undo keystrokes typed since). The cursor's block is scrolled into
  view in the preview when it is off screen. CodeMirror state, undo history,
  selection and scroll position are cached per record within the workspace;
  remote changes are excluded from local undo history.
- **Saving** (`app/workspace/drafts.ts`) backs up unsent bodies and focused
  setting drafts to localStorage by collection and record. Recovered drafts
  require review; storage errors are visible. Navigation first flushes records,
  then asks before leaving unsaved/conflicting text. Conflicts support comparison,
  merged text and draft downloads. Browser backups are best-effort, not durable
  collection saves.
- **Collection discovery** runs independently of the main record: writing
  waits only for manuscript bindings and its session. Index, library, annotation
  identities and comments have separate loading/error states. Embedded chapters
  open once the collection answers where their links lead, without the index. Compiler/font and CSL loading overlap discovery. Self-contained
  manuscripts with bundled layouts/styles preview after library discovery, without
  the full index. Embeds, images and custom styles/layouts still wait for the complete
  index; dependency checks remain provisional until discovery settles. Annotation
  identities arrive later. Export still awaits the index and annotation discovery;
  real annotation failures are non-blocking problems/warnings, not preview/export
  gates. Missing-dependency diagnostics remain gated by their discovery domain.
- **Collection ownership** lives in `backend/native.ts` over the SDK connection handed to Writer. `CollectionSchema` uses exact native contract bindings; `CollectionStore` retains compact domain metadata. `NativeWriterBackend` reads a complete record/file snapshot and public contract projections, fences identities/revisions, and invalidates metadata on collection watch changes. Saving a note or a manuscript leaves discovery in place (the manuscript list alone is reloaded). Such a save during a load does not restart it; the load checks it against the identities it read. A load the collection changed under starts again once changes pause, for as long as changes keep arriving. `backend/bodies.ts` owns lazy selected-source/scoped-comment hydration. A source's annotations need one read each for their bodies (`readMany`), since their fields came with the annotation projection; every source's together are read as pages of records with bodies, restarted once when a continuation ends early and then finished with single reads. Bodies are kept by record ID and revision across metadata reloads, so a reload that follows a change to some other record reads no annotation again. Comments are read the same way: their fields came with the comment projection, so a scope's comments need one body read each, and a comment is read again only when its revision changes. The Sources panel reads a library's annotations together when it shows (up to `READ_ALL_HIGHLIGHTS_TO`; beyond that, only the open manuscript's sources ahead of time, and the rest for a search). Both demos use the same native backend over the SDK testing kit.
- **Link resolution** belongs to the collection. Writer asks Connect where each link leads (`client.resolveLinks`, spec 08) and never resolves one itself: a wikilink with `./` or `../` is read from the record's folder, any other wikilink with a `/` from the collection root, and a name finds a record by file name (its own folder's first, then the shallowest, then code-point order); a Markdown destination is read from the record's folder, or from the root with a leading `/`. A link that leaves the collection names nothing. Answers depend only on the folder a link is written in, so `workspace/links.ts` asks once per folder, keeps the answers until the collection changes, then asks again about every link it knows. The compile worker is synchronous: an assembly that meets a link without an answer posts `unanswered`, and the workspace answers with a `links` message before typesetting. Two answers are Writer's own, both about files and both matching mdbase Editor: a wikilink naming a file by a name unique in the collection (`![[plot.png]]`), and an image destination that earlier Writer versions wrote from the root without the leading `/`; the latter shows a warning whose quick fix adds the `/`. Annotation sources and comment targets are answered the same way in `backend/native.ts` before they group annotations or scope comments. Only Quarto settings files (`csl`, `bibliography`, `template`), which are not mdbase links, are still found by Writer: by collection path, from the manuscript's folder, or by a unique file name. Comment membership is cached by comments/answers identity; only changed manuscript bodies are re-anchored. Only relevant comment bodies/replies and source annotations are fetched. Scope expands as nested chapters open.
- **Home** lists manuscript metadata before reading bodies. Visible manuscripts
  get bounded background counts. Home counts each standalone embed in the main
  manuscript that resolves to a chapter record. The same link answers drive the
  recursive word count, which reads each embedded chapter at most once per manuscript.
  Home follows the workspace in skipping Reader quotations, using the collection
  index to identify them before reading bodies. The backend's
  lazy collection-scoped cache shares discovery and body reads across Home/workspace/navigation/focus,
  evicts failures and invalidates changed entries. Background index/source errors do not replace
  manuscript-list errors; a separate retry reconciles background data. Watch updates
  invalidate only affected cached bodies and recompute visible counts.
- **Settings problems.** A diagnostic about the frontmatter carries its
  `field`; Typst errors in the generated main file are mapped to the setting
  written on that line, and errors in a template to `template`.

## Word export

`materialize` (core) inlines embeds and, in `resolved` mode, numbers
cross-references as the templates do (`crossref.ts`: sections 1.1, figures,
tables and equations each counted) and writes the numbers into headings,
captions, equations and references, since Pandoc's DOCX writer numbers none
of them. Pandoc's official WebAssembly build (`pandoc-wasm`) runs in its own
worker, started on the first export; it formats citations with its own
citeproc from the same CSL and CSL-JSON, and takes Word styles from
`public/docx/<template>.docx`.

The Quarto project export (`quarto-project.ts`) uses `quarto` mode instead and
leaves cross-references to Quarto. It writes `_quarto.yml`, the layout as a
format extension (`_extensions/writer-<layout>/`, with the Typst packages it
imports under `typst/packages/` and its fonts under `fonts/`; the app loads
the packages module and fetches the fonts only to export), the manuscript as `.qmd`
(chapters inlined, as `{{< include >}}` files, or, for a thesis, as a Quarto
book's chapter files), the cited Reader sources as CSL-JSON, bibliography
files at their collection-relative paths under `bibliography/`, the style and the images. Chapters and includes share a project-wide
filename allocator that reserves the book’s `index.qmd`. Top-level Reader
highlights stay in the preface or preceding chapter and use the shared quotation
formatter. `quarto-import.ts` reads a project back:
`.qmd` files become records, includes and links become embeds and wikilinks,
and project settings are merged with root directory metadata (either
`_metadata.yml` or `_metadata.yaml`, preferring `.yml`) before document frontmatter. The parity test
(see the development guide) renders the export with Quarto and compares it
with Writer's PDF.

All formats run an independent preflight: recursively open embedded records,
read needed files, assemble with frozen inputs and report missing dependencies.
PDF exports compile the frozen Typst sources rather than the last preview.
Word and Quarto projects materialise the same captured records. Warnings are reviewed
before download; incomplete output needs explicit consent. Cancellation prevents
subsequent downloads, and Pandoc initialization/conversion failures are retryable.

## Measured

Chromium, demo collection, keystroke to painted preview (p50): 4-page paper
83 ms; 30-page paper 116 ms (before virtualised drawing: 1.3 s); 6-page thesis
of three records 77 ms. Compiling a 141-page thesis takes about 350 ms per
keystroke (from the spike). Download: about 9.4 MB compressed, mostly the
Typst compiler, cached after the first visit. The Word export adds about
16 MB (Pandoc) on its first use; the demo paper converts in about a second.

Cold large-collection preview and GC-controlled heap measurements come from the
perf harness in `apps/writer/scripts/perf/`.

## Known limits

- Deleting a citation, or adding a footnote before existing citations, still
  rebuilds citeproc (about 1 s at 1,000 clusters); inserting or changing a
  citation is incremental.
- Word output takes its structure from Pandoc, not from the Typst template: a
  layout other than article and thesis affects the PDF only (the Word export
  uses the article styles). Cross-reference words ("Figure", "Abschnitt") come from Quarto's
  language files.
- Nine layouts (article, thesis, report, preprint, APA, IEEE, ACM, Springer
  LNCS, Springer Nature), nine citation styles and eight CSL locales are
  bundled; others come from the collection (styles, layouts) or fall
  back to en-US (locales).
- A collection layout loads only the extension manifest, the partials it
  lists and the Typst packages it carries (or, for a `.typ` template, that one
  file): other files they import, Lua filters and fonts are not loaded. Code cells are never run.
- Continue tracks the opening chapter alongside the active editor. If its read fails while still selected, Writer opens the main manuscript and shows the chapter path and read error.
- Adding files (figures, an imported project's images, bibliographies and
  extensions) needs the optional `files:add` permission, asked for with the
  SDK's `requestAccess` in the click that adds them. When the person refuses,
  import lists the files to copy in. The Connect consent window has not been
  exercised outside LAB. Figure uploads track their insertion point through edits in the originating editor. Once that editor closes, Writer reports the stored path and the intended chapter.
- typst.ts 0.7.0 quirks worked around here: `renderToSvg` caches by container
  width and needs `window.typstProcessSvg`; `world.compile`/`world.vector`
  return nothing for `diagnostics: "none"`.
- Reader data the writer depends on has shapes Pandoc rejects (array
  `keyword`, empty `literal` names) and ISO 639-2 `language` codes (`eng`) that
  change title-casing; the Word export cleans the first two.
