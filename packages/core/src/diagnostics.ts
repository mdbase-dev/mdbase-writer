/** Stable, serializable UI-copy metadata. English diagnostics stay available to CLI
 * consumers; applications localize only their presentation, never manuscript text. */
export interface DiagnosticCopy {
  readonly code:
    | "embed-type-unavailable" | "embed-missing" | "embed-cycle" | "label-duplicate" | "label-missing"
    | "citekey-missing" | "citation-mixed" | "image-remote" | "image-missing" | "image-root-relative"
    | "footnote-unused" | "footnote-missing" | "footnote-duplicate"
    | "html-unsupported" | "block-unsupported" | "math-unclosed"
    | "math-end-unmatched" | "math-env-mismatch" | "math-brace-unmatched"
    | "math-brace-unclosed" | "math-env-unclosed" | "math-delimiters"
    | "style-file-missing" | "template-file-missing" | "style-unknown"
    | "template-unknown" | "citation-locale-missing"
    | "annotation-empty" | "annotation-uncited" | "record-unloaded" | "embed-omitted"
    | "div-unopened" | "div-unclosed" | "pagebreak-nested" | "shortcode-inline"
    | "shortcode-unsupported" | "meta-missing" | "bibliography-file-missing"
    | "bibliography-unreadable" | "layout-unusable" | "layout-partial-missing"
    | "layout-template-error" | "export-extension-files" | "export-legacy-layout"
    | "import-include-missing" | "import-chapter-missing" | "import-other-documents"
    | "import-book-parts" | "import-code-cells";
  readonly values?: readonly (string | number)[];
}
