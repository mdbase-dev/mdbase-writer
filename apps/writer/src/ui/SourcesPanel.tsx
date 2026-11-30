import { Trans, Plural } from "@lingui/react/macro";
import { literal } from "../i18n/literal.js";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
// Citing from what you have read: the sources this manuscript cites, then the
// rest of the Reader library, which can be narrowed to the sources you have
// highlighted; search by author, title, year or key, and in the highlights
// themselves. Cite a source at the cursor (with a page if you like), step
// through where it is cited, or insert a quotation you highlighted in Reader
// with its citation and page already filled in (a long one is embedded, so it
// follows Reader). A highlight already quoted in the manuscript says where.
import { citationFor, inlineQuotation, isInlineQuote } from "@mdbase-writer/core/annotations";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import type { LibraryEntry, ReadProblem, Result, SourceAnnotation } from "../backend/types.js";
import { indexProblem } from "../backend/index-problem.js";
import { TechnicalDetails } from "./TechnicalDetails.js";
import { authorYear, searchLibrary, sortedLibrary } from "../editor/library-search.js";
import { queryWords, searchHighlights, snippet, sourceImprint, sourceNames } from "./highlights.js";
import { readerSourceHref } from "../apps.js";
import { useRowWindow } from "./paging.js";
import { ChevronLeft, ChevronRight, ExternalIcon, SearchIcon } from "./icons.js";

/** Where a source is cited: a place in the text, named by its section. */
export interface CitationSite {
  readonly record: string;
  readonly offset: number;
  readonly name: string;
}

/** A query this long also searches the text of highlights, once typing has paused this long. */
const HIGHLIGHT_SEARCH_FROM = 3;
const HIGHLIGHT_SEARCH_AFTER_MS = 700;

/** Highlights listed for one search. */
const HIGHLIGHT_HITS = 60;

/** The text of a highlight to show for a search: its quotation, unless only its note holds the words. */
function matched(annotation: SourceAnnotation, words: readonly string[]): string {
  const quote = annotation.quote ?? "";
  if (!quote) return annotation.note;
  if (!annotation.note) return quote;
  const inQuote = queryWords(quote).join(" ");
  return words.some((word) => inQuote.includes(word)) ? quote : annotation.note;
}

/** Library sources listed before "Show all". */
const LIBRARY_PREVIEW = 20;

export { citationFor };

/** The citation for a locator the writer typed: a bare number or range is a page ("12" → "p. 12"). */
export function citationAt(key: string, typed: string): string {
  const locator = typed.trim();
  if (!locator) return `[@${key}]`;
  return `[@${key}, ${/^\d/.test(locator) ? `p. ${locator}` : locator}]`;
}

/**
 * Markdown for a quotation from an annotation: a short one inline in
 * quotation marks; a long one (a block quote, as most styles ask) embedded,
 * so it is quoted and cited from the annotation as it stands.
 */
export function quotationFor(key: string, annotation: Pick<SourceAnnotation, "path" | "quote" | "locator">): string {
  if (isInlineQuote(annotation.quote ?? "")) return inlineQuotation(key, annotation);
  return `\n\n![[${annotation.path.replace(/\.md$/i, "")}]]\n\n`;
}

/** A request to show one source (from the editor), or to search (for a passage, or afresh); a new nonce repeats it. */
export interface SourcesRequest {
  readonly key?: string;
  readonly query?: string;
  readonly nonce: number;
}

export const SourcesPanel = memo(function SourcesPanel({
  shown = true,
  loadCounts,
  quotedAt,
  annotationHref,
  annotationsUnread = false,
  savedQuery,
  library,
  cited,
  atCursor,
  loadAnnotations,
  onInsert,
  onStepCitation,
  sourceHref,
  canInsert,
  request,
  annotationVersion = 0,
  loading = false,
  unavailable = false,
  notSetUp = false,
  annotationsNotSetUp = false,
  sitesFor,
  onJump,
}: {
  /** Whether the panel is on screen: highlight counts are read once it is. */
  shown?: boolean;
  /** How many highlights each source has, by the source's path. */
  loadCounts?(): Promise<Result<ReadonlyMap<string, number>>>;
  /** Where the manuscript already quotes a highlight, if it does. */
  quotedAt?(annotation: SourceAnnotation): CitationSite | null;
  /** Where a highlight opens in Reader, when it can. */
  annotationHref?(entry: LibraryEntry, annotation: SourceAnnotation): string | undefined;
  /** The collection's highlights are in a version of Reader's format this Writer does not read. */
  annotationsUnread?: boolean;
  savedQuery?: { current: string };
  /** Where a source is cited, by section, for an expanded row. */
  sitesFor?(key: string): readonly CitationSite[];
  onJump?(record: string, offset: number): void;
  annotationsNotSetUp?: boolean;
  unavailable?: boolean;
  notSetUp?: boolean;
  annotationVersion?: number;
  loading?: boolean;
  library: readonly LibraryEntry[];
  /** How often the manuscript cites each source, in the order of first citation. */
  cited: ReadonlyMap<string, number>;
  /** The source cited under the editor's cursor. */
  atCursor?: string | null;
  loadAnnotations(path: string): Promise<Result<SourceAnnotation[]>>;
  onInsert(text: string): void;
  /** Moves the editor to the next (1) or previous (-1) citation of a source. */
  onStepCitation(key: string, direction: 1 | -1): void;
  /** Where the source opens in Reader, when it can. */
  sourceHref?(entry: LibraryEntry): string | undefined;
  canInsert: boolean;
  request?: SourcesRequest | null;
}) {
  useLingui();
  const [query, updateQuery] = useState(() => savedQuery?.current ?? "");
  function setQuery(value: string) {
    if (savedQuery) savedQuery.current = value;
    updateQuery(value);
  }
  const [open, setOpen] = useState<string | null>(null);
  /** The highlight a search hit asked to see, in the source it opened. */
  const [found, setFound] = useState<string | null>(null);
  const [onlyHighlighted, setOnlyHighlighted] = useState(false);
  const libraryWindow = useRowWindow(LIBRARY_PREVIEW);
  const citedWindow = useRowWindow();
  const [highlights, setHighlights] = useState<{ path: string; version: number; value?: SourceAnnotation[]; problem?: ReadProblem } | null>(null);
  const [retry, setRetry] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const locators = useRef(new Map<string, string>());

  const byKey = useMemo(() => new Map(library.map((e) => [e.key, e])), [library]);
  const inManuscript = useMemo(() => [...cited.keys()].map((k) => byKey.get(k)).filter((e): e is LibraryEntry => Boolean(e)), [cited, byKey]);
  const sorted = useMemo(() => sortedLibrary(library), [library]);
  const uncited = useMemo(() => sorted.filter((e) => !cited.has(e.key)), [sorted, cited]);
  const counts = useHighlightCounts(loadCounts, annotationVersion, shown && !annotationsNotSetUp);
  const highlighted = useMemo(() => (counts ? uncited.filter((e) => counts.has(e.path)) : []), [uncited, counts]);
  // The filter is offered while it would show something, and falls away with the last highlight.
  const filtered = onlyHighlighted && highlighted.length > 0;
  const rest = filtered ? highlighted : uncited;
  const results = useMemo(() => (query.trim() ? searchLibrary(library, query, 60) : []), [library, query]);
  const highlightSearch = query.trim().length >= HIGHLIGHT_SEARCH_FROM;
  // Highlights are read once typing has paused, not on every keystroke.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!highlightSearch) { setSettled(false); return; }
    const t = setTimeout(() => setSettled(true), HIGHLIGHT_SEARCH_AFTER_MS);
    return () => clearTimeout(t);
  }, [highlightSearch, query]);
  // Only sources with highlights are read, the manuscript's own first; until the counts are in, every source is.
  const annotated = useMemo(() => {
    const ordered = [...inManuscript, ...uncited];
    return counts ? ordered.filter((e) => counts.has(e.path)) : ordered;
  }, [inManuscript, uncited, counts]);
  const highlightIndex = useHighlightIndex(annotated, loadAnnotations, annotationVersion, highlightSearch && settled && !annotationsNotSetUp);
  const words = useMemo(() => queryWords(query), [query]);
  const inHighlights = useMemo(
    () => (highlightSearch && highlightIndex.loaded.size > 0 ? searchHighlights(annotated, highlightIndex.loaded, query, HIGHLIGHT_HITS) : []),
    [highlightSearch, query, annotated, highlightIndex.loaded],
  );

  const rowFor = (key: string) => [...(panel.current?.querySelectorAll<HTMLElement>(".source-row") ?? [])].find((row) => row.dataset["key"] === key);

  const logicalRows = useMemo(() => query.trim() ? results : [...inManuscript, ...rest], [query, results, inManuscript, rest]);
  const reveal = (key: string, focus = false) => {
    if (!query.trim()) {
      const rank = inManuscript.findIndex((e) => e.key === key);
      if (rank >= 0) citedWindow.reveal(rank);
      else if (rest.some((e) => e.key === key)) libraryWindow.reveal(rest.findIndex((e) => e.key === key));
      else { setOnlyHighlighted(false); libraryWindow.reveal(uncited.findIndex((e) => e.key === key)); }
    }
    const move = () => { const row = rowFor(key); row?.scrollIntoView({ block: "nearest" }); if (focus) row?.focus(); };
    if (rowFor(key)) move(); else requestAnimationFrame(move);
  };
  const toggle = useCallback((key: string) => { setFound(null); setOpen((o) => o === key ? null : key); }, []);
  /** Leaves the search for the source a highlight is on, opened at that highlight. */
  const showHighlight = (entry: LibraryEntry, annotation: SourceAnnotation) => {
    setQuery("");
    setOpen(entry.key);
    setFound(annotation.path);
    libraryWindow.reset(); citedWindow.reset();
    const rank = inManuscript.findIndex((e) => e.key === entry.key);
    if (rank >= 0) citedWindow.reveal(rank); else libraryWindow.reveal(rest.findIndex((e) => e.key === entry.key));
    requestAnimationFrame(() => rowFor(entry.key)?.focus());
  };
  const retryHighlights = useCallback(() => setRetry((n) => n + 1), []);

  // Show the requested source (opened, in its group or as a search), or focus the search.
  useEffect(() => {
    if (!request) return;
    if (!request.key) {
      if (request.query !== undefined) {
        setQuery(request.query);
        setOpen(null);
        setFound(null);
      }
      search.current?.focus();
      search.current?.select();
      return;
    }
    const key = request.key;
    setQuery(cited.has(key) ? "" : key);
    setOpen(key);
    setFound(null);
    if (cited.has(key)) citedWindow.reveal(inManuscript.findIndex((e) => e.key === key));
    requestAnimationFrame(() => rowFor(key)?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new request moves focus
  }, [request]);

  // The source under the cursor stays in view.
  useEffect(() => {
    if (atCursor && !query.trim()) reveal(atCursor);
  }, [atCursor]);

  const sourcePath = open ? byKey.get(open)?.path : undefined;
  const currentHighlights = highlights && highlights.path === sourcePath && highlights.version === annotationVersion ? highlights : null;
  const annotations = currentHighlights?.value ?? null;
  const problem = currentHighlights?.problem ?? null;
  // Only the expanded source needs bodies. A late response cannot replace another source.
  useEffect(() => {
    if (!sourcePath) return;
    let live = true;
    setHighlights(null);
    void loadAnnotations(sourcePath).then((r) => {
      if (live) setHighlights({ path: sourcePath, version: annotationVersion, ...(r.ok ? { value: r.value } : { problem: r }) });
    }).catch((error: unknown) => {
      if (live) setHighlights({ path: sourcePath, version: annotationVersion, problem: indexProblem(error) });
    });
    return () => { live = false; };
  }, [sourcePath, annotationVersion, retry, loadAnnotations]);

  // Arrow keys (and j/k) move between sources; Enter cites; → and ← open and close.
  const onListKey = (e: KeyboardEvent<HTMLElement>) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".source-row");
    if (!row) return;
    const key = row.dataset["key"] ?? "";
    const at = logicalRows.findIndex((entry) => entry.key === key);
    if (e.key === "ArrowDown" || e.key === "j") { const next = logicalRows[at + 1]; if (next) reveal(next.key, true); }
    else if (e.key === "ArrowUp" || e.key === "k") { const previous = logicalRows[at - 1]; if (previous) reveal(previous.key, true); else search.current?.focus(); }
    else if (e.key === "ArrowRight") { if (open !== key) { setFound(null); setOpen(key); } }
    else if (e.key === "ArrowLeft") setOpen((o) => (o === key ? null : o));
    else if (e.key === "Enter" && canInsert) onInsert(citationFor(key));
    else return;
    e.preventDefault();
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") panel.current?.querySelector<HTMLElement>(".source-row")?.focus();
    else if (e.key === "Enter" && results[0] && canInsert) onInsert(citationFor(results[0].key));
    else return;
    e.preventDefault();
  };

  if (!library.length) {
    if (unavailable) return null;
    return (
      <section className="sources" aria-label={t`Sources`}>
        <p className="muted small">
          {loading ? t`Loading sources…` : notSetUp ? t`Sources are not set up in this collection.` : t`No sources in this collection yet.`} {!loading && <><Trans>Add them in mdbase Reader; cite them here with <code>[@citekey]</code>.</Trans></>}
          {!loading && readerSourceHref() && <> <a href={readerSourceHref()} target="_blank" rel="noopener"><Trans>Open Reader to add a source</Trans></a>.</>}
        </p>
      </section>
    );
  }

  const row = (entry: LibraryEntry) => (
    <SourceRow
      key={entry.key}
      entry={entry}
      locators={locators.current}
      uses={cited.get(entry.key) ?? 0}
      highlights={counts?.get(entry.path) ?? 0}
      found={open === entry.key ? found : null}
      here={entry.key === atCursor}
      expanded={open === entry.key}
      onToggle={toggle}
      annotations={open === entry.key ? annotations : null}
      problem={open === entry.key ? problem : null}
      onRetry={retryHighlights}
      canInsert={canInsert}
      onInsert={onInsert}
      onStep={onStepCitation}
      href={sourceHref?.(entry)}
      annotationsNotSetUp={annotationsNotSetUp}
      annotationsUnread={annotationsUnread}
      sites={open === entry.key ? sitesFor?.(entry.key) ?? [] : NO_SITES}
      {...(onJump ? { onJump } : {})}
      {...(quotedAt ? { quotedAt } : {})}
      {...(annotationHref ? { annotationHref } : {})}
    />
  );
  const shownRest = rest.slice(libraryWindow.from, libraryWindow.from + libraryWindow.size);
  const shownCited = inManuscript.slice(citedWindow.from, citedWindow.from + citedWindow.size);

  return (
    <section ref={panel} className="sources" aria-label={t`Sources`} onKeyDown={onListKey}>
      <div className="sources-search">
        <SearchIcon />
        <input
          ref={search}
          className="mdbase-field"
          type="search"
          value={query}
          onChange={(e) => { setQuery(e.target.value); libraryWindow.reset(); citedWindow.reset(); }}
          onKeyDown={onSearchKey}
          placeholder={t`Search by author, title, year or key`}
          aria-label={t`Find a source`}
          aria-describedby="sources-keys"
        />
      </div>
      <span id="sources-keys" className="visually-hidden"><Trans>Down arrow moves to the sources; Enter cites the first match.</Trans></span>
      {query.trim() ? (
        <>
          <div className="source-group">
            <ul aria-label={t`Matching sources`}>{results.map(row)}</ul>
            {results.length === 0 && !inHighlights.length && (
              <p className="muted small">
                {highlightSearch && (!settled || highlightIndex.pending > 0) && !annotationsNotSetUp ? t`No source matches “${query}”; searching highlights…` : t`Nothing matches “${query}”.`}
                {readerSourceHref() && <> <a href={readerSourceHref()} target="_blank" rel="noopener"><Trans>Open Reader to add a source</Trans></a>.</>}
              </p>
            )}
          </div>
          {highlightSearch && (inHighlights.length > 0 || (results.length > 0 && highlightIndex.pending > 0)) && (
            <div className="source-group">
              <h2 className="sidebar-heading" id="sources-highlights"><Trans>
                In highlights <span className="heading-count">{inHighlights.length}</span>
                {highlightIndex.pending > 0 && <span className="heading-count"><Trans>· searching {highlightIndex.pending} more</Trans></span>}
              </Trans></h2>
              <ul aria-labelledby="sources-highlights">
                {inHighlights.map(({ entry, annotation }) => (
                  <li key={annotation.path}>
                    <div className="source-line">
                      <button type="button" className="hit-row" onClick={() => showHighlight(entry, annotation)} title={`${entry.title} · @${entry.key}`}>
                        <span className="highlight-snippet">{snippet(matched(annotation, words), words).map((part, i) => (part.match ? <mark key={i}>{part.text}</mark> : part.text))}</span>
                        <span className="source-meta">{[authorYear(entry) || entry.title, annotation.locator].filter(Boolean).join(" · ")}</span>
                      </button>
                      <button type="button" className="cite-button" disabled={!canInsert} tabIndex={-1} onClick={() => onInsert(annotation.quote ? quotationFor(entry.key, annotation) : citationFor(entry.key, annotation.locator))} title={annotation.quote ? t`Insert quotation` : t`Cite here`}>
                        {annotation.quote ? t({ message: "Quote", comment: "Button: insert this highlighted passage as a quotation" }) : t`Cite`}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="source-group">
            <h2 className="sidebar-heading" id="sources-cited"><Trans>
              In this manuscript <span className="heading-count">{inManuscript.length}</span>
            </Trans></h2>
            {inManuscript.length ? <ul aria-labelledby="sources-cited">{shownCited.map(row)}</ul> : <p className="muted small"><Trans>Nothing cited yet. Cite a source below, or type <code>[@</code> in the editor.</Trans></p>}
          </div>
          {citedWindow.from > 0 && <button type="button" className="sidebar-more" onClick={citedWindow.previous}><Trans>Show previous 50 cited sources</Trans></button>}
          {inManuscript.length > citedWindow.from + citedWindow.size && <button type="button" className="sidebar-more" onClick={citedWindow.more}><Trans>Show 50 more cited sources · {inManuscript.length}</Trans></button>}
          {rest.length > 0 && (
            <div className="source-group">
              <div className="source-heading">
                <h2 className="sidebar-heading" id="sources-library"><Trans>
                  Library <span className="heading-count">{rest.length}</span>
                </Trans></h2>
                {highlighted.length > 0 && (
                  <div className="source-filter" role="group" aria-label={t`Sources to list`}>
                    <button type="button" aria-pressed={!filtered} onClick={() => { setOnlyHighlighted(false); libraryWindow.reset(); }}>{t({ message: "All", comment: "Filter: list every source in the library" })}</button>
                    <button type="button" aria-pressed={filtered} onClick={() => { setOnlyHighlighted(true); libraryWindow.reset(); }}><Trans>With highlights</Trans></button>
                  </div>
                )}
              </div>
              <ul aria-labelledby="sources-library">{shownRest.map(row)}</ul>
              {libraryWindow.from > 0 && <button type="button" className="sidebar-more" onClick={libraryWindow.previous}><Trans>Show previous 50 sources</Trans></button>}
              {rest.length > libraryWindow.from + shownRest.length && (
                <button type="button" className="sidebar-more" onClick={libraryWindow.more}><Trans>
                  Show 50 more sources · {rest.length}
                </Trans></button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
});

const SourceRow = memo(function SourceRow({
  locators,
  entry,
  uses,
  highlights,
  found,
  here,
  expanded,
  onToggle,
  annotations,
  problem,
  onRetry,
  canInsert,
  onInsert,
  onStep,
  href,
  annotationsNotSetUp,
  annotationsUnread,
  sites,
  onJump,
  quotedAt,
  annotationHref,
}: {
  sites: readonly CitationSite[];
  onJump?(record: string, offset: number): void;
  quotedAt?(annotation: SourceAnnotation): CitationSite | null;
  annotationHref?(entry: LibraryEntry, annotation: SourceAnnotation): string | undefined;
  annotationsNotSetUp: boolean;
  annotationsUnread: boolean;
  entry: LibraryEntry;
  locators: Map<string, string>;
  uses: number;
  /** How many highlights and notes the source has in Reader. */
  highlights: number;
  /** The highlight to bring into view once the source's highlights are in. */
  found: string | null;
  here: boolean;
  expanded: boolean;
  onToggle(key: string): void;
  annotations: SourceAnnotation[] | null;
  problem: ReadProblem | null;
  onRetry(): void;
  canInsert: boolean;
  onInsert(text: string): void;
  onStep(key: string, direction: 1 | -1): void;
  href: string | undefined;
}) {
  useLingui();
  const highlightsWindow = useRowWindow();
  useEffect(() => highlightsWindow.reset(), [annotations]);
  const [locator, setLocator] = useState(() => locators.get(entry.key) ?? "");
  useEffect(() => { locators.set(entry.key, locator); }, [locators, entry.key, locator]);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const notes = expanded ? annotations ?? [] : [];
  const detail = `source-${entry.key}`;
  const list = useRef<HTMLUListElement>(null);
  // A highlight found by searching is shown, however far down its source's list it is.
  const foundAt = found ? notes.findIndex((a) => a.path === found) : -1;
  const shownNotes = Math.max(highlightsWindow.size, foundAt + 1);
  useEffect(() => {
    if (foundAt < 0) return;
    const item = [...(list.current?.children ?? [])].find((li) => (li as HTMLElement).dataset["path"] === found);
    item?.scrollIntoView?.({ block: "nearest" });
  }, [foundAt, found]);
  const who = authorYear(entry);
  const imprint = sourceImprint(entry);
  const reference = [sourceNames(entry), imprint].filter(Boolean).join(" · ");

  return (
    <li className={[expanded && "is-open", here && "is-here"].filter(Boolean).join(" ") || undefined}>
      <div className="source-line">
        <button type="button" className="source-row" data-key={entry.key} aria-expanded={expanded} aria-controls={expanded ? detail : undefined} onClick={() => onToggle(entry.key)} title={`${entry.title} · @${entry.key}`}>
          <span className="source-title">{who && <><span className="source-who">{who}</span>{" "}</>}{entry.title}</span>
          <span className="source-meta">
            {highlights > 0 && <span className="source-fact"><Plural value={highlights} one="# highlight" other="# highlights" /></span>}
            {uses > 0 && <span className="source-fact" title={t`In this manuscript`}>{uses === 1 ? t`cited once` : t`cited ${uses}×`}</span>}
            {!expanded && <span className="source-imprint">{imprint || `@${entry.key}`}</span>}
          </span>
        </button>
        <button type="button" className="cite-button" hidden={expanded} disabled={!canInsert} tabIndex={-1} onClick={() => onInsert(citationFor(entry.key))} aria-label={t`Cite ${entry.title}`} title={t`Insert [@${entry.key}] at the cursor (Enter)`}><Trans>
          Cite
        </Trans></button>
      </div>
      {expanded && (
        <div className="source-detail" id={detail}>
          {reference && <p className="source-reference small">{reference}</p>}
          <form
            className="cite-at"
            onSubmit={(e) => {
              e.preventDefault();
              onInsert(citationAt(entry.key, locator));
              setLocator("");
            }}
          >
            <input
              className="mdbase-field"
              value={locator}
              onChange={(e) => setLocator(e.target.value)}
              placeholder={t`Page (optional)`}
              aria-label={t`Page or locator for ${entry.title}`}
              title={t`A page (12, 12–14) or a locator (ch. 3, sec. 2)`}
            />
            <button type="submit" className="mdbase-button is-primary" disabled={!canInsert}>
              {locator.trim() ? t`Cite at ${locator.trim()}` : t`Cite`}
            </button>
          </form>
          {sites.length > 0 && (
            <p className="source-sites small">
              <span className="muted"><Trans>Cited in </Trans></span>
              {sites.map((site, i) => (
                <span key={`${site.record}:${site.offset}`}>
                  {i > 0 && <span className="muted">, </span>}
                  <button type="button" className="site-link" onClick={() => onJump?.(site.record, site.offset)} title={site.record}>{site.name}</button>
                </span>
              ))}
            </p>
          )}
          <div className="source-facts">
            {uses > 0 ? (
              <span className="source-uses-nav">
                <button type="button" className="mdbase-icon-button is-small" onClick={() => onStep(entry.key, -1)} aria-label={t`Previous citation`} title={t`Previous citation`}><ChevronLeft /></button>
                <span className="small"><Plural value={uses} one="Cited once" other="Cited # times" /></span>
                <button type="button" className="mdbase-icon-button is-small" onClick={() => onStep(entry.key, 1)} aria-label={t`Next citation`} title={t`Next citation`}><ChevronRight /></button>
              </span>
            ) : (
              <span className="muted small"><Trans>Not cited yet</Trans></span>
            )}
            <span className="source-links">
              <button
                type="button"
                className="text-button"
                title={`@${entry.key}`}
                onClick={() => {
                  void navigator.clipboard?.writeText(entry.key).then(() => setCopied(true));
                }}
              >
                {copied ? t`Copied` : t`Copy key`}
              </button>
              {href && (
                <a className="text-button" href={href} target="_blank" rel="noopener"><Trans>
                  Open in Reader <ExternalIcon />
                </Trans></a>
              )}
            </span>
          </div>
          {annotations === null && !problem && <p className="muted small" role="status"><Trans>Loading annotations…</Trans></p>}
          {problem && <div className="muted small" role="alert"><Trans>Annotations unavailable: {literal(problem.message)} <button type="button" className="text-button" onClick={onRetry}>Retry annotations</button></Trans>{problem.details && <TechnicalDetails details={problem.details} />}</div>}
          {annotations?.length === 0 && (
            <p className="muted small">
              {annotationsUnread ? t`This collection's highlights were saved by a newer mdbase Reader than this Writer can read. Reload Writer to update it.`
                : annotationsNotSetUp ? t`Highlights are not set up in this collection.` : t`No annotations on this source.`}
            </p>
          )}
          {notes.length > 0 && (
            <ul ref={list} className="annotations" aria-label={t`Highlights from Reader`}>
              {notes.slice(0, shownNotes).map((a) => {
                const quoted = a.quote ? quotedAt?.(a) ?? null : null;
                const reader = annotationHref?.(entry, a);
                return (
                  <li key={a.path} data-path={a.path} className={a.path === found ? "is-found" : undefined}>
                    {a.quote && <blockquote>{a.quote}</blockquote>}
                    {a.note && <p className="small">{a.note}</p>}
                    {quoted && (
                      <p className="annotation-used small">
                        <span className="muted"><Trans>Quoted in </Trans></span>
                        <button type="button" className="site-link" onClick={() => onJump?.(quoted.record, quoted.offset)} title={quoted.record}>{quoted.name}</button>
                      </p>
                    )}
                    <div className="annotation-actions">
                      {reader
                        ? <a className="annotation-where small" href={reader} target="_blank" rel="noopener" title={t`Open this highlight in Reader`}>{a.locator ? <>{a.locator} <ExternalIcon /></> : <Trans>Open in Reader <ExternalIcon /></Trans>}</a>
                        : <span className="muted small">{a.locator}</span>}
                      <span className="annotation-buttons">
                        {a.note && <button type="button" className="text-button" disabled={!canInsert} onClick={() => onInsert(a.note)}><Trans>Insert note</Trans></button>}
                        <button type="button" className="text-button" disabled={!canInsert} onClick={() => onInsert(a.quote ? quotationFor(entry.key, a) : citationFor(entry.key, a.locator))}>
                          {a.quote ? t`Insert quotation` : t`Cite here`}
                        </button>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {notes.length > shownNotes && <button type="button" className="sidebar-more" onClick={highlightsWindow.more}><Trans>Show 50 more highlights · {notes.length}</Trans></button>}
        </div>
      )}
    </li>
  );
});

const NO_SITES: readonly CitationSite[] = [];

/** How many highlights each source has, read once the panel is on screen and again when annotations change. */
function useHighlightCounts(load: (() => Promise<Result<ReadonlyMap<string, number>>>) | undefined, version: number, wanted: boolean): ReadonlyMap<string, number> | null {
  const [counts, setCounts] = useState<ReadonlyMap<string, number> | null>(null);
  useEffect(() => {
    if (!wanted || !load) return;
    let live = true;
    // A failed count leaves the rows without one; opening a source still reports its own problem.
    void load().then((result) => { if (live && result.ok) setCounts(result.value); }).catch(() => {});
    return () => { live = false; };
  }, [wanted, version, load]);
  return counts;
}

/**
 * The highlights of every source, loaded a few at a time once a search is long
 * enough to want them, and kept until the annotations change.
 */
function useHighlightIndex(library: readonly LibraryEntry[], load: (path: string) => Promise<Result<SourceAnnotation[]>>, version: number, wanted: boolean): { loaded: ReadonlyMap<string, SourceAnnotation[]>; pending: number } {
  const [state, setState] = useState<{ version: number; loaded: Map<string, SourceAnnotation[]> }>({ version, loaded: new Map() });
  const running = useRef(false);
  useEffect(() => {
    if (!wanted || running.current) return;
    const loaded = state.version === version ? state.loaded : new Map<string, SourceAnnotation[]>();
    const todo = library.filter((e) => !loaded.has(e.path)).map((e) => e.path);
    if (!todo.length) { if (state.version !== version) setState({ version, loaded }); return; }
    running.current = true;
    let live = true;
    let index = 0;
    const found = new Map(loaded);
    const worker = async () => {
      while (live && index < todo.length) {
        const path = todo[index++] as string;
        const result = await load(path).catch(() => null);
        if (!live) return;
        found.set(path, result?.ok ? result.value : []);
        if (found.size % 8 === 0 || index >= todo.length) setState({ version, loaded: new Map(found) });
      }
    };
    void Promise.all([worker(), worker(), worker(), worker()]).finally(() => { running.current = false; if (live) setState({ version, loaded: new Map(found) }); });
    return () => { live = false; running.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a load runs once per library and annotation version
  }, [wanted, library, version, load]);
  const loaded = state.version === version ? state.loaded : new Map<string, SourceAnnotation[]>();
  return { loaded, pending: wanted ? library.filter((e) => !loaded.has(e.path)).length : 0 };
}
