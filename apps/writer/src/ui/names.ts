import { t } from "@lingui/core/macro";
// Names people read for the settings' stored values.
import { STYLES } from "@mdbase-writer/core/styles";
import { formatDate, formatRelative } from "../i18n/presentation.js";

/** A bundled layout's name, or a collection template's file name. */
export function templateName(template: string): string {
  switch (template) {
    case "article": return t`Article`;
    case "thesis": return t`Thesis or book`;
    case "report": return t({ message: "Report", context: "layout name" });
    case "preprint": return t`Preprint`;
    case "apa": return t`APA paper`;
    case "ieee": return t`IEEE paper`;
    case "acm": return t`ACM paper`;
    case "lncs": return t`Springer LNCS paper`;
    case "springer-nature": return t`Springer Nature article`;
    default: return template.split("/").pop() ?? template;
  }
}

/** What a bundled layout looks like, in a few words, under its name in the gallery. */
export function layoutDescription(template: string): string {
  switch (template) {
    case "article": return t`One column, with notes or references`;
    case "thesis": return t`Title page, contents and chapters`;
    case "report": return t`Title page, contents and running heads`;
    case "preprint": return t`In the style of a LaTeX preprint on arXiv`;
    case "apa": return t`APA 7th edition, double-spaced`;
    case "ieee": return t`Two columns, for IEEE conferences`;
    case "acm": return t`Two columns, in ACM’s conference format`;
    case "lncs": return t`For Springer’s Lecture Notes in Computer Science`;
    case "springer-nature": return t`For Springer Nature journals`;
    default: return "";
  }
}

/** A bundled citation style's title, or a collection style's file name. */
export function styleName(style: string): string {
  switch (style) {
    case "chicago-notes-bibliography": return t`Chicago (notes and bibliography)`;
    case "chicago-author-date": return t`Chicago (author-date)`;
    case "apa": return t`APA 7th edition`;
    case "modern-language-association": return t`MLA 9th edition`;
    case "springer-basic-brackets": return t`Springer (numeric)`;
    default: return STYLES.find((s) => s.id === style)?.title ?? style.split("/").pop() ?? style;
  }
}

/** When something was last edited, as people say it ("3 days ago"; a date after a week). */
export function relativeTime(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.round((now - then) / 60_000);
  if (minutes < 1) return formatRelative(0, "second");
  if (minutes < 60) return formatRelative(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return formatRelative(-hours, "hour");
  const days = Math.round(hours / 24);
  if (days < 7) return formatRelative(-days, "day");
  return formatDate(then, { day: "numeric", month: "short", year: new Date(then).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

/** A note's name from its path, as a title would read ("drafts/on-inoperativity.md" → "On inoperativity"). */
export function noteName(path: string): string {
  const base = (path.split("/").pop() ?? path).replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : path;
}

/** Record modification time, newest first; unknown times last. Paths break ties
 * independently of titles, locale and discovery/sync arrival order. */
export function byRecentlyEdited<T extends { readonly path: string; readonly modified?: string }>(list: readonly T[]): T[] {
  const dated = list.map(record => {
    const time = Date.parse(record.modified ?? "");
    return {record, time: Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time};
  });
  dated.sort((a, b) => {
    if (a.time !== b.time) return b.time - a.time;
    return a.record.path < b.record.path ? -1 : a.record.path > b.record.path ? 1 : 0;
  });
  return dated.map(({record}) => record);
}
