## Added

- Writer reads more of Quarto's Markdown: figure and table divs with subfigures (`layout-ncol`), theorems and proofs, callouts, `.content-visible`/`.content-hidden`, spans (`.smallcaps`, `.underline`, `.mark`, `lang`), the `pagebreak`, `meta` and `include` shortcodes, `@Fig-x`, listings, and executable code cells (shown, not run). The editor highlights and previews them, and **Insert** adds figures side by side, theorems, proofs, callouts and page breaks.
- Settings take Quarto's names and options: Quarto's `author` schema, `date-format`, `keywords`, `toc`, `lof`, `lot`, `crossref`, `format: typst:` options and the layout's own options. **Settings** gains **Number sections**, **Table of contents** and **Bibliography files**.
- Cite from BibTeX, CSL-JSON and CSL-YAML files named in `bibliography:`, alongside the Reader library, and include uncited sources with `nocite:`.
- A Quarto Typst format extension in the collection (`_extensions/…`) can be chosen as the layout.
- **Import a Quarto project** (zip file or folder) from **New manuscript**.
- A parity test renders an exported manuscript with Quarto and compares it with Writer's PDF; CI runs it when the typesetting code changes. `docs/quarto-compatibility.md` lists what Writer supports and where it differs.

## Changed

- The Pandoc bundle is now a **Quarto project (ZIP)** that `quarto render` builds to the same document: `_quarto.yml`, the manuscript as `.qmd`, and the layout as a Quarto extension. A thesis exports as a Quarto book with a file per chapter; **Export Quarto project with a file per chapter** does the same for an article.
- The article and thesis layouts are now Quarto Typst format extensions, and cross-reference words come from Quarto's language files.
- New manuscripts write `number-sections: true`; manuscripts without the setting keep their numbering. With it set, third-level sections number as Quarto does ("1.1.a").
- In the thesis layout, figures, tables and equations number within chapters ("Figure 2.1") and appendix chapters are lettered.
- `reference-section-title` names the bibliography heading (still "Bibliography" by default).
