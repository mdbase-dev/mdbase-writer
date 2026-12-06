// Where links lead is the collection's answer, never Writer's: Connect
// resolves each link as written (spec chapter 08, `resolveLinks`), and Writer
// looks the answers up here. Typesetting and export run synchronously (in the
// compile worker, too), so they read answers already given and report the
// links still to ask about.

/** What a link names, as the collection resolved it. */
export interface LinkTarget {
  readonly kind: "record" | "file";
  readonly path: string;
  /**
   * Found only when read from the collection root: an image destination that
   * earlier Writer versions wrote without the leading `/`. Writer still shows
   * it, and asks for the `/`, since other apps read it from the record's folder.
   */
  readonly fromRoot?: true;
}

/**
 * The collection's answers: by the record a link is written in, then the link
 * as asked (see {@link linkOccurrence}). A null answer: the link names nothing.
 */
export interface LinkAnswers {
  get(from: string): { get(occurrence: string): LinkTarget | null | undefined; has(occurrence: string): boolean } | undefined;
}

/**
 * The link occurrence Writer asks the collection about, for a target it read:
 * a wikilink (`![[target]]`, `[[target]]`), or a Markdown destination
 * (`![alt](target)`). Bare paths in fields and Quarto's `{{< include >}}`
 * resolve as Markdown destinations do: from the containing record's folder, or
 * from the collection root after a `/`. Embedding does not change where a
 * link leads, so every occurrence is asked as a plain link.
 */
export function linkOccurrence(target: string, wikilink: boolean): string {
  if (wikilink) return `[[${target}]]`;
  // A destination with a space or parenthesis is written in angle brackets,
  // which keep it exactly as written.
  return /[\s()]/.test(target) ? `[](<${target}>)` : `[](${target})`;
}

/** A field value that links to a record: a wikilink as written, else a bare path. */
export function fieldLinkOccurrence(value: string): string {
  const trimmed = value.trim();
  const wikilink = /^\[\[([^\]]+)\]\]$/.exec(trimmed)?.[1];
  if (wikilink !== undefined) return linkOccurrence(wikilink.split("|")[0]!.split("#")[0]!.trim(), true);
  const markdown = /^\[[^\]]*\]\((<[^>]*>|[^)\s]*)\)$/.exec(trimmed)?.[1];
  if (markdown !== undefined) return linkOccurrence(markdown.replace(/^<|>$/g, "").split("#")[0]!, false);
  return linkOccurrence(trimmed.split("#")[0]!, false);
}

/**
 * Looks links up in the collection's answers, remembering the ones it has
 * not answered yet so the caller can ask and try again.
 */
export class LinkLookup {
  private readonly unanswered = new Map<string, Set<string>>();

  constructor(private readonly answers: LinkAnswers) {}

  /** The record or file a link leads to; null when it names nothing, or is not answered yet. */
  target(from: string, occurrence: string): LinkTarget | null {
    const answer = this.answers.get(from)?.get(occurrence);
    if (answer !== undefined) return answer;
    let asked = this.unanswered.get(from);
    if (!asked) this.unanswered.set(from, asked = new Set());
    asked.add(occurrence);
    return null;
  }

  /** The record a link leads to (not a file), or null. */
  record(from: string, occurrence: string): string | null {
    const target = this.target(from, occurrence);
    return target?.kind === "record" ? target.path : null;
  }

  /** The file a link leads to (not a record), or null. */
  file(from: string, occurrence: string): string | null {
    const target = this.target(from, occurrence);
    return target?.kind === "file" ? target.path : null;
  }

  /** Whether the collection has answered this link (a null answer included). */
  answered(from: string, occurrence: string): boolean {
    return this.answers.get(from)?.has(occurrence) ?? false;
  }

  /** Links looked up without an answer, by the record they are written in. */
  get pending(): ReadonlyMap<string, ReadonlySet<string>> {
    return this.unanswered;
  }
}

/** Answers as plain entries, for posting to the compile worker. */
export function answerEntries(answers: ReadonlyMap<string, ReadonlyMap<string, LinkTarget | null>>): [string, string, LinkTarget | null][] {
  const entries: [string, string, LinkTarget | null][] = [];
  for (const [from, links] of answers) for (const [occurrence, target] of links) entries.push([from, occurrence, target]);
  return entries;
}

/** Answers from plain entries. */
export function answersFrom(entries: Iterable<readonly [string, string, LinkTarget | null]>): Map<string, Map<string, LinkTarget | null>> {
  const answers = new Map<string, Map<string, LinkTarget | null>>();
  for (const [from, occurrence, target] of entries) {
    let links = answers.get(from);
    if (!links) answers.set(from, links = new Map());
    links.set(occurrence, target);
  }
  return answers;
}
