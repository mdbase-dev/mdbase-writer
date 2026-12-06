/**
 * Which Word styles a Word export uses. Article and thesis have reference
 * documents of their own (public/docx, from scripts/reference-docx.mjs); every
 * other bundled layout is a PDF format, and Word falls back to the article
 * styles, as it does for a custom Typst layout.
 */
export type WordStyles = "own" | "article" | "custom";

const OWN_WORD_STYLES: ReadonlySet<string> = new Set(["article", "thesis"]);

export function wordStyles(meta: { readonly template: string; readonly customTemplate: boolean }): WordStyles {
  if (meta.customTemplate) return "custom";
  return OWN_WORD_STYLES.has(meta.template) ? "own" : "article";
}
