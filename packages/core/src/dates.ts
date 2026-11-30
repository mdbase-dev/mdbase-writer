// Quarto's `date` and `date-format`: keyword dates (`today`, `now`,
// `last-modified`), the named formats (full, long, medium, short, iso) and
// custom day.js-style patterns such as "D MMMM YYYY".

const KEYWORDS = new Set(["today", "now", "last-modified"]);

/** A date value as written in frontmatter: a YAML date, a year, an ISO string or a keyword. */
export function parseDate(value: unknown, now: Date = new Date()): { date?: Date; text?: string } {
  if (value instanceof Date) return { date: value };
  if (typeof value === "number") return { text: String(value) };
  if (typeof value !== "string" || !value.trim()) return {};
  const text = value.trim();
  if (KEYWORDS.has(text)) return { date: new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) };
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return { date: new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))), text };
  return { text };
}

const NAMED: Readonly<Record<string, Intl.DateTimeFormatOptions["dateStyle"]>> = { full: "full", long: "long", medium: "medium", short: "short" };

/**
 * A date for display. Without a format, keyword dates and YAML dates are ISO
 * and anything else is kept as written, as Quarto does.
 */
export function formatDate(value: unknown, format: unknown, lang: string, now?: Date): string | undefined {
  const { date, text } = parseDate(value, now);
  if (!date) return text;
  const f = typeof format === "string" ? format.trim() : "";
  if (!f || f === "iso") return date.toISOString().slice(0, 10);
  const named = NAMED[f];
  const locale = safeLocale(lang);
  if (named) return new Intl.DateTimeFormat(locale, { dateStyle: named, timeZone: "UTC" }).format(date);
  return pattern(date, f, locale);
}

function safeLocale(lang: string): string {
  try {
    return Intl.getCanonicalLocales(lang.replace(/_/g, "-"))[0] ?? "en-US";
  } catch {
    return "en-US";
  }
}

const part = (date: Date, locale: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(date);

/** day.js tokens; text in [brackets] is literal. */
function pattern(date: Date, format: string, locale: string): string {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + 1;
  const d = date.getUTCDate();
  const tokens: Record<string, () => string> = {
    YYYY: () => String(y).padStart(4, "0"),
    YY: () => String(y).slice(-2),
    MMMM: () => part(date, locale, { month: "long" }),
    MMM: () => part(date, locale, { month: "short" }),
    MM: () => String(m).padStart(2, "0"),
    M: () => String(m),
    DD: () => String(d).padStart(2, "0"),
    D: () => String(d),
    dddd: () => part(date, locale, { weekday: "long" }),
    ddd: () => part(date, locale, { weekday: "short" }),
    dd: () => part(date, locale, { weekday: "narrow" }),
    d: () => String(date.getUTCDay()),
  };
  return format.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|dd|d/g, (token, literal: string | undefined) => (literal !== undefined ? literal : (tokens[token]?.() ?? token)));
}
