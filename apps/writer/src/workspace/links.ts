// Where the links in an open manuscript lead, as the collection answers
// (Connect's resolveLinks, spec 08). Writer resolves nothing itself: it asks
// about each link as written, in batches, and keeps the answers until the
// collection changes. Two answers are Writer's own, both about files and both
// matching mdbase Editor: a wikilink naming a file by a name unique in the
// collection (`![[plot.png]]`), and an image destination that earlier Writer
// versions wrote from the collection root without the leading `/`.
import { LinkLookup, type LinkTarget } from "@mdbase-writer/core/links";
import type { PathIndex } from "@mdbase-writer/core/records";
import type { Result } from "../backend/types.js";

export type ResolveLinks = (from: string, occurrences: readonly string[]) => Promise<Result<(LinkTarget | null)[]>>;
type Answers = Map<string, Map<string, LinkTarget | null>>;

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

/** A wikilink naming a file by its name alone: the collection matches only records by name. */
function fileName(occurrence: string): string | undefined {
  const target = /^\[\[([^\]]*)\]\]$/.exec(occurrence)?.[1]?.trim();
  return target && !target.includes("/") && !target.startsWith(".") && !SCHEME.test(target) ? target : undefined;
}

/** A Markdown destination read from the record's folder, asked again from the collection root. */
function rooted(occurrence: string): string | undefined {
  const destination = /^\[\]\((<[^>]*>|[^)\s]*)\)$/.exec(occurrence)?.[1];
  if (!destination) return undefined;
  const angled = destination.startsWith("<");
  const target = angled ? destination.slice(1, -1) : destination;
  if (!target || /^\.{0,2}\//.test(target) || SCHEME.test(target)) return undefined;
  return angled ? `[](</${target}>)` : `[](/${target})`;
}

export class CollectionLinks {
  private answers: Answers = new Map();
  /** Links being asked about, by the record they are written in. */
  private readonly asking = new Map<string, Set<string>>();
  /** Increases when the collection changes; answers asked about before are dropped. */
  private generation = 0;
  /** Why the collection could not answer, until it next does. */
  problem: { readonly message: string; readonly details?: string } | undefined;

  constructor(
    private readonly resolve: ResolveLinks,
    private readonly files: () => PathIndex,
    /** Called with the answers that changed, and whether they replace all earlier ones. */
    private readonly answered: (changed: readonly [string, string, LinkTarget | null][], reset: boolean) => void,
  ) {}

  /** The answers so far; replaced (never changed) when new ones arrive. */
  get current(): ReadonlyMap<string, ReadonlyMap<string, LinkTarget | null>> {
    return this.answers;
  }

  /** A lookup over the answers so far; ask about its `pending` links afterwards. */
  lookup(): LinkLookup {
    return new LinkLookup(this.answers);
  }

  /** The answer for a link, or undefined while the collection has not given one (it is then asked). */
  target(from: string, occurrence: string): LinkTarget | null | undefined {
    const answer = this.answers.get(from)?.get(occurrence);
    if (answer === undefined) void this.ask([[from, [occurrence]]]);
    return answer;
  }

  /** Asks about links not answered or being asked about yet; settles once they are answered. */
  async ask(links: Iterable<readonly [string, Iterable<string>]>): Promise<void> {
    const wanted = new Map<string, Set<string>>();
    for (const [from, occurrences] of links) {
      for (const occurrence of occurrences) {
        if (this.answers.get(from)?.has(occurrence) || this.asking.get(from)?.has(occurrence)) continue;
        let set = wanted.get(from);
        if (!set) wanted.set(from, set = new Set());
        set.add(occurrence);
      }
    }
    if (!wanted.size) return this.settled();
    await this.answer(wanted, false);
  }

  /** The collection changed: asks again about every link, replacing every answer. */
  async refresh(): Promise<void> {
    const links = new Map<string, Set<string>>();
    for (const source of [this.answers, this.asking]) {
      for (const [from, occurrences] of source) {
        const set = links.get(from) ?? new Set<string>();
        for (const occurrence of occurrences.keys()) set.add(occurrence);
        links.set(from, set);
      }
    }
    this.generation++;
    this.asking.clear();
    if (!links.size) {
      this.answers = new Map();
      this.answered([], true);
      return;
    }
    await this.answer(links, true);
  }

  private waits = new Set<Promise<void>>();
  /** Settles once every question asked so far has its answer. */
  private async settled(): Promise<void> {
    while (this.waits.size) await Promise.all([...this.waits]);
  }

  private answer(links: Map<string, Set<string>>, reset: boolean): Promise<void> {
    const generation = this.generation;
    for (const [from, occurrences] of links) {
      const asking = this.asking.get(from) ?? new Set<string>();
      for (const occurrence of occurrences) asking.add(occurrence);
      this.asking.set(from, asking);
    }
    const work = this.askCollection(links).then((found) => {
      if (generation !== this.generation) return;
      for (const [from, occurrences] of links) {
        const asking = this.asking.get(from);
        for (const occurrence of occurrences) asking?.delete(occurrence);
        if (asking && !asking.size) this.asking.delete(from);
      }
      const next: Answers = reset ? new Map() : new Map(this.answers);
      const changed: [string, string, LinkTarget | null][] = [];
      for (const [from, answers] of found) {
        const record = new Map(reset ? [] : next.get(from) ?? []);
        for (const [occurrence, target] of answers) {
          record.set(occurrence, target);
          changed.push([from, occurrence, target]);
        }
        next.set(from, record);
      }
      this.answers = next;
      this.answered(changed, reset);
    });
    const tracked = work.finally(() => this.waits.delete(tracked));
    this.waits.add(tracked);
    return tracked;
  }

  /**
   * Asks the collection, once per folder: where a link leads depends only on
   * the folder it is written in (spec 08). A link it could not answer has a
   * null answer, and `problem` says why.
   */
  private async askCollection(links: Map<string, Set<string>>): Promise<Answers> {
    const byFolder = new Map<string, { from: string; occurrences: Set<string>; records: string[] }>();
    for (const [from, occurrences] of links) {
      const folder = folderOf(from);
      const group = byFolder.get(folder) ?? { from, occurrences: new Set<string>(), records: [] };
      for (const occurrence of occurrences) group.occurrences.add(occurrence);
      group.records.push(from);
      byFolder.set(folder, group);
    }
    let problem: CollectionLinks["problem"];
    const found: Answers = new Map();
    await Promise.all([...byFolder.values()].map(async (group) => {
      const asked = [...group.occurrences];
      const answers = new Map<string, LinkTarget | null>(asked.map((occurrence) => [occurrence, null]));
      const result = await this.resolve(group.from, asked);
      if (!result.ok) problem = { message: result.message, ...(result.details ? { details: result.details } : {}) };
      else {
        asked.forEach((occurrence, index) => answers.set(occurrence, result.value[index] ?? null));
        // Earlier Writer versions wrote image destinations from the collection root.
        const legacy = asked.flatMap((occurrence) => {
          const again = answers.get(occurrence) ? undefined : rooted(occurrence);
          return again ? [{ occurrence, again }] : [];
        });
        if (legacy.length) {
          const retry = await this.resolve(group.from, legacy.map(({ again }) => again));
          if (retry.ok) legacy.forEach(({ occurrence }, index) => {
            const target = retry.value[index];
            if (target?.kind === "file") answers.set(occurrence, { ...target, fromRoot: true });
          });
        }
        for (const occurrence of asked) {
          const name = answers.get(occurrence) ? undefined : fileName(occurrence);
          const path = name ? this.files().uniqueBasename(name.normalize("NFC").toLowerCase()) : null;
          if (path) answers.set(occurrence, { kind: "file", path });
        }
      }
      for (const from of group.records) {
        const own = new Map<string, LinkTarget | null>();
        for (const occurrence of links.get(from) ?? []) own.set(occurrence, answers.get(occurrence) ?? null);
        found.set(from, own);
      }
    }));
    this.problem = problem;
    return found;
  }
}
