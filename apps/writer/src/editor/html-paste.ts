import { syntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";

const blocks = new Set(["P", "DIV", "SECTION", "ARTICLE", "LI", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"]);

function literal(text: string) {
  return text.replace(/[\\`*_\[\]<>]/g, "\\$&");
}

function emphasis(text: string, marker: string) {
  return text.replace(/^(\s*)([\s\S]*?\S)(\s*)$/, (_, before, content, after) => before + marker + content + marker + after);
}

/** Convert the inline formatting Writer supports. The template is never mounted. */
export function markdownFromClipboard(html: string): string | null {
  if (!html) return null;
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  for (const ignored of fragment.querySelectorAll("script,style,template,noscript,iframe,object,svg,head,title,[hidden]")) ignored.remove();
  // For preformatted and tabular fragments the clipboard's plain text preserves
  // spacing and cell boundaries that an inline-only converter cannot recover.
  if (fragment.querySelector("pre,table")) return null;
  let formatted = false;

  function render(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return literal((node.textContent ?? "").replace(/[\t\r\n ]+/g, " "));
    if (!(node instanceof HTMLElement)) return "";
    if (node.tagName === "BR") return "\n";
    if (node.tagName === "IMG") return literal(node.getAttribute("alt") ?? "");
    const text = Array.from(node.childNodes, render).join("");
    if (node.tagName === "A") {
      const href = node.getAttribute("href")?.trim();
      if (!href || !text.trim()) return text;
      formatted = true;
      if (/[\u0000-\u001f\u007f]/.test(href)) return text;
      try {
        const url = new URL(href, "https://example.invalid/");
        if (!["https:", "http:", "mailto:"].includes(url.protocol)) return text;
      } catch { return text; }
      const destination = href.replace(/[\s<>]/gu, encodeURIComponent).replace(/[()\\]/g, "\\$&");
      return `[${text}](${destination})`;
    }
    const weight = node.style.fontWeight;
    const bold = weight ? /^(bold|[6-9]00)$/i.test(weight) : node.matches("b,strong");
    const italic = node.style.fontStyle ? node.style.fontStyle === "italic" : node.matches("i,em");
    const mark = (bold ? "**" : "") + (italic ? "*" : "");
    if (mark && text.trim()) formatted = true;
    const inline = mark ? emphasis(text, mark) : text;
    return blocks.has(node.tagName) ? "\n\n" + inline + "\n\n" : inline;
  }

  const markdown = Array.from(fragment.childNodes, render).join("").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
  return formatted ? markdown : null;
}

/** The image handler gets the first chance to process clipboard files. */
export const htmlPaste = EditorView.domEventHandlers({
  paste(event, view) {
    const html = event.clipboardData?.getData("text/html");
    if (view.state.readOnly || !html) return false;
    const tree = syntaxTree(view.state);
    for (const range of view.state.selection.ranges) {
      const cursor = tree.resolveInner(range.head, -1).cursor();
      do {
        if (["InlineCode", "FencedCode", "CodeBlock", "Table"].includes(cursor.name)) return false;
      } while (cursor.parent());
    }
    const markdown = markdownFromClipboard(html);
    if (markdown === null) return false;
    view.dispatch(view.state.replaceSelection(markdown), { userEvent: "input.paste", scrollIntoView: true });
    return true;
  },
});
