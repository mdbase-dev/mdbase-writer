// Bibliography files a manuscript names in `bibliography:`, as Pandoc and
// Quarto read them: BibTeX/BibLaTeX (.bib), CSL-JSON (.json) and CSL-YAML
// (.yaml). Their items join the Reader library; on a shared citekey the file
// wins, as it is what Quarto would cite.
import { parse as parseYaml } from "yaml";

import type { CslItem } from "./citeproc.js";

export interface BibliographyResult {
  readonly items: readonly CslItem[];
  /** Why the file, or an entry in it, could not be read. */
  readonly problems: readonly string[];
}

/** Reads a bibliography file by its extension. */
export function parseBibliography(path: string, text: string): BibliographyResult {
  if (/\.json$/i.test(path)) return cslItems(() => JSON.parse(text) as unknown);
  if (/\.ya?ml$/i.test(path)) return cslItems(() => parseYaml(text) as unknown);
  if (/\.(bib|bibtex)$/i.test(path)) return parseBibtex(text);
  return { items: [], problems: [`${path} is not a bibliography Writer can read (.bib, .json or .yaml).`] };
}

function cslItems(read: () => unknown): BibliographyResult {
  let data: unknown;
  try {
    data = read();
  } catch (e) {
    return { items: [], problems: [e instanceof Error ? e.message : String(e)] };
  }
  // CSL-YAML wraps the list in `references:`.
  const list = Array.isArray(data) ? data : data && typeof data === "object" ? (data as Record<string, unknown>)["references"] : undefined;
  if (!Array.isArray(list)) return { items: [], problems: ["The file holds no list of references."] };
  const items: CslItem[] = [];
  const problems: string[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const o = entry as Record<string, unknown>;
    const id = o["id"];
    if (typeof id !== "string" && typeof id !== "number") {
      problems.push("A reference has no id.");
      continue;
    }
    items.push(normalizeCsl({ ...o, id: String(id) }));
  }
  return { items, problems };
}

/** CSL-YAML dates may be written as `issued: 2020-01-15`; CSL wants date-parts. */
function normalizeCsl(item: Record<string, unknown> & { id: string }): CslItem {
  const out: Record<string, unknown> = { ...item };
  for (const key of ["issued", "accessed", "event-date", "original-date", "submitted"]) {
    const v = out[key];
    if (v instanceof Date) out[key] = { "date-parts": [[v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate()]] };
    else if (typeof v === "string" || typeof v === "number") out[key] = cslDate(String(v));
  }
  return out as CslItem;
}

function cslDate(value: string): Record<string, unknown> {
  const m = /^(-?\d{1,4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(value.trim());
  if (!m) return { literal: value };
  return { "date-parts": [[Number(m[1]), ...(m[2] ? [Number(m[2])] : []), ...(m[3] ? [Number(m[3])] : [])]] };
}

// ---------------------------------------------------------------------------
// BibTeX

const MONTHS: Readonly<Record<string, number>> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Entry types, as Pandoc's citeproc maps them. */
const TYPES: Readonly<Record<string, string>> = {
  article: "article-journal",
  book: "book",
  mvbook: "book",
  booklet: "pamphlet",
  inbook: "chapter",
  incollection: "chapter",
  inreference: "entry-encyclopedia",
  inproceedings: "paper-conference",
  conference: "paper-conference",
  proceedings: "book",
  collection: "book",
  manual: "report",
  mastersthesis: "thesis",
  phdthesis: "thesis",
  thesis: "thesis",
  techreport: "report",
  report: "report",
  unpublished: "manuscript",
  online: "webpage",
  electronic: "webpage",
  www: "webpage",
  patent: "patent",
  dataset: "dataset",
  software: "software",
  misc: "document",
};

interface RawEntry {
  type: string;
  key: string;
  fields: Map<string, string>;
}

export function parseBibtex(text: string): BibliographyResult {
  const strings = new Map<string, string>(Object.entries({ jan: "January", feb: "February", mar: "March", apr: "April", may: "May", jun: "June", jul: "July", aug: "August", sep: "September", oct: "October", nov: "November", dec: "December" }));
  const entries: RawEntry[] = [];
  const problems: string[] = [];
  let pos = 0;
  const n = text.length;
  const skipSpace = () => {
    while (pos < n && /\s/.test(text[pos] ?? "")) pos++;
  };
  /** A braced or quoted value, with the delimiters removed (inner braces kept). */
  const delimited = (): string => {
    const open = text[pos];
    if (open === "{") {
      let depth = 0;
      const start = pos + 1;
      for (; pos < n; pos++) {
        const c = text[pos];
        if (c === "\\") {
          pos++;
          continue;
        }
        if (c === "{") depth++;
        else if (c === "}" && --depth === 0) return text.slice(start, pos++);
      }
      throw new Error("an unclosed brace");
    }
    // "…", where braces protect quotes.
    let depth = 0;
    const start = ++pos;
    for (; pos < n; pos++) {
      const c = text[pos];
      if (c === "\\") {
        pos++;
        continue;
      }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === '"' && depth === 0) return text.slice(start, pos++);
    }
    throw new Error("an unclosed quote");
  };
  /** value # value # … */
  const value = (): string => {
    let out = "";
    for (;;) {
      skipSpace();
      const c = text[pos];
      if (c === "{" || c === '"') out += delimited();
      else {
        const m = /^[^\s,#}=)]+/.exec(text.slice(pos, pos + 200));
        if (!m) throw new Error("a missing value");
        pos += m[0].length;
        out += /^\d+$/.test(m[0]) ? m[0] : (strings.get(m[0].toLowerCase()) ?? m[0]);
      }
      skipSpace();
      if (text[pos] !== "#") return out;
      pos++;
    }
  };
  while (pos < n) {
    const at = text.indexOf("@", pos);
    if (at < 0) break;
    pos = at + 1;
    const type = /^[A-Za-z]+/.exec(text.slice(pos, pos + 40))?.[0]?.toLowerCase();
    if (!type) continue;
    pos += type.length;
    skipSpace();
    const open = text[pos];
    if (open !== "{" && open !== "(") continue;
    const close = open === "{" ? "}" : ")";
    pos++;
    try {
      if (type === "comment") {
        pos = at + 1;
        continue;
      }
      if (type === "preamble") {
        value();
        skipSpace();
        if (text[pos] === close) pos++;
        continue;
      }
      if (type === "string") {
        skipSpace();
        const name = /^[^\s=]+/.exec(text.slice(pos))?.[0] ?? "";
        pos += name.length;
        skipSpace();
        if (text[pos] === "=") pos++;
        strings.set(name.toLowerCase(), value());
        skipSpace();
        if (text[pos] === close) pos++;
        continue;
      }
      skipSpace();
      const key = /^[^\s,]+/.exec(text.slice(pos))?.[0] ?? "";
      pos += key.length;
      const fields = new Map<string, string>();
      for (;;) {
        skipSpace();
        if (text[pos] === ",") pos++;
        skipSpace();
        if (text[pos] === close || pos >= n) {
          pos++;
          break;
        }
        const name = /^[^\s=,}]+/.exec(text.slice(pos))?.[0];
        if (!name) throw new Error("a malformed field");
        pos += name.length;
        skipSpace();
        if (text[pos] !== "=") throw new Error(`a field (${name}) without a value`);
        pos++;
        fields.set(name.toLowerCase(), value());
      }
      if (key) entries.push({ type, key, fields });
    } catch (e) {
      problems.push(`Entry at offset ${at}: ${e instanceof Error ? e.message : String(e)}.`);
      // Resume at the next entry.
      pos = at + 1;
    }
  }
  return { items: entries.map(toCsl), problems };
}

function toCsl(entry: RawEntry): CslItem {
  const f = (name: string) => entry.fields.get(name);
  const out: Record<string, unknown> = { id: entry.key, type: TYPES[entry.type] ?? "document" };
  const text = (name: string, ...sources: string[]) => {
    for (const s of sources) {
      const v = f(s);
      if (v !== undefined && v.trim()) {
        out[name] = latexToText(v);
        return;
      }
    }
  };
  const container = ["chapter", "paper-conference", "entry-encyclopedia"].includes(out["type"] as string) ? ["booktitle", "maintitle"] : ["journaltitle", "journal"];
  text("title", "title");
  text("container-title", ...container, ...(out["type"] === "article-journal" ? [] : ["journal", "journaltitle"]));
  text("collection-title", "series");
  text("volume", "volume");
  text("issue", out["type"] === "article-journal" ? "number" : "issue");
  if (out["type"] !== "article-journal") text("number", "number");
  text("edition", "edition");
  text("publisher", "publisher", ...(out["type"] === "thesis" ? ["school", "institution"] : ["institution", "organization", "school"]));
  text("publisher-place", "address", "location");
  text("genre", "type");
  if (!out["genre"] && entry.type === "phdthesis") out["genre"] = "PhD thesis";
  if (!out["genre"] && entry.type === "mastersthesis") out["genre"] = "Master’s thesis";
  text("chapter-number", "chapter");
  text("abstract", "abstract");
  text("note", "note", "addendum");
  text("language", "langid", "language");
  text("title-short", "shorttitle");
  text("event-title", "eventtitle");
  text("medium", "howpublished");
  const pages = f("pages");
  if (pages) out["page"] = latexToText(pages).replace(/\s*-{1,3}\s*|\s*–\s*/g, "–");
  for (const [csl, bib] of [["DOI", "doi"], ["URL", "url"], ["ISBN", "isbn"], ["ISSN", "issn"]] as const) {
    const v = f(bib);
    if (v) out[csl] = v.replace(/[{}]/g, "").trim();
  }
  for (const [csl, bib] of [["author", "author"], ["editor", "editor"], ["translator", "translator"]] as const) {
    const v = f(bib);
    if (v) out[csl] = names(v);
  }
  const issued = bibDate(f("date"), f("year"), f("month"));
  if (issued) out["issued"] = issued;
  const accessed = bibDate(f("urldate"), undefined, undefined);
  if (accessed) out["accessed"] = accessed;
  return out as CslItem;
}

function bibDate(date: string | undefined, year: string | undefined, month: string | undefined): Record<string, unknown> | undefined {
  if (date) return cslDate(date.split("/")[0] ?? date);
  if (!year) return undefined;
  const y = Number.parseInt(latexToText(year), 10);
  if (!Number.isFinite(y)) return { literal: latexToText(year) };
  const m = month ? (MONTHS[month.trim().slice(0, 3).toLowerCase()] ?? Number.parseInt(month, 10)) : undefined;
  return { "date-parts": [[y, ...(m && m >= 1 && m <= 12 ? [m] : [])]] };
}

/** Splits "A and B" at top-level `and`s and reads each name. */
function names(value: string): Record<string, string>[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (depth === 0 && /\s/.test(c ?? "") && /^\s+and\s+/i.test(value.slice(i))) {
      parts.push(value.slice(start, i));
      i += (/^\s+and\s+/i.exec(value.slice(i))?.[0].length ?? 1) - 1;
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean).map(name);
}

/** A name part: case protection means nothing in a name, so its braces just go. */
const nameText = (s: string) => latexToText(s).replace(/<span class="nocase">([\s\S]*?)<\/span>/g, "$1");

function name(raw: string): Record<string, string> {
  // {World Health Organization}: an institution, kept whole.
  if (/^\{[^{}]*\}$/.test(raw)) return { literal: nameText(raw) };
  const commas = splitTopLevel(raw, ",").map((s) => s.trim());
  if (commas.length >= 2) {
    // von Last, Jr, First  |  von Last, First
    const [last = "", second = "", third] = commas;
    const { particle, family } = splitParticle(last);
    const given = third !== undefined ? third : second;
    return {
      family: nameText(family),
      ...(given ? { given: nameText(given) } : {}),
      ...(particle ? { "non-dropping-particle": nameText(particle) } : {}),
      ...(third !== undefined && second ? { suffix: nameText(second) } : {}),
    };
  }
  // First von Last: the particle is the run of lowercase words before the last name.
  const words = splitTopLevel(raw, " ").filter(Boolean);
  if (words.length === 1) return { family: nameText(words[0] ?? "") };
  let vonStart = words.findIndex((w, i) => i < words.length - 1 && /^[a-z]/.test(w));
  if (vonStart < 0) vonStart = words.length - 1;
  let vonEnd = vonStart;
  while (vonEnd < words.length - 1 && /^[a-z]/.test(words[vonEnd] ?? "")) vonEnd++;
  const given = words.slice(0, vonStart).join(" ");
  const particle = words.slice(vonStart, vonEnd).join(" ");
  const family = words.slice(vonEnd).join(" ");
  return {
    family: nameText(family),
    ...(given ? { given: nameText(given) } : {}),
    ...(particle ? { "non-dropping-particle": nameText(particle) } : {}),
  };
}

function splitParticle(last: string): { particle: string; family: string } {
  const words = splitTopLevel(last, " ").filter(Boolean);
  let i = 0;
  while (i < words.length - 1 && /^[a-z]/.test(words[i] ?? "")) i++;
  return { particle: words.slice(0, i).join(" "), family: words.slice(i).join(" ") };
}

function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === sep && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

const ACCENTS: Readonly<Record<string, string>> = {
  "'": "́", "`": "̀", "^": "̂", '"': "̈", "~": "̃", "=": "̄", ".": "̇",
  u: "̆", v: "̌", H: "̋", c: "̧", k: "̨", r: "̊", b: "̱", d: "̣",
};
const SYMBOLS: Readonly<Record<string, string>> = {
  ss: "ß", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", o: "ø", O: "Ø", l: "ł", L: "Ł", aa: "å", AA: "Å", i: "ı", j: "ȷ",
  textendash: "–", textemdash: "—", textquoteleft: "‘", textquoteright: "’", textquotedblleft: "“", textquotedblright: "”",
  dots: "…", ldots: "…", textellipsis: "…", S: "§", P: "¶", copyright: "©", textregistered: "®", texttrademark: "™", pounds: "£", euro: "€",
};
const FORMATTING: Readonly<Record<string, [string, string]>> = {
  emph: ["<i>", "</i>"], textit: ["<i>", "</i>"], textsl: ["<i>", "</i>"], textbf: ["<b>", "</b>"],
  textsc: ['<span style="font-variant:small-caps;">', "</span>"], textsuperscript: ["<sup>", "</sup>"], textsubscript: ["<sub>", "</sub>"],
  textup: ["", ""], textnormal: ["", ""], textrm: ["", ""], texttt: ["", ""], mbox: ["", ""], url: ["", ""], enquote: ["“", "”"],
};

/** LaTeX in a BibTeX field → text (with CSL's rich-text tags for emphasis); braces that protect case become nocase spans. */
export function latexToText(s: string): string {
  let out = s;
  // Accents: \'{e}, \'e, {\'e}, \c{c}, \v s
  out = out.replace(/\{?\\(['`^"~=.])\s*\{?([A-Za-z]|\\[ij])\}?\}?/g, (_m, a: string, c: string) => `${c === "\\i" ? "i" : c === "\\j" ? "j" : c}${ACCENTS[a] ?? ""}`.normalize("NFC"));
  out = out.replace(/\{?\\([uvHckrbd])\s*\{([A-Za-z]|\\[ij])\}\}?|\{?\\([uvHckrbd]) ([A-Za-z])\}?/g, (_m, a1?: string, c1?: string, a2?: string, c2?: string) => {
    const a = a1 ?? a2 ?? "";
    const c = (c1 ?? c2 ?? "").replace(/^\\/, "");
    return `${c}${ACCENTS[a] ?? ""}`.normalize("NFC");
  });
  for (let i = 0; i < 4; i++) {
    out = out.replace(/\\([A-Za-z]+)\s*\{([^{}]*)\}/g, (m, cmd: string, body: string) => {
      const f = FORMATTING[cmd];
      return f ? `${f[0]}${body}${f[1]}` : m;
    });
  }
  out = out.replace(/\{?\\([A-Za-z]+)\}?(?![A-Za-z])\s?/g, (m, cmd: string) => SYMBOLS[cmd] ?? m);
  out = out.replace(/\\([&%$#_{}])/g, "$1").replace(/---/g, "—").replace(/--/g, "–").replace(/~/g, " ");
  out = out.replace(/``/g, "“").replace(/''/g, "”");
  // Braces that protect capitals from case changes.
  out = out.replace(/\{([^{}]*)\}/g, (_m, inner: string) => (/\p{Lu}/u.test(inner) ? `<span class="nocase">${inner}</span>` : inner));
  return out.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

/** The library with the items of a manuscript's bibliography files over it (files not loaded are skipped). */
export function withBibliographies(library: ReadonlyMap<string, CslItem>, files: readonly string[], texts: ReadonlyMap<string, string> | undefined): ReadonlyMap<string, CslItem> {
  if (!files.length) return library;
  const merged = new Map(library);
  for (const path of files) {
    const text = texts?.get(path);
    if (text === undefined) continue;
    for (const item of parseBibliography(path, text).items) merged.set(item.id, item);
  }
  return merged;
}
