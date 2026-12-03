// Export walks block structure for headings, captions and embeds. The only
// inline nodes it reads are images, wikilinks, and protected code/math spans.
import { markdownParser } from "./markdown.js";

export const hasExpandableLink = (text: string) => text.includes("![") || text.includes("[[");

export const exportMarkdownParser = markdownParser.configure({
  parseInline: [{
    name: "SkipExportProse",
    before: "Escape",
    parse(context, _next, pos) {
      if (pos === context.offset && !hasExpandableLink(context.text) && !context.text.includes("[^") && !/[`$]/.test(context.text)) {
        return context.end;
      }
      return -1;
    },
  }],
});
