import { Trans, Plural } from "@lingui/react/macro";
import { literal } from "../i18n/literal.js";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
// Citing from what you have read: the sources this manuscript cites, then the
// rest of the Reader library; search by author, title, year or key. Cite a
// source at the cursor (with a page if you like), step through where it is
// cited, or insert a quotation you highlighted in Reader with its citation
// and page already filled in (a long one is embedded, so it follows Reader).
import { citationFor, inlineQuotation, isInlineQuote } from "@mdbase-writer/core/annotations";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import type { LibraryEntry, ReadProblem, Result, SourceAnnotation } from "../backend/types.js";
import { indexProblem } from "../backend/index-problem.js";
import { TechnicalDetails } from "./TechnicalDetails.js";
import { authorYear, searchLibrary, sortedLibrary } from "../editor/library-search.js";
import { readerSourceHref } from "../apps.js";
import { useRowWindow } from "./paging.js";
import { ChevronLeft, ChevronRight, ExternalIcon, SearchIcon } from "./icons.js";
import { clipPassage } from "@mdbase-dev/ui/comments";

/** Where a source is cited: a place in the text, named by its section. */
export interface CitationSite {
  readonly record: string;
  readonly offset: number;
  readonly name: string;
}

/** A query this long also searches the text of highlights, once typing has paused this long. */
const HIGHLIGHT_SEARCH_FROM = 3;
const HIGHLIGHT_SEARCH_AFTER_MS = 700;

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
  problem: libraryProblem,
  details: libraryDetails,
  onRetry: retryLibrary,
  notSetUp = false,
  annotationsNotSetUp = false,
  sitesFor,
  onJump,
}: {
  savedQuery?: { current: string };
  /** Where a source is cited, by section, for an expanded row. */
  sitesFor?(key: string): readonly CitationSite[];
  onJump?(record: string, offset: number): void;
  annotationsNotSetUp?: boolean;
  problem?: string | undefined;
  details?: string | undefined;
  onRetry?(): void;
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
  const rest = useMemo(() => sorted.filter((e) => !cited.has(e.key)), [sorted, cited]);
  const results = useMemo(() => (query.trim() ? searchLibrary(library, query, 60) : []), [library, query]);
  const highlightSearch = query.trim().length >= HIGHLIGHT_SEARCH_FROM;
  // Highlights are read once typing has paused, not on every keystroke.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!highlightSearch) { setSettled(false); return; }
    const t = setTimeout(() => setSettled(true), HIGHLIGHT_SEARCH_AFTER_MS);
    return () => clearTimeout(t);
  }, [highlightSearch, query]);
  const highlightIndex = useHighlightIndex(library, loadAnnotations, annotationVersion, highlightSearch && settled && !annotationsNotSetUp);
  const inHighlights = useMemo(() => {
    if (!highlightSearch || highlightIndex.loaded.size === 0) return [];
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = new Set(results.map((e) => e.key));
    const out: { entry: LibraryEntry; annotation: SourceAnnotation }[] = [];
    for (const entry of library) {
      if (found.has(entry.key)) continue;
      const notes = highlightIndex.loaded.get(entry.path);
      const hit = notes?.find((a) => { const text = `${a.quote ?? ""} ${a.note ?? ""}`.toLowerCase(); return words.every((w) => text.includes(w)); });
      if (hit) out.push({ entry, annotation: hit });
      if (out.length >= 30) break;
    }
    return out;
  }, [highlightSearch, query, results, library, highlightIndex.loaded]);

  const rowFor = (key: string) => panel.current?.querySelector<HTMLElement>(`.source-row[data-key="${CSS.escape(key)}"]`);

  const logicalRows = useMemo(() => query.trim() ? results : [...inManuscript, ...rest], [query, results, inManuscript, rest]);
  const reveal = (key: string, focus = false) => {
    if (!query.trim()) {
      const rank = inManuscript.findIndex((e) => e.key === key);
      if (rank >= 0) citedWindow.reveal(rank);
      else libraryWindow.reveal(rest.findIndex((e) => e.key === key));
    }
    const move = () => { const row = rowFor(key); row?.scrollIntoView({ block: "nearest" }); if (focus) row?.focus(); };
    if (rowFor(key)) move(); else requestAnimationFrame(move);
  };
  const toggle = useCallback((key: string) => setOpen((o) => o === key ? null : key), []);
  const retryHighlights = useCallback(() => setRetry((n) => n + 1), []);

  // Show the requested source (opened, in its group or as a search), or focus the search.
  useEffect(() => {
    if (!request) return;
    if (!request.key) {
      if (request.query !== undefined) {
        setQuery(request.query);
        setOpen(null);
      }
      search.current?.focus();
      search.current?.select();
      return;
    }
    const key = request.key;
    setQuery(cited.has(key) ? "" : key);
    setOpen(key);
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
    else if (e.key === "ArrowRight") setOpen(key);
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
    return (
      <section className="sources" aria-label={t`Sources`}>
        <p className="muted small">
          {loading ? t`Loading sources…` : libraryProblem ? t`Sources unavailable: ${libraryProblem}` : notSetUp ? t`Sources are not set up in this collection.` : t`No sources in this collection yet.`} {libraryProblem && retryLibrary && <button type="button" className="text-button" onClick={retryLibrary}><Trans>Retry sources</Trans></button>} {!loading && !libraryProblem && <><Trans>Add them in mdbase Reader; cite them here with <code>[@citekey]</code>.</Trans></>}
          {!loading && !libraryProblem && readerSourceHref() && <> <a href={readerSourceHref()} target="_blank" rel="noopener"><Trans>Open Reader to add a source</Trans></a>.</>}
        </p>
        {!loading && libraryProblem && libraryDetails && <TechnicalDetails details={libraryDetails} />}
      </section>
    );
  }

  const row = (entry: LibraryEntry) => (
    <SourceRow
      key={entry.key}
      entry={entry}
      locators={locators.current}
      uses={cited.get(entry.key) ?? 0}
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
      sites={open === entry.key ? sitesFor?.(entry.key) ?? [] : NO_SITES}
      {...(onJump ? { onJump } : {})}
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
      {libraryProblem && <div className="muted small" role="alert"><Trans>Sources unavailable: {literal(libraryProblem)} <button type="button" className="text-button" onClick={retryLibrary}>Retry sources</button></Trans>{libraryDetails && <TechnicalDetails details={libraryDetails} />}</div>}
      <span id="sources-keys" className="visually-hidden"><Trans>Down arrow moves to the sources; Enter cites the first match.</Trans></span>
      {query.trim() ? (
        <>
          <div className="source-group">
            <ul aria-label={t`Matching sources`}>{results.map(row)}</ul>
            {results.length === 0 && !inHighlights.length && <p className="muted small">{highlightSearch && highlightIndex.pending > 0 ? t`No source matches “${query}”; searching highlights…` : t`Nothing matches “${query}”.`}</p>}
          </div>
          {highlightSearch && (inHighlights.length > 0 || (results.length > 0 && highlightIndex.pending > 0)) && (
            <div className="source-group">
              <h2 className="sidebar-heading" id="sources-highlights"><Trans>
                In highlights <span className="heading-count">{inHighlights.length}</span>
                {highlightIndex.pending > 0 && <span className="heading-count"><Trans>· searching {highlightIndex.pending} more</Trans></span>}
              </Trans></h2>
              <ul aria-labelledby="sources-highlights">
                {inHighlights.map(({ entry, annotation }) => (
                  <li key={entry.key}>
                    <button type="button" className="source-row highlight-hit" data-key={entry.key} onClick={() => { setQuery(""); setOpen(entry.key); requestAnimationFrame(() => rowFor(entry.key)?.scrollIntoView({ block: "nearest" })); }} title={`${entry.title} · @${entry.key}`}>
                      <span className="source-title">{entry.title}</span>
                      <span className="source-meta">{authorYear(entry) || entry.key}{annotation.locator ? ` · ${annotation.locator}` : ""}</span>
                      <span className="highlight-snippet">{clipPassage(annotation.quote || annotation.note || "")}</span>
                    </button>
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
              <h2 className="sidebar-heading" id="sources-library"><Trans>
                Library <span className="heading-count">{rest.length}</span>
              </Trans></h2>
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
  sites,
  onJump,
}: {
  sites: readonly CitationSite[];
  onJump?(record: string, offset: number): void;
  annotationsNotSetUp: boolean;
  entry: LibraryEntry;
  locators: Map<string, string>;
  uses: number;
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
  // Reader links a source by its path; a bare file name also matches.
  const notes = expanded ? annotations ?? [] : [];
  const detail = `source-${entry.key}`;

  return (
    <li className={[expanded && "is-open", here && "is-here"].filter(Boolean).join(" ") || undefined}>
      <div className="source-line">
        <button type="button" className="source-row" data-key={entry.key} aria-expanded={expanded} aria-controls={expanded ? detail : undefined} onClick={() => onToggle(entry.key)} title={`${entry.title} · @${entry.key}`}>
          <span className="source-title">{entry.title}</span>
          <span className="source-meta">
            {authorYear(entry) || entry.key}
            {uses > 0 && <span className="source-uses" title={t`In this manuscript`}>{uses === 1 ? t`cited once` : t`cited ${uses}×`}</span>}
          </span>
        </button>
        <button type="button" className="cite-button" hidden={expanded} disabled={!canInsert} tabIndex={-1} onClick={() => onInsert(citationFor(entry.key))} aria-label={t`Cite ${entry.title}`} title={t`Insert [@${entry.key}] at the cursor (Enter)`}><Trans>
          Cite
        </Trans></button>
      </div>
      {expanded && (
        <div className="source-detail" id={detail}>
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
          {annotations?.length === 0 && <p className="muted small">{annotationsNotSetUp ? t`Highlights are not set up in this collection.` : t`No annotations on this source.`}</p>}
          {notes.length > 0 && (
            <ul className="annotations" aria-label={t`Highlights from Reader`}>
              {notes.slice(0, highlightsWindow.size).map((a) => (
                <li key={a.path}>
                  {a.quote && <blockquote>{a.quote}</blockquote>}
                  {a.note && <p className="small">{a.note}</p>}
                  <div className="annotation-actions">
                    {a.locator && <span className="muted small">{a.locator}</span>}
                    <button type="button" className="text-button" disabled={!canInsert} onClick={() => onInsert(a.quote ? quotationFor(entry.key, a) : citationFor(entry.key, a.locator))}>
                      {a.quote ? t`Insert quotation` : t`Cite here`}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {notes.length > highlightsWindow.size && <button type="button" className="sidebar-more" onClick={highlightsWindow.more}><Trans>Show 50 more highlights · {notes.length}</Trans></button>}
        </div>
      )}
    </li>
  );
});

const NO_SITES: readonly CitationSite[] = [];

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
