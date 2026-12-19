import { Trans } from "@lingui/react/macro";
import { t, plural as icuPlural } from "@lingui/core/macro";
import { plural as countLabel } from "./records.js";
import { formatNumber } from "../i18n/presentation.js";
import { useLingui } from "@lingui/react";
// The collection's manuscripts, and creating a new one.
import { DEFAULT_STYLE, type TemplateName } from "@mdbase-writer/core/meta";
import { layoutStyle } from "@mdbase-writer/core/layouts";
import { linkOccurrence } from "@mdbase-writer/core/links";
import { STYLES, type StyleId } from "@mdbase-writer/core/styles";
import { signalMdbaseMark } from "@mdbase-dev/ui/mark-activity";
import { Select } from "@mdbase-dev/ui/select";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { bodySummary, fail, type CollectionIndex, type ManuscriptSummary, type ReadProblem, type Result, type UnavailableType, type WriterBackend } from "../backend/types.js";
import { indexProblem } from "../backend/index-problem.js";
import { TechnicalDetails } from "./TechnicalDetails.js";
import { limitConcurrency, mapConcurrent, UserFacingError } from "../async.js";
import { readerSourceHref } from "../apps.js";
import { CommandPalette } from "@mdbase-dev/ui/command-palette";
import { Dialog } from "@mdbase-dev/ui/dialog";
import { Shortcuts } from "./Shortcuts.js";
import type { Command } from "@mdbase-dev/ui/command-palette";
import { chapterEmbeds } from "../workspace/chapters.js";
import { wordCount } from "../words.js";
import { PlusIcon, SearchIcon, MoreIcon } from "./icons.js";
import { LayoutGallery } from "./LayoutGallery.js";
import { byRecentlyEdited, noteName, relativeTime, styleName, templateName } from "./names.js";
import { DraftStore } from "../workspace/drafts.js";
import { folderProject, importQuarto, zipProject, type QuartoImportResult } from "../workspace/import-quarto.js";
import { hasUserActivation } from "../workspace/file-access.js";
import { hasUsedCollection, localNamespace, recentManuscripts, rememberUsedCollection, removeRecent, setWordGoal, wordGoal } from "./recent.js";
import { ChevronRight, PenIcon } from "./icons.js";
import { DeleteDocumentDialog, type DeleteTarget } from "./DeleteDocumentDialog.js";
import { Popover } from "./Popover.js";
import { recordTitle } from "./records.js";
import { warmCompiler } from "../compile/client.js";
import { warmPreviewRenderer } from "../preview/Preview.js";

/** Manuscripts listed before a search field is worth showing. */
const SEARCH_FROM = 6;
/** Notes listed at once in the note picker. */
const NOTES_SHOWN = 8;
/** Notes without a type listed before "Show all". */
const UNTYPED_SHOWN = 20;
/** Placeholder rows shown immediately while a collection's manuscripts are loading. */
const SKELETON_ROWS = [[46, 28], [62, 34], [38, 24], [54, 30], [42, 26], [58, 32]] as const;
const styleOptions = () => STYLES.map((s) => ({ value: s.id, label: styleName(s.id) }));

interface HomeProps { backend: WriterBackend; onOpen(path: string): void; collectionPicker?: ReactNode; returnPath?: string | null; opening?: boolean; initialCreate?: boolean }
interface HomeSummary extends ReturnType<typeof bodySummary> { chapterCount: number }

export function Home({accessActions, ...props}: HomeProps & {accessActions?: ReactNode}) {
  const [refusal, setRefusal] = useState<ReadProblem | null>(null);
  if (refusal) return <main className="home"><section role="alert">
    <h1>{refusal.message}</h1>
    {accessActions}
    {refusal.details && <TechnicalDetails details={refusal.details} />}
  </section></main>;
  return <ManuscriptList {...props} onAccessRemoved={setRefusal} />;
}

function ManuscriptList({ backend, onOpen, collectionPicker, returnPath, opening = false, initialCreate = false, onAccessRemoved }: HomeProps & {onAccessRemoved(problem: ReadProblem): void}) {
  useLingui();
  const [manuscripts, setManuscripts] = useState<ManuscriptSummary[] | null>(null);
  const [loadingManuscripts, setLoadingManuscripts] = useState(true);
  const [streamingCount, setStreamingCount] = useState<number | null>(null);
  const [manuscriptsReady, setManuscriptsReady] = useState<{backend: WriterBackend; revision: number} | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [problem, setProblem] = useState<ReadProblem | null>(null);
  const [backgroundProblem, setBackgroundProblem] = useState<ReadProblem | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [collectionIndex, setCollectionIndex] = useState<CollectionIndex | null>(null);
  const [collectionIsEmpty, setCollectionIsEmpty] = useState(false);
  const [untyped, setUntyped] = useState<readonly string[]>([]);
  const [unavailable, setUnavailable] = useState<readonly UnavailableType[]>([]);
  const [allUntyped, setAllUntyped] = useState(false);
  const [summaries, setSummaries] = useState<ReadonlyMap<string, HomeSummary>>(new Map());
  const [visiblePaths, setVisiblePaths] = useState<ReadonlySet<string>>(new Set());
  const [reload, setReload] = useState(0);
  const bodyCache = useRef(new Map<string, Promise<Result<string>>>());
  const rows = useRef<HTMLUListElement>(null);
  const home = useRef<HTMLElement>(null);
  const restored = useRef(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [limitReads] = useState(() => limitConcurrency(4));
  const [sources, setSources] = useState<number | null>(null);
  const [dialog, setDialog] = useState(initialCreate);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(50);
  const namespace = localNamespace(backend);
  const [usedCollection, setUsedCollection] = useState(() => hasUsedCollection(namespace));
  // What this browser remembers: the manuscripts opened last, and drafts not yet saved.
  const remembered = useMemo(() => ({revision: reload, recent: recentManuscripts(namespace),
    drafts: new DraftStore(namespace).list()}), [namespace, reload]);
  const {recent, drafts} = remembered;
  const firstRun = collectionIsEmpty && !usedCollection && !returnPath && !recent.length && !drafts.length;

  useEffect(() => {
    if (usedCollection || !manuscripts?.length) return;
    rememberUsedCollection(namespace);
    setUsedCollection(true);
  }, [manuscripts, namespace, usedCollection]);

  useEffect(() => {
    if (opening || !window.requestIdleCallback) return;
    let release: (() => void) | undefined;
    const idle = window.requestIdleCallback(() => { release = warmCompiler(); warmPreviewRenderer(); });
    return () => { window.cancelIdleCallback(idle); release?.(); };
  }, []);

  useEffect(() => {
    if (opening) return;
    let live = true;
    setLoadingManuscripts(true);
    setStreamingCount(null);
    const showProblem = (failure: ReadProblem) => {
      if (failure.recovery === "reauthorize") onAccessRemoved(failure);
      else setProblem(failure);
    };
    const pending = (backend.flushChanges?.() ?? Promise.resolve()).then(() => {
      if (live) {setProblem(null); setBackgroundProblem(null);}
    });
    void pending.then(() => backend.listManuscripts({
      onProgress: (progress) => {
        if (!live) return;
        setManuscripts([...progress.manuscripts]);
        setStreamingCount(progress.loaded);
      },
    })).then((r) => {
      if (!live) return;
      if (r.ok) setManuscripts(r.value);
      else showProblem(r);
      setLoadingManuscripts(false);
      setStreamingCount(null);
      setManuscriptsReady({backend, revision: remembered.revision});
    }).catch((error: unknown) => {
      if (!live) return;
      showProblem(indexProblem(error));
      setLoadingManuscripts(false);
      setStreamingCount(null);
      setManuscriptsReady({backend, revision: remembered.revision});
    });
    return () => {
      live = false;
    };
  }, [backend, opening, remembered.revision, onAccessRemoved]);

  // Background collection data (source counts, untyped notes, chapter-count index)
  // loads only after Home has rendered the manuscript list.
  useEffect(() => {
    if (opening || manuscriptsReady?.backend !== backend || manuscriptsReady.revision !== remembered.revision) return;
    let live = true;
    const sourceFailure = (problem: ReadProblem) => setBackgroundProblem({ ...problem, message: t`Sources could not be loaded: ${problem.message}` });
    const indexFailure = (problem: ReadProblem) => setBackgroundProblem({ ...problem, message: t`Index could not be loaded: ${problem.message}` });
    void backend.library().then((r) => {
      if (!live) return;
      if (r.ok) setSources(r.value.length);
      else sourceFailure(r);
    }).catch((error: unknown) => { if (live) sourceFailure(indexProblem(error)); });
    void backend.index().then((r) => {
      if (!live) return;
      if (!r.ok) { indexFailure(r); return; }
      setNotes([...r.value.notePaths].sort());
      setUntyped([...r.value.untypedPaths ?? []].sort());
      setUnavailable(r.value.unavailableTypes ?? []);
      setCollectionIndex(r.value);
      setCollectionIsEmpty(r.value.recordPaths.length === 0 && r.value.filePaths.length === 0);
    }).catch((error: unknown) => { if (live) indexFailure(indexProblem(error)); });
    return () => {
      live = false;
    };
  }, [backend, opening, remembered.revision, manuscriptsReady]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = (paths: readonly string[] = []) => {
      for (const path of paths) bodyCache.current.delete(path);
      clearTimeout(timer);
      timer = setTimeout(() => { setReload((value) => value + 1); }, 50);
    };
    const stop = backend.onCollectionChange
      ? backend.onCollectionChange((delta) => {
        if (delta.problem) { setBackgroundProblem({message: delta.problem}); return; }
        if (delta.reset) { bodyCache.current.clear(); setSummaries(new Map()); }
        refresh(delta.paths);
      })
      : backend.onExternalChange(refresh);
    const focus = () => { void backend.flushChanges?.().then(() => refresh()); };
    window.addEventListener("focus", focus);
    return () => { stop(); clearTimeout(timer); window.removeEventListener("focus", focus); };
  }, [backend]);

  // The records embeds lead to, as the collection answers (per folder: answers depend only on it).
  const chapterRecords = useMemo(() => {
    void collectionIndex; // A new index starts a new generation of answers.
    return chapterResolver(backend);
  }, [backend, collectionIndex]);
  const quotations = useMemo(() => new Set(collectionIndex?.quotationPaths), [collectionIndex]);
  const byPath = useMemo(() => new Map((manuscripts ?? []).map((m) => [m.path, m])), [manuscripts]);
  const continuing = useMemo(() => recent.map((r) => byPath.get(r.path)).find((m): m is ManuscriptSummary => Boolean(m)), [recent, byPath]);
  const countPaths = useMemo(() => continuing ? new Set([...visiblePaths, continuing.path]) : visiblePaths, [visiblePaths, continuing]);

  // Bodies are only read for visible rows, at most four concurrent manuscript traversals.
  useEffect(() => {
    if (opening || !manuscripts || !collectionIndex) return;
    let live = true;
    const read = (path: string) => {
      if (!live) return Promise.resolve(fail<string>("Counting cancelled."));
      let cached = bodyCache.current.get(path);
      if (!cached) { cached = limitReads(() => backend.readBody(path)); bodyCache.current.set(path, cached); }
      return cached;
    };
    void mapConcurrent(manuscripts.filter((m) => countPaths.has(m.path)), 4, async (m) => {
      if (!live) return;
      const body = await read(m.path);
      if (!body.ok || !live) return;
      const summary = bodySummary(body.value);
      const paths = await chapterRecords(m.path, summary.chapters);
      const chapterCount = paths.filter((path) => path && !quotations.has(path)).length;
      const words = summary.words + await chapterWords(read, chapterRecords, paths, quotations, new Set([m.path]));
      if (live) setSummaries((known) => new Map(known).set(m.path, { ...summary, chapterCount, words }));
    }).catch(() => { /* Counts are optional; failed body reads never hide a title. */ });
    return () => { live = false; };
  }, [backend, opening, manuscripts, collectionIndex, chapterRecords, quotations, countPaths, limitReads, remembered.revision]);

  // A chapter's draft belongs to the manuscript that embeds it: which records each manuscript embeds.
  const [embedded, setEmbedded] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  useEffect(() => {
    if (!drafts.length || !manuscripts || !collectionIndex) return;
    let live = true;
    void mapConcurrent(manuscripts, 4, async (m) => {
      const targets = summaries.get(m.path)?.chapters ?? m.chapters ?? [];
      const paths = await chapterRecords(m.path, targets);
      return [m.path, new Set(paths.filter((path): path is string => Boolean(path)))] as const;
    }).then((pairs) => { if (live) setEmbedded(new Map(pairs)); })
      .catch(() => { /* A draft whose manuscript is unknown is still listed. */ });
    return () => { live = false; };
  }, [drafts.length, manuscripts, collectionIndex, summaries, chapterRecords]);

  const candidates = useMemo(() => {
    const manuscriptPaths = new Set(manuscripts?.map((m) => m.path));
    return notes.filter((p) => !manuscriptPaths.has(p));
  }, [notes, manuscripts]);
  const untypedShown = useMemo(() => {
    const manuscriptPaths = new Set(manuscripts?.map((m) => m.path));
    return untyped.filter((p) => !manuscriptPaths.has(p));
  }, [untyped, manuscripts]);
  const sorted = useMemo(() => byRecentlyEdited(manuscripts ?? []), [manuscripts]);
  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? sorted.filter((m) => words.every((w) => `${m.title} ${m.path}`.toLowerCase().includes(w))) : sorted;
  }, [sorted, filter]);
  const listed = filter.trim() ? shown : shown.filter(manuscript => manuscript.path !== continuing?.path);
  const commands: Command[] = [
    { id: "new", group: t`Manuscripts`, label: t`New manuscript`, run: () => setDialog(true) },
    ...shown.map(manuscript => ({ id: manuscript.path, group: t`Open manuscript`, label: manuscript.title, run: () => onOpen(manuscript.path) })),
    ...(backend.kind !== "demo" ? [{ id: "collection", group: t`Collection`, label: t`Choose collection`, run: () => document.querySelector<HTMLButtonElement>(".writer-collection-switcher .mdbase-collections-trigger, .collection-picker-trigger")?.click() }] : []),
    { id: "shortcuts", group: t`Help`, label: t`Keyboard shortcuts`, shortcut: "mod+/", run: () => setShortcutsOpen(true) },
  ];
  useEffect(() => {
    if (!returnPath || restored.current || !manuscripts) return;
    const row = [...(rows.current?.querySelectorAll<HTMLButtonElement>("[data-path]") ?? [])].find(element => element.dataset["path"] === returnPath);
    if (row) { row.focus(); restored.current = true; }
  }, [returnPath, manuscripts]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || !home.current?.checkVisibility() || home.current.inert) return;
      const mod = event.ctrlKey || event.metaKey;
      const blockingDialog = document.querySelector("dialog[open]");
      if (mod && event.key.toLowerCase() === "k" && (paletteOpen || !blockingDialog)) { event.preventDefault(); setPaletteOpen(open => !open); }
      else if (mod && event.key === "/" && (shortcutsOpen || !blockingDialog)) { event.preventDefault(); setShortcutsOpen(open => !open); }
      else if (blockingDialog) return;
      else if (!mod && event.key === "?" && !(event.target instanceof Element && event.target.closest("input, textarea, [contenteditable=true]"))) { event.preventDefault(); setShortcutsOpen(true); }
      else if (!(event.target instanceof Element && event.target.closest("input, textarea, [contenteditable=true]")) && ["ArrowDown", "ArrowUp", "j", "k"].includes(event.key)) {
        const buttons = [...(rows.current?.querySelectorAll<HTMLButtonElement>("[data-path]") ?? [])];
        if (!buttons.length) return;
        event.preventDefault();
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const backwards = event.key === "ArrowUp" || event.key === "k";
        buttons[current < 0 ? (backwards ? buttons.length - 1 : 0) : (current + (backwards ? buttons.length - 1 : 1)) % buttons.length]?.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [paletteOpen, shortcutsOpen]);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting).map((entry) => (entry.target as HTMLElement).dataset["path"]).filter((path): path is string => Boolean(path));
      if (visible.length) setVisiblePaths((previous) => visible.every((path) => previous.has(path)) ? previous : new Set([...previous, ...visible]));
    }, { rootMargin: "200px" });
    rows.current?.querySelectorAll("[data-path]").forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [shown, limit]);
  // A chapter's draft belongs to the manuscript that embeds it; a stray one is still listed.
  const draftRows = useMemo(() => drafts.map((d) => {
    const manuscript = byPath.get(d.path) ?? (manuscripts ?? []).find((m) => embedded.get(m.path)?.has(d.path));
    return { ...d, manuscript, title: byPath.get(d.path)?.title ?? noteName(d.path) };
  }), [drafts, byPath, manuscripts, embedded]);
  const newButton = (
    <button type="button" className="mdbase-button is-primary" onClick={() => setDialog(true)}><Trans>
      <PlusIcon />
      New manuscript
    </Trans></button>
  );

  return (
    <main ref={home} className={`home${opening ? " is-opening" : ""}`} aria-busy={opening} inert={opening}>
      <section>
        <header className="home-header">
          <div>
            <h1><Trans>Manuscripts</Trans></h1>
            <p className="muted"><Trans>
              In {collectionPicker ?? <strong>{backend.collectionName}</strong>}
              {backend.kind === "demo" && <><Trans> · resets on reload</Trans></>}
              {backend.kind === "connect" && <><Trans> via mdbase Connect</Trans></>}
              {sources !== null && sources > 0 && <> · {icuPlural(sources, { one: "# source to cite from mdbase Reader", other: "# sources to cite from mdbase Reader" })}</>}
              {sources === 0 && <> · {backend.setupStatus?.sources === false ? t`Sources not set up` : t`No sources yet`}</>}
              {backend.setupStatus?.comments === false && <><Trans> · Comments not set up</Trans></>}
            </Trans></p>
          </div>
          {manuscripts && manuscripts.length > 0 && newButton}
        </header>
        {!loadingManuscripts && manuscripts !== null && !backgroundProblem && (sources === null || collectionIndex === null) && <p className="muted small" role="status"><Trans>Loading collection data…</Trans></p>}
        {backgroundProblem && <div className="muted" role="alert">{backgroundProblem.message} <button type="button" onClick={() => {
          void (backend.reconcile?.() ?? Promise.resolve()).catch(() => {}).then(() => { setBackgroundProblem(null); setReload((v) => v + 1); });
        }}><Trans>Retry background data</Trans></button>{backgroundProblem.details && <TechnicalDetails details={backgroundProblem.details} />}</div>}
        {manuscripts === null && !problem && (
          <>
            <div className="home-loading" role="status">
              <span className="spinner" aria-hidden="true" />
              <span><Trans>Loading manuscripts…</Trans></span>
            </div>
            <ul className="manuscript-skeletons" aria-hidden="true">
              {SKELETON_ROWS.map((widths, index) => (
                <li key={index} className="manuscript-skeleton-row">
                  <span className="skeleton-bar is-title" style={{ width: `${widths[0]}%` }} />
                  <span className="skeleton-bar is-meta" style={{ width: `${widths[1]}%` }} />
                </li>
              ))}
            </ul>
          </>
        )}
        {manuscripts !== null && loadingManuscripts && streamingCount !== null && !problem && (
          <div className="home-loading" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>{icuPlural(streamingCount, { one: "Loading manuscripts… # loaded", other: "Loading manuscripts… # loaded" })}</span>
          </div>
        )}
        {manuscripts?.length === 0 && streamingCount === null && !problem && (
          <div className={firstRun ? "first-run" : "home-empty"}>
            {firstRun ? <ol>
              <li>
                <strong><Trans>Sources.</Trans></strong>{" "}
                {sources === null
                  ? t`Looking for sources…`
                  : sources > 0
                    ? icuPlural(sources, { one: "# source from mdbase Reader can be cited here.", other: "# sources from mdbase Reader can be cited here." })
                    : <Trans>
                      None yet. {readerSourceHref() ? <a href={readerSourceHref()} target="_blank" rel="noopener"><Trans>Open mdbase Reader</Trans></a> : t`Open mdbase Reader`} to import a PDF or look up a source by DOI.
                      To cite from a BibTeX file in this collection, add its path under Bibliography files in Manuscript settings.
                    </Trans>}
              </li>
              <li><Trans>
                <strong>A manuscript.</strong> Start one, or use a note you already have. It stays an ordinary Markdown file in this collection.
              </Trans></li>
              <li><Trans>
                <strong>Write.</strong> Cite with <code>[@citekey, p. 12]</code> (or find sources by author and title in the Sources panel), label with{" "}
                <code>{"{#fig-plan}"}</code> and refer with <code>@fig-plan</code>, embed chapters with <code>![[chapters/one]]</code>. Export a PDF or a Word
                document.
              </Trans></li>
            </ol> : <p className="muted"><Trans>No manuscripts yet</Trans></p>}
            {newButton}
          </div>
        )}
        {draftRows.length > 0 && (
          <section className="home-drafts" aria-label={t`Unsaved drafts`}>
            <h2><Trans>Unsaved in this browser</Trans></h2>
            <ul>
              {draftRows.map((d) => (
                <li key={d.path}>
                  <span className="home-draft-text">
                    <strong>{d.title}</strong>
                    <span className="muted small">
                      {t`${draftContext(d)}backed up ${relativeTime(d.updated)}`}
                    </span>
                  </span>
                  {d.manuscript
                    ? <button type="button" className="mdbase-button is-small" onClick={() => onOpen(d.manuscript!.path)}><Trans>Review</Trans></button>
                    : <span className="muted small"><Trans>Open its manuscript to review it</Trans></span>}
                </li>
              ))}
            </ul>
            <p className="muted small"><Trans>A draft is what was typed but not saved to the collection. Opening its manuscript offers it back.</Trans></p>
          </section>
        )}
        {manuscripts && manuscripts.length >= SEARCH_FROM && (
          <label className="home-search">
            <SearchIcon />
            <input className="mdbase-field" type="search" value={filter} onChange={(e) => { setFilter(e.target.value); setLimit(50); }} placeholder={t`Find a manuscript`} aria-label={t`Find a manuscript`} />
          </label>
        )}
        {manuscripts && manuscripts.length > 0 && (
          <ul className="manuscripts" ref={rows}>
            {!filter.trim() && continuing && <li key={continuing.path}><ContinueCard
              backend={backend}
              manuscript={continuing}
              words={summaries.get(continuing.path)?.words ?? continuing.words}
              chapter={recent.find(entry => entry.path === continuing.path)?.chapter}
              goal={wordGoal(namespace, continuing.path)}
              onGoal={(goal) => { setWordGoal(namespace, continuing.path, goal); setReload((v) => v + 1); }}
              onOpen={() => onOpen(continuing.path)}
              onDelete={() => setDeleteTarget({ path: continuing.path, title: continuing.title })}
            /></li>}
            {listed.slice(0, limit).map((m) => {
              const summary = summaries.get(m.path);
              return (
                <li key={m.path} className="manuscript-item">
                  <button type="button" className="manuscript-row" data-path={m.path} onClick={() => onOpen(m.path)} title={m.path}>
                    <span className="manuscript-title">{m.title}</span>
                    <span className="manuscript-meta">
                      {[
                        m.template ? templateName(m.template) : null,
                        m.style ? styleName(m.style) : null,
                        summary?.chapterCount ? icuPlural(summary.chapterCount, { one: "# chapter", other: "# chapters" }) : null,
                        wordsLabel(summary?.words ?? m.words),
                        m.modified ? t`edited ${relativeTime(m.modified)}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </button>
                  <DocumentRowMenu onDelete={() => setDeleteTarget({ path: m.path, title: m.title })} />
                </li>
              );
            })}
          </ul>
        )}
        {listed.length > limit && <button type="button" className="sidebar-more" onClick={() => setLimit((n) => n + 50)}><Trans>Show 50 more manuscripts · {shown.length}</Trans></button>}
        {manuscripts && manuscripts.length > 0 && !shown.length && <p className="muted">{t`No manuscript matches “${filter}”.`}</p>}
        {unavailable.length > 0 && <div className="home-unavailable" role="status">
          {unavailable.map((t) => <p key={t.name} className="muted">{t.message}</p>)}
        </div>}
        {backend.kind !== "demo" && untypedShown.length > 0 && <section className="home-untyped" aria-label={t`Other notes`}>
          <h2><Trans>Other notes</Trans></h2>
          <ul className="manuscripts">
            {(allUntyped ? untypedShown : untypedShown.slice(0, UNTYPED_SHOWN)).map((path) => <li key={path} className="manuscript-item">
              <button type="button" className="manuscript-row" onClick={() => onOpen(path)} title={path}>
                <span className="manuscript-title">{noteName(path)}</span>
                <span className="manuscript-meta">{t`No type · ${path}`}</span>
              </button>
              <DocumentRowMenu onDelete={() => setDeleteTarget({ path, title: noteName(path) })} />
            </li>)}
          </ul>
          {!allUntyped && untypedShown.length > UNTYPED_SHOWN && <button type="button" className="sidebar-more" onClick={() => setAllUntyped(true)}><Trans>Show all {untypedShown.length} notes without a type</Trans></button>}
        </section>}
        {problem && !dialog && !unavailable.some((t) => t.message === problem.message) && <div role="alert"><p className="problem">{problem.message}</p><button type="button" className="mdbase-button" onClick={() => { bodyCache.current.clear(); setReload((value) => value + 1); }}><Trans>Retry loading</Trans></button>{problem.details && <TechnicalDetails details={problem.details} />}</div>}
      </section>

      <NewManuscriptDialog backend={backend} open={dialog} onClose={() => setDialog(false)} onOpen={onOpen} candidates={candidates} />
      <DeleteDocumentDialog
        target={deleteTarget}
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onDelete={(path) => backend.deleteDocument(path)}
        onDeleted={(path) => {
          if (!usedCollection) {
            rememberUsedCollection(namespace);
            setUsedCollection(true);
          }
          removeRecent(namespace, path);
          setWordGoal(namespace, path, null);
          new DraftStore(namespace).remove(path);
          bodyCache.current.delete(path);
          setManuscripts((prev) => prev ? prev.filter((m) => m.path !== path) : prev);
          setNotes((prev) => prev.filter((p) => p !== path));
          setUntyped((prev) => prev.filter((p) => p !== path));
          setCollectionIndex((prev) => prev && {
            ...prev,
            recordPaths: prev.recordPaths.filter((p) => p !== path),
            quotationPaths: (prev.quotationPaths ?? []).filter((p) => p !== path),
          });
          setSummaries((prev) => {
            if (!prev.has(path)) return prev;
            const next = new Map(prev);
            next.delete(path);
            return next;
          });
          setReload((v) => v + 1);
        }}
      />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} label={t`Writer commands`} />
      <Shortcuts open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} commands={commands} />
      <div className="pwa-install-slot" />
    </main>
  );
}

/** Keep form updates local: typing must not rerender the collection behind the dialog. */
function NewManuscriptDialog({ backend, open, onClose, onOpen, candidates }: {
  backend: WriterBackend;
  open: boolean;
  onClose(): void;
  onOpen(path: string): void;
  candidates: readonly string[];
}) {
  useLingui();
  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState<TemplateName>("article");
  const [style, setStyle] = useState<StyleId>(DEFAULT_STYLE);
  // The style follows the layout (IEEE's for the IEEE paper) until one is chosen by hand.
  const [styleChosen, setStyleChosen] = useState(false);
  const chooseLayout = (layout: TemplateName) => {
    setTemplate(layout);
    const own = layoutStyle(layout);
    if (own && STYLES.some((s) => s.id === own)) setStyle(own as StyleId);
    else if (!styleChosen) setStyle(DEFAULT_STYLE);
  };
  const [creating, setCreating] = useState(false);
  const [starter, setStarter] = useState(false);
  const [notePath, setNotePath] = useState("");
  const [adopting, setAdopting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [untitled, setUntitled] = useState(false);
  const [adoptOpen, setAdoptOpen] = useState(false);
  const titleField = useRef<HTMLInputElement>(null);
  // One name per new manuscript: a retry re-sends it, so the manuscript lands once.
  const intent = useRef(crypto.randomUUID());
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<QuartoImportResult | null>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [importNote, setImportNote] = useState<string | null>(null);
  // React has no prop for the directory picker.
  useEffect(() => { folderInput.current?.setAttribute("webkitdirectory", ""); });

  useEffect(() => {
    if (open) titleField.current?.focus();
  }, [open]);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creating || adopting) return;
    if (!title.trim()) {
      setUntitled(true);
      titleField.current?.focus();
      return;
    }
    setCreating(true);
    setProblem(null);
    try {
      const created = await backend.createManuscript({ title: title.trim(), template, style, starter, intent: intent.current });
      if (created.ok) {
        intent.current = crypto.randomUUID();
        onOpen(created.value);
      }
      else {
        setProblem(created.message);
        signalMdbaseMark("error");
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : t`Could not create the manuscript. Please try again.`);
      signalMdbaseMark("error");
    } finally {
      setCreating(false);
    }
  };

  /** Asks, in the click, to add the project's files, then opens the picker. */
  const chooseProject = (input: React.RefObject<HTMLInputElement | null>) => {
    if (creating || adopting || importing) return;
    setProblem(null);
    setImportNote(null);
    const asking = backend.allowFileWrites?.(t`Writer adds a Quarto project's images, bibliographies and extensions to this collection.`);
    if (!asking) { input.current?.click(); return; }
    void asking.then((access) => {
      if (!access.ok) { setProblem(access.message); return; }
      if (access.value === "cancelled") {
        setImportNote(t`File access was cancelled. Choose the project again to import it.`);
        return;
      }
      // Refused: the import goes ahead and lists the files to copy in.
      if (access.value === "declined") setImportNote(t`Writer was not allowed to add files, so it will list the project's files for you to copy in.`);
      if (hasUserActivation()) input.current?.click();
      else setImportNote((note) => note ?? t`Writer can now add the project's files. Choose the project again.`);
    });
  };

  const importProject = async (files: FileList | null, kind: "zip" | "folder") => {
    const list = [...(files ?? [])];
    const first = list[0];
    if (!first || creating || adopting || importing) return;
    setImporting(true);
    setProblem(null);
    try {
      const project = kind === "zip" ? await zipProject(first) : await folderProject(list);
      const result = await importQuarto(backend, project, kind === "zip" ? first.name : (first.webkitRelativePath.split("/")[0] ?? ""), intent.current);
      intent.current = crypto.randomUUID();
      if (result.problems.length) setImported(result);
      else onOpen(result.path);
    } catch (error) {
      setProblem(error instanceof UserFacingError ? error.message : t`Could not import the project. Please try again.`);
      signalMdbaseMark("error");
    } finally {
      setImporting(false);
      if (zipInput.current) zipInput.current.value = "";
      if (folderInput.current) folderInput.current.value = "";
    }
  };

  const adopt = async (event: React.FormEvent) => {
    event.preventDefault();
    const path = notePath.trim();
    if (!path || creating || adopting) return;
    setAdopting(true);
    setProblem(null);
    try {
      const adopted = await backend.adoptManuscript(path);
      if (adopted.ok) onOpen(adopted.value);
      else {
        setProblem(adopted.message);
        signalMdbaseMark("error");
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : t`Could not use the note as a manuscript. Please try again.`);
      signalMdbaseMark("error");
    } finally {
      setAdopting(false);
    }
  };

  return (
      <Dialog
        open={open}
        onClose={() => {
          onClose();
          setAdoptOpen(false);
          setUntitled(false);
          setProblem(null);
          setImported(null);
          setImportNote(null);
        }}
        title={t`New manuscript`}
        className="new-dialog"
      >
        <form className="new-manuscript" onSubmit={(e) => void create(e)}>
          <div className="span-2"><label><Trans>Title</Trans>
            <input
              ref={titleField}
              className="mdbase-field"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setUntitled(false);
              }}
              placeholder={t`On the formation of coral reefs`}
              aria-invalid={untitled || undefined}
              aria-describedby={untitled ? "new-title-problem" : undefined}
              autoFocus
            />
          </label>
          {untitled && <span id="new-title-problem" className="field-problem severity-error"><Trans>Give the manuscript a title; it can be changed later.</Trans></span>}</div>
          <div className="span-2 layout-choice">
            <span className="field-label"><Trans>Layout</Trans></span>
            <LayoutGallery label={t`Layout`} value={template} onChange={chooseLayout} />
          </div>
          <label><Trans>
            Citation style
            <Select aria-label={t`Citation style`} value={style} options={styleOptions()} onChange={(s) => { setStyle(s); setStyleChosen(true); }} />
          </Trans></label>
          <label className="span-2 starter-option"><Trans><input type="checkbox" checked={starter} onChange={(event) => setStarter(event.target.checked)} /> Include a worked example of citations, figures and chapters</Trans></label>
          <button className="mdbase-button is-primary" type="submit" disabled={creating || adopting}>
            {creating ? t`Creating…` : t`Create manuscript`}
          </button>
        </form>
        {adoptOpen ? (
          <>
            <div className="or-divider" role="separator"><span><Trans>or use a note you already have</Trans></span></div>
            <form className="adopt-note" onSubmit={(e) => void adopt(e)}>
              <NotePicker notes={candidates} value={notePath} onChange={setNotePath} />
              <button className="mdbase-button" type="submit" disabled={creating || adopting || !candidates.includes(notePath)}>
                {adopting ? t`Updating…` : t`Use as manuscript`}
              </button>
            </form>
            <p className="muted small"><Trans>Adds the manuscript type to a note with no type. Its text and location stay as they are.</Trans></p>
          </>
        ) : (
          candidates.length > 0 && (
            <p className="adopt-offer">
              <button type="button" className="text-button" onClick={() => setAdoptOpen(true)}><Trans>
                Use a note you already have…
              </Trans></button>
            </p>
          )
        )}
        {backend.importManuscript && (imported ? (
          <div className="import-result" role="status">
            <p><Trans>The project was imported. Writer could not carry over everything:</Trans></p>
            <ul>{imported.problems.map((p) => <li key={p}>{p}</li>)}</ul>
            <button type="button" className="mdbase-button is-primary" onClick={() => onOpen(imported.path)}><Trans>Open the manuscript</Trans></button>
          </div>
        ) : (
          <>
            <div className="or-divider" role="separator"><span><Trans>or import a Quarto project</Trans></span></div>
            <div className="import-quarto">
              <button type="button" className="mdbase-button" disabled={creating || adopting || importing} onClick={() => chooseProject(zipInput)}>
                {importing ? t`Importing…` : t`Choose a zip file…`}
              </button>
              <button type="button" className="mdbase-button" disabled={creating || adopting || importing} onClick={() => chooseProject(folderInput)}><Trans>Choose a folder…</Trans></button>
              <input ref={zipInput} type="file" accept=".zip,application/zip" hidden aria-label={t`Quarto project zip file`} onChange={(e) => void importProject(e.target.files, "zip")} />
              <input ref={folderInput} type="file" hidden aria-label={t`Quarto project folder`} onChange={(e) => void importProject(e.target.files, "folder")} />
            </div>
            <p className="muted small"><Trans>The document and each .qmd file it includes become records; a book becomes a thesis that embeds its chapters. Writer does not run code cells.</Trans></p>
            {importNote && <p className="muted small" role="status">{importNote}</p>}
          </>
        ))}
        {problem && <p className="problem" role="alert">{problem}</p>}
      </Dialog>
  );
}

const draftContext = (d: { path: string; manuscript?: { path: string; title: string } | null | undefined }) =>
  d.manuscript && d.manuscript.path !== d.path ? t`in ${d.manuscript.title} · ` : "";
const wordsLabel = (words: number | undefined) => words === undefined ? null : countLabel(words, "word");

/**
 * Words in the manuscript's chapter records, including nested chapters.
 * Reader quotations leave the traversal at the same boundary as in the workspace.
 */
async function chapterWords(
  read: (path: string) => Promise<Result<string>>,
  records: ChapterRecords,
  paths: readonly (string | null)[],
  quotations: ReadonlySet<string>,
  seen: Set<string>,
): Promise<number> {
  let total = 0;
  for (const path of paths) {
    if (!path || seen.has(path) || quotations.has(path)) continue;
    seen.add(path);
    const body = await read(path);
    if (!body.ok) continue;
    const nested = await records(path, chapterEmbeds(body.value).map((embed) => embed.target));
    total += wordCount(body.value) + await chapterWords(read, records, nested, quotations, seen);
  }
  return total;
}

/** The records embeds written in `from` lead to, in order: null for one that leads nowhere (or could not be asked). */
type ChapterRecords = (from: string, targets: readonly string[]) => Promise<(string | null)[]>;

/** Asks the collection where embeds lead, remembering each answer for the folder it was asked from. */
function chapterResolver(backend: WriterBackend): ChapterRecords {
  const known = new Map<string, Promise<string | null>>();
  return async (from, targets) => {
    const folder = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
    const key = (target: string) => `${folder}\n${target}`;
    const asked = [...new Set(targets.filter((target) => !known.has(key(target))))];
    if (asked.length) {
      const answers = backend.resolveLinks(from, asked.map((target) => linkOccurrence(target, true)));
      asked.forEach((target, i) => known.set(key(target), answers.then((r) => {
        const answer = r.ok ? r.value[i] : null;
        return answer?.kind === "record" ? answer.path : null;
      }, () => null)));
    }
    return Promise.all(targets.map((target) => known.get(key(target))!));
  };
}

/** Finds a note by its name or folder; the notes listed are the closest matches. */
function NotePicker({ notes, value, onChange }: { notes: readonly string[]; value: string; onChange(path: string): void }) {
  useLingui();
  const [query, setQuery] = useState("");
  const listId = useId();
  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = words.length ? notes.filter((p) => words.every((w) => `${noteName(p)} ${p}`.toLowerCase().includes(w))) : notes;
    return found.slice(0, NOTES_SHOWN);
  }, [notes, query]);
  const more = notes.length > NOTES_SHOWN && matches.length === NOTES_SHOWN;
  return (
    <div className="note-picker">
      <label><Trans>
        Note
        <input className="mdbase-field" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t`Find a note by name or folder`} aria-controls={notes.length ? listId : undefined} />
      </Trans></label>
      {notes.length === 0 ? (
        <p className="muted small"><Trans>No other notes in this collection.</Trans></p>
      ) : (
        <ul id={listId} className="note-list" aria-label={t`Notes`}>
          {matches.map((p) => {
            const folder = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
            return (
              <li key={p}>
                <button type="button" className="note-option" aria-pressed={p === value} onClick={() => onChange(p)} title={p}>
                  <span className="note-name">{noteName(p)}</span>
                  {folder && <span className="note-folder">{folder}</span>}
                </button>
              </li>
            );
          })}
          {!matches.length && <li className="muted small">{t`No note matches “${query}”.`}</li>}
          {more && <li className="muted small"><Trans>Type to find others.</Trans></li>}
        </ul>
      )}
    </div>
  );
}

/** Row overflow menu with destructive document actions. */
function DocumentRowMenu({ onDelete }: { onDelete(): void }) {
  useLingui();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="mdbase-icon-button is-small manuscript-row-more"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={t`Document actions`}
        title={t`Document actions`}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreIcon />
      </button>
      <Popover
        open={open}
        id={id}
        trigger={trigger}
        width={200}
        label={t`Document actions`}
        align="end"
        focus={`[role="menuitem"]:not(:disabled)`}
        onClose={(refocus) => {
          setOpen(false);
          if (refocus) trigger.current?.focus();
        }}
      >
        <button
          type="button"
          role="menuitem"
          className="menu-item is-danger"
          onClick={() => {
            setOpen(false);
            trigger.current?.focus();
            onDelete();
          }}
        >
          <Trans>Delete document…</Trans>
        </button>
      </Popover>
    </>
  );
}

/** The manuscript opened last: pick up where writing stopped, and see how far it is against a goal. */
function ContinueCard({ backend, manuscript, words, chapter, goal, onGoal, onOpen, onDelete }: { backend: WriterBackend; manuscript: ManuscriptSummary; words: number | undefined; chapter?: string | undefined; goal: number | null; onGoal(goal: number | null): void; onOpen(): void; onDelete(): void }) {
  useLingui();
  const [chapterTitle, setChapterTitle] = useState<string>();
  useEffect(() => {
    setChapterTitle(undefined);
    if (!chapter) return;
    let live = true;
    void (async () => {
      let result = await backend.records.open(chapter, { autosave: false });
      if (!result.ok && live) {
        await backend.flushChanges?.();
        if (!live) return;
        result = await backend.records.open(chapter, { autosave: false });
      }
      return result;
    })().then(result => {
      if (!result) return;
      if (!result.ok) return;
      if (live) setChapterTitle(recordTitle({ path: chapter, snapshot: result.value.session.getSnapshot() }, chapter));
      result.value.release();
    });
    return () => { live = false; };
  }, [backend, chapter]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal ? String(goal) : "");
  const goalId = useId();
  const [previousGoal, setPreviousGoal] = useState(goal);
  if (previousGoal !== goal) {
    setPreviousGoal(goal);
    setDraft(goal ? String(goal) : "");
  }
  const progress = goal && words !== undefined ? Math.min(1, words / goal) : null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(draft.replace(/[^\d]/g, ""));
    onGoal(Number.isFinite(n) && n > 0 ? n : null);
    setEditing(false);
  };
  return (
    <section className="continue-card" aria-labelledby={`${goalId}-title`}>
      <div className="continue-text">
        <span className="muted small"><Trans>Continue writing</Trans></span>
        <h2 id={`${goalId}-title`} className="continue-title">{manuscript.title}</h2>
        <span className="muted small">
          {[chapterTitle, wordsLabel(words), manuscript.modified ? t`edited ${relativeTime(manuscript.modified)}` : null].filter(Boolean).join(" · ")}
          {goal && words !== undefined && <><Trans> · {Math.round((words / goal) * 100)}% of {formatNumber(goal)}</Trans></>}
        </span>
        {progress !== null && <span className="continue-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label={t`Progress to the word goal`}><span style={{ width: `${progress * 100}%` }} /></span>}
        {editing ? (
          <form className="goal-form" onSubmit={submit}>
            <label>
              <span className="visually-hidden"><Trans>Word goal</Trans></span>
              <input className="mdbase-field" inputMode="numeric" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t`Words, e.g. 8000`} autoFocus />
            </label>
            <button type="submit" className="mdbase-button is-small"><Trans>Set goal</Trans></button>
            {goal && <button type="button" className="text-button is-quiet" onClick={() => { onGoal(null); setEditing(false); }}><Trans>Remove</Trans></button>}
            <button type="button" className="text-button is-quiet" onClick={() => setEditing(false)}><Trans>Cancel</Trans></button>
          </form>
        ) : (
          <button type="button" className="text-button is-quiet continue-goal" onClick={() => setEditing(true)}>{goal ? t`Change the word goal` : t`Set a word goal`}</button>
        )}
      </div>
      <div className="continue-actions">
        <button type="button" className="mdbase-button is-primary" data-path={manuscript.path} onClick={onOpen}><Trans>
          <PenIcon />
          Continue
          <ChevronRight className="chevron" />
        </Trans></button>
        <DocumentRowMenu onDelete={onDelete} />
      </div>
    </section>
  );
}
