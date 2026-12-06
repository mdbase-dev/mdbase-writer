import { t } from "@lingui/core/macro";
import type { DiagnosticCopy } from "@mdbase-writer/core";

/** Only Writer-owned UI guidance is localized. Raw Typst/authority diagnostics,
 * record identifiers, syntax tokens and exported manuscript content stay intact. */
export function diagnosticMessage(message: string, copy?: DiagnosticCopy): string {
  if (!copy) return message;
  const [value = "", other = ""] = copy.values ?? [];
  switch (copy.code) {
    case "embed-type-unavailable": return t`Writer could not verify the type of ${value} and left out the embed.`;
    case "embed-missing": return t`No chapter matches ![[${value}]].`;
    case "embed-cycle": return t`Embedding ${value} here would include it inside itself.`;
    case "label-duplicate": return t`The label ${value} is used more than once.`;
    case "label-missing": return t`Nothing is labelled ${value}.`;
    case "citekey-missing": return t`No source in the library has the citekey ${value}.`;
    case "citation-mixed": return t`A citation cannot mix cross-references and citekeys.`;
    case "image-remote": return t`Images must be files in the collection (${value}).`;
    case "image-missing": return t`Image “${value}” is missing. Add it to the collection or correct its path.`;
    case "image-root-relative": return t`Image paths are read from the document’s folder, so other apps will not find “${value}”. Write “${other}” to name it from the collection root.`;
    case "footnote-unused": return t`Footnote [^${value}] is never referenced.`;
    case "footnote-missing": return t`Footnote [^${value}] has no definition.`;
    case "footnote-duplicate": return t`Footnote [^${value}] is referenced more than once.`;
    case "html-unsupported": return t`Raw HTML is not rendered in PDF output.`;
    case "block-unsupported": return t`Unsupported Markdown block: ${value}.`;
    case "math-unclosed": return t`Unclosed $$ math block.`;
    case "math-end-unmatched": {
      const end = `\\end{${value}}`;
      return t`Math: ${end} has no matching \\begin.`;
    }
    case "math-env-mismatch": {
      const end = `\\end{${value}}`, begin = `\\begin{${other}}`;
      return t`Math: ${end} closes ${begin}.`;
    }
    case "math-brace-unmatched": return t`Math: Unmatched closing brace.`;
    case "math-brace-unclosed": return t`Math: Unclosed brace.`;
    case "math-env-unclosed": {
      const begin = `\\begin{${value}}`;
      return t`Math: ${begin} is never closed.`;
    }
    case "math-delimiters": return t`Math: ${value} \\left but ${other} \\right.`;
    case "style-file-missing": return t`No file in the collection matches the citation style ${value}.`;
    case "template-file-missing": return t`No file in the collection matches the template ${value}.`;
    case "style-unknown": return t`Unknown citation style "${value}"; using ${other}.`;
    case "template-unknown": return t`Unknown template "${value}"; using article.`;
    case "citation-locale-missing": return t`Citations have no terms for "${value}"; they use ${other}.`;
    case "annotation-empty": return t`The annotation ${value} has no quotation to embed.`;
    case "annotation-uncited": return t`No source in the library matches ${value}, so the quotation from ${other} is not cited.`;
    case "record-unloaded": return t`${value} is not loaded; it was left out.`;
    case "embed-omitted": return t`The embed ![[${value}]] in ${other} was left out.`;
    case "div-unopened": return t`This ::: closes no fenced div.`;
    case "div-unclosed": return t`This fenced div has no closing :::.`;
    case "pagebreak-nested": return t`A page break cannot be inside a div, list or quotation; it is left out.`;
    case "shortcode-inline": {
      const code = `{{< ${value} >}}`;
      return t`${code} must be on a line of its own.`;
    }
    case "meta-missing": return t`The manuscript has no setting ${value}.`;
    case "bibliography-file-missing": return t`No file in the collection matches the bibliography ${value}.`;
    case "bibliography-unreadable": return t`${value}: ${other}`;
    case "layout-unusable": return t`The extension ${value} has no Typst format Writer can use; using article.`;
    case "layout-partial-missing": return t`The extension ${value} lists ${other}, which is not in the collection; using article.`;
    case "layout-template-error": return t`The layout could not be read: ${value}`;
    case "export-extension-files": return t`The ${value} extension's manifest and template partials are included; copy any other files it needs (filters, fonts) from ${other}.`;
    case "import-include-missing": {
      const code = `{{< include ${other} >}}`;
      return t`${value}: ${code} names no file in the project; it was left as it is.`;
    }
    case "import-chapter-missing": return t`The book lists ${value}, which is not in the project.`;
    case "import-other-documents": return t`Only ${value} was imported as the manuscript; ${other} became records it does not embed.`;
    case "import-book-parts": return t`Writer has no book parts; their chapters were kept in order.`;
    case "import-code-cells": return t`Writer does not run code: code cells show their code, and their output is a placeholder.`;
    case "export-legacy-layout": return t`The .typ layout ${value} is not a Quarto extension; the project uses Quarto's own Typst format.`;
    case "shortcode-unsupported": {
      const code = `{{< ${value} >}}`;
      return t`Writer does not support the ${code} shortcode; it is left out.`;
    }
  }
}
