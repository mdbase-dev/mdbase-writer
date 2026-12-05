# Writer's Markdown and Quarto

Writer reads the subset of [Quarto](https://quarto.org) Markdown that a typeset
manuscript needs, writes its settings under Quarto's names, and exports a
Quarto project that `quarto render` builds to the same document. A few things
are Writer's own, deliberately; they are listed at the end.

The two are kept alike by a test: `packages/core/test/quarto-parity.test.ts`
typesets a fixture manuscript (`packages/core/test/fixtures/quarto-parity`)
with Writer, exports it, renders the project with Quarto 1.11.9, and compares
the PDFs' heading numbers, cross-reference text and citations, in every
bundled layout. `packages/core/test/layout-render.test.ts` typesets a sample
paper (`packages/core/test/fixtures/layout-sample`) in each layout with only
Writer's fonts and bundled packages, as the browser does, and again with only
Typst's embedded fonts and the fonts the layout's export ships, and fails on
any warning. CI runs both (`.github/workflows/quarto-parity.yml`) when
`packages/core`, `apps/writer/typst` or Writer's fonts change. Locally they
run when `quarto`, `typst` (0.14.2, the version of Writer's in-browser
compiler) and `pdftotext` are on the `PATH`, or named by `QUARTO` and `TYPST`.

## Supported

### Citations

Pandoc's citation syntax: `[@key, p. 12]`, `@key`, `[-@key]`, prefixes and
suffixes. Sources come from the collection's Reader library and from any
files the manuscript names in `bibliography:` (BibTeX `.bib`/`.bibtex`,
CSL-JSON `.json`, CSL-YAML `.yaml`/`.yml`, paths relative to the manuscript);
an entry in a file wins over a Reader source with the same key. `nocite:`
lists keys to include uncited (`@*` for all), and they take part in
disambiguation (`1999a`, `1999b`) as in Pandoc. `::: {#refs}` places the
bibliography; without it, it follows the text. `reference-section-title`
heads it (Writer's default: "Bibliography").

### Cross-references

Labels and references as Quarto writes them: `{#sec-…}` on headings,
`{#fig-…}`, `{#tbl-…}`, `{#eq-…}`, `{#lst-…}`, the theorem kinds (`thm`,
`lem`, `cor`, `prp`, `cnj`, `def`, `exm`, `exr`, `sol`, `rem`) and callouts
(`nte`, `tip`, `wrn`, `imp`, `cau`).

| Written | Reads |
| --- | --- |
| `@fig-a` | Figure 1 |
| `@Fig-a` | Figure 1 (capitalised, for the start of a sentence) |
| `[-@fig-a]` | 1 |
| `[see @fig-a]` | see 1 (the prefix replaces the kind, as in Quarto) |
| `@fig-a; @fig-b` in brackets | Figure 1, Figure 2 |

The words come from Quarto's own language files in the document's `lang`.
The `crossref:` setting takes Quarto's options: `fig-prefix`, `fig-title`
(and the same for the other kinds), `fig-labels` (numbering style),
`title-delim`, `subref-labels` and `chapters` (numbers within chapters,
"Figure 2.1"; the thesis layout's default).

### Blocks

- **Figures.** `![Caption](path){#fig-a}`; a figure div with subfigures,
  `::: {#fig-a layout-ncol=2}` holding images labelled `#fig-a-1`… and a
  caption paragraph last. Tables likewise (`: Caption {#tbl-a}` or a
  `{#tbl-…}` div with subtables).
- **Theorems and proofs.** `::: {#thm-a}` with an optional `## Name` first;
  `::: {.proof}`, `{.remark}` and `{.solution}` (unnumbered; a proof ends
  with □).
- **Callouts.** `::: {.callout-note}` (`tip`, `warning`, `important`,
  `caution`), titled with `title="…"` or a first heading, numbered when
  labelled (`{.callout-note #nte-a}`).
- **Conditional content.** `.content-visible` and `.content-hidden` with
  `when-format`/`unless-format` (Writer's PDF is the `typst` format, its
  Word export `docx`; as in Quarto, `pdf` means LaTeX) and
  `when-meta`/`unless-meta` (a true or false setting).
- **Appendices.** A heading with `{.appendix}` starts them: in the thesis
  layout, chapters after it are lettered ("Appendix A"), as in a Quarto
  book. An article's appendix headings keep their numbers, as in a Quarto
  article.
- **Code.** Code blocks show as code. Executable cells (```` ```{python} ````)
  are shown, never run: `#|` options are read, `echo: false` hides the code,
  `eval: false`/`output: false` drop the output, `include: false` the whole
  cell, and a cell labelled `fig-…` or `tbl-…` with `fig-cap`/`tbl-cap`
  gets a numbered figure holding a placeholder for its output. A block
  labelled `{#lst-a lst-cap="…"}` is a numbered listing.
- **Equations.** `$$ … $$ {#eq-a}`, numbered.
- **Raw Typst.** ```` ```{=typst} ```` blocks pass through.

### Inline

Spans: `[text]{.smallcaps}`, `{.underline}`, `{.mark}`, `{lang=fr}`.
Shortcodes: `{{< pagebreak >}}` (on its own line), `{{< meta key >}}` (a
setting's value), `{{< include file.qmd >}}` (on its own line; see
embeds below); `{{{< … >}}}` writes a shortcode literally. Other shortcodes
are reported and left out.

### Settings

The manuscript's frontmatter uses Quarto's names: `title`, `subtitle`,
`author` (Quarto's author schema: names, affiliations by reference or
inline, `email`, `orcid`, `url`, `corresponding`, `equal-contributor`;
Writer's earlier `authors` still works), `date` (`today`, `last-modified`)
with `date-format`, `abstract`, `abstract-title`, `keywords`, `thanks`,
`lang`, `csl`, `bibliography`, `nocite`, `number-sections`,
`section-numbering`, `number-depth`, `toc`, `toc-title`, `toc-depth`, `lof`,
`lot`, `crossref`, and the layout's own options (`papersize`, `margin`,
`fontsize`, `mainfont`, `columns`, …). Options under
`format: typst:` (or `format: <layout>-typst:`) apply as they do in Quarto,
over the frontmatter, which applies over the layout's defaults.

`number-sections` differs in one respect: a manuscript that does not set it
keeps the numbering Writer has always given ("1.1"), where Quarto would not
number. New manuscripts write `number-sections: true`, which numbers as
Quarto does ("1.1.a" at the third level). Exports write the numbering out,
so Quarto matches either way.

`template` is Writer's own: it names the layout (a bundled one, such as
`article`, `thesis` or `ieee`, a Quarto extension in the collection, or a
`.typ` file). A `format:` naming an
extension (`format: acme-typst`) chooses it too. Exports turn it into
Quarto's `format:`.

### Layouts

Writer's layouts are Quarto Typst format extensions
(`packages/core/assets/layouts/`): `_extension.yml` with defaults and the
`typst-template.typ`, `page.typ` and `typst-show.typ` partials, which are
Pandoc templates. Writer evaluates the partials with the manuscript's
settings, as Quarto does, so the same files typeset in both. They use only
Typst and the definitions Quarto provides, under Quarto's parameter names.
The thesis layout also has a `numbering.typ` partial, which only Quarto
reads, for chapter-based numbering in Quarto's own output.

Writer bundles these layouts, offered in a gallery (**New manuscript** and
**Settings → Layout → Change…**) with a picture of each one's first page:

| `template` | Layout | Built on | Defaults |
|---|---|---|---|
| `article` | One column, notes or references | Writer's own | A4 |
| `thesis` | Title page, contents, chapters | Writer's own | A4, contents, chapter numbering |
| `report` | Title page, contents, running heads | Writer's own | A4, contents |
| `preprint` | A LaTeX preprint on arXiv | [arkheion](https://typst.app/universe/package/arkheion) 0.1.2 | sections numbered |
| `apa` | APA 7th edition paper, professional or student (`documentmode: stu`) | Writer's own, with apaquarto's field names (`shorttitle`, `course`, `professor`, `duedate`, `author-note`) | APA style, US Letter |
| `ieee` | IEEE conference paper | [charged-ieee](https://typst.app/universe/package/charged-ieee) 0.1.4 | IEEE style, "Fig. 1", "TABLE I", US Letter |
| `acm` | ACM conference paper (acmart's sigconf, without the rights block) | [faithful-acmart](https://typst.app/universe/package/faithful-acmart) 0.2.0 | ACM style |
| `lncs` | Springer Lecture Notes in Computer Science | Writer's own, adapted from [fine-lncs](https://typst.app/universe/package/fine-lncs) | LNCS style, "Fig. 1", sections numbered |
| `springer-nature` | Springer Nature journal article | [stellar-springer-nature](https://typst.app/universe/package/stellar-springer-nature) 0.1.0 | Springer numeric style, "Fig. 1", sections numbered |

A layout's citation style is a default: a manuscript's own `csl` wins.
Choosing a layout in **New manuscript** also chooses its style, until you
choose one yourself; in **Settings**, a layout whose style the manuscript
does not use offers to switch to it.

The Typst Universe packages the bundled layouts import are vendored in
`packages/core/assets/typst-packages/` (with `scripts/vendor-typst-packages.mjs`)
and bundled, so they typeset offline. The fonts the layouts use beyond
Writer's own (TeX Gyre Termes and Cursor, Libertinus Sans and Math, New
Computer Modern, Inconsolata) are in `apps/writer/public/fonts`; the browser
fetches each the first time a document uses it.

A Typst package a manuscript imports itself (in a `{=typst}` block or a
collection layout) is found, as `quarto render` would find it, in a Quarto
extension in the collection (`_extensions/…/typst/packages/<namespace>/<name>/<version>/`),
then among the bundled ones, then, for `@preview` packages, downloaded from
Typst Universe (packages.typst.org), as the Typst CLI does. Only the
package's name and version are sent.

A Quarto Typst extension in the collection works as a layout: put it in an
`_extensions/<name>/` (or `_extensions/<org>/<name>/`) folder beside the
manuscript or in a folder above it, and choose it under **Settings →
Layout**. Writer loads the manifest and the partials it lists, and the Typst
packages under its `typst/packages/`; other files those import, filters and
fonts are not loaded (Quarto's default partials stand in for any it does not
list). The collection must include these files in its
index. A single `.typ` file defining
`template(title:, subtitle:, authors:, abstract:, date:, body)` still works,
as before.

### Export and import

**Export → Quarto project** writes a zip that `quarto render` builds: the
layout under `_extensions/writer-<layout>/`, with the Typst packages it
imports under `typst/packages/` and the fonts it needs that Typst does not
embed under `fonts/` (named by `font-paths`), the manuscript as
`manuscript.qmd` (with embedded records inlined, or each in its own
`_name.qmd` file brought in with `{{< include >}}`, from the command palette's
**Export Quarto project with a file per chapter**), the cited Reader sources
as `references.json`, the manuscript's bibliography files under
`bibliography/`, the style as `style.csl` and the images under `media/`. A
thesis becomes a Quarto book: each record embedded at the top of the
manuscript is a chapter file, listed in `_quarto.yml`, and those from the
first `{.appendix}` chapter on are its appendices.

**New manuscript → Import a Quarto project** takes a zip file or a folder.
The document (or a book's chapter list) becomes a manuscript, each `.qmd`
file it includes or links to a record it embeds (a book's appendices get
`{.appendix}`), and `_quarto.yml`'s settings join the frontmatter. Images,
bibliography files and extensions keep their paths beside the manuscript:
Writer asks, when you choose the project, to add files to the collection, and
lists any it could not add for you to copy in.
A style identical to a bundled one is named by its id. Writer's own layouts
in a project it exported, with their packages and fonts, are recognised and
not copied.

## Deliberate differences

- **Embeds.** `![[chapters/one]]` on its own line includes a record, and a
  wikilink `[[record|text]]` links to one: records, not files, are what a
  collection holds. `{{< include >}}` of a record in the collection is read
  the same way, and export writes includes.
- **Reader sources.** Citations resolve against the collection's Reader
  library first; `bibliography:` files add to it.
- **Quotations from highlights.** Embedding a Reader highlight quotes it with
  its citation; export writes the quotation out.
- **Comments and suggestions** are records beside the manuscript, not
  Markdown in it.
- **No code execution.** Cells show their code; their output is a
  placeholder. Render the exported project with Quarto to run them.
- **Raw Typst** (```` ```{=typst} ````) is the only raw format Writer
  typesets; other raw blocks are left out of the PDF.
- **Unnumbered sections by default** — see `number-sections` above.
- **The manuscript contract** (`dev.mdbase.writer.manuscript` 1.0.0-beta.3)
  defines the document options other apps are likely to read, under Quarto's
  names: `title`, `subtitle`, `author`, `affiliations`, `abstract`, `date`,
  `keywords`, `lang`, `csl`, `bibliography`, `nocite`, `number-sections`,
  `toc`, `lof`, `lot`, and Writer's own `template` and earlier `authors`.
  Quarto's other settings are ordinary fields of the record, which the
  starter type allows.
