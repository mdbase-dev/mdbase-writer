import { Trans, Plural } from "@lingui/react/macro";
import { problemDetails, recordProblem } from "../backend/index-problem.js";
import { MetadataNotice } from "./MetadataNotice.js";
import { TechnicalDetails } from "./TechnicalDetails.js";
import { t as translate, plural as icuPlural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { personName, when } from "@mdbase-dev/ui/comments";
import { CommentComposer, CommentsPanel, openCommentCount, type CommentDrafts, type PendingComment as PanelPending } from "@mdbase-dev/ui/comments-panel";
// An open manuscript: the top bar's title, status and actions; a sidebar with
// the outline and sources; the editor and the typeset preview side by side
// (either can be hidden, and the split between them dragged).
import { blockQuotation, sourceAnnotation } from "@mdbase-writer/core/annotations";
import { themePreferences, type ThemePreference } from "@mdbase-dev/ui/theme";
import { memo, useCallback, useContext, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";

import type { BlockPosition, SourceMark, WriterDiagnostic } from "../compile/protocol.js";
import type { ChapterCards } from "../editor/chapter-cards.js";
import { Editor, type EditorHandle, type RetainedEditor } from "../editor/Editor.js";
import { calloutSnippet, equationSnippet, figureSnippet, pagebreakSnippet, proofSnippet, subfiguresSnippet, tableSnippet, theoremSnippet, type Snippet } from "../editor/snippets.js";
import type { InsertCommand } from "../editor/slash.js";
import type { SelectionAction } from "../editor/selection-bar.js";
import { authorYear } from "../editor/library-search.js";
import { referenceAtOffset, referenceOffsets, type EditorInsight, type FollowTarget } from "../editor/insight.js";
import { Preview, type PreviewView } from "../preview/Preview.js";
import { recordWordCount } from "../words.js";
import { formatNumber, intlLocale } from "../i18n/presentation.js";
import { diagnosticMessage } from "../i18n/diagnostics.js";
import { discoveredDiagnostics, sourceKeys, type CommentDraft, type ManuscriptWorkspace } from "../workspace/workspace.js";
import { hasUserActivation } from "../workspace/file-access.js";
import { CommandPalette } from "@mdbase-dev/ui/command-palette";
import { Dialog } from "@mdbase-dev/ui/dialog";
import { useOverlay } from "@mdbase-dev/ui/overlay";
import { Popover } from "./Popover.js";
import {
  AlertIcon,
  BooksIcon,
  ChatIcon,
  CheckIcon,
  ChevronDown,
  ChevronLeft,
  CloseIcon,
  DownloadIcon,
  EditorOnly,
  GearIcon,
  InsertIcon,
  MinusIcon,
  MoreIcon,
  OutlineIcon,
  PageIcon,
  PenIcon,
  PlusIcon,
  SidebarIcon,
  SplitIcon,
  SplitVerticalIcon,
} from "./icons.js";
import { readerSourceHref } from "../apps.js";
import { UserFacingError } from "../async.js";
import { zip } from "../export/zip.js";
import { wordStyles, type WordStyles } from "../export/word-styles.js";
import { CompareDialog, type Comparison } from "./CompareDialog.js";
import { DeleteDocumentDialog } from "./DeleteDocumentDialog.js";
import { ExportReview, type PendingExport } from "./ExportReview.js";
import { clampSidebar, clampSplit, DEFAULT_LAYOUT, gridFor, loadLayout, nextZoom, saveLayout, SIDEBAR_MAX, SIDEBAR_MIN, type Layout, type SidebarTab, type View } from "./layout.js";
import { styleName, templateName } from "./names.js";
import { anchorsFor, ThreadPlacement, type PlacedThread } from "./comments.js";
import { CommentSigning } from "./CommentSigning.js";
import { headingAt, headings } from "./outline.js";
import type { CommentAnchorCard } from "@mdbase-dev/ui/comment-anchors";
import type { CitationSite } from "./SourcesPanel.js";
import { ManuscriptSearch, type SearchRequest } from "./ManuscriptSearch.js";
import { OutlinePanel } from "./OutlinePanel.js";
import { ProblemsStrip } from "./ProblemsStrip.js";
import { shortcutLabel, type Command } from "@mdbase-dev/ui/command-palette";
import { ConnectLayout } from "@mdbase-dev/ui/screens";
import { signalMdbaseMark, useMdbaseMarkBusy } from "@mdbase-dev/ui/mark-activity";
import { SaveNotice, saveToneSignal } from "@mdbase-dev/ui/save-notice";
import { FeedbackButton, useFeedback } from "@mdbase-dev/ui/feedback";
import { plural as countLabel, recordTitle, STATE_TONE, workspaceSaveNotice } from "./records.js";
import { ConnectionNoticeContext } from "./connection-notice.js";
import { Settings, type SettingsFocus } from "./Settings.js";
import { ManuscriptStats } from "./stats.js";
import { SourcesPanel, type SourcesRequest } from "./SourcesPanel.js";
import { placeInsertion } from "./insertion.js";
import { InTopbar, ThemeChoice } from "./topbar.js";
import { signalFailure, signalResult } from "./mark.js";
import { recentManuscripts, recordOpened, rememberUsedCollection, removeRecent, setWordGoal, type WritingPosition } from "./recent.js";
import { Shortcuts } from "./Shortcuts.js";

/** Which part a phone shows. */
type Pane = "outline" | "write" | "preview";
/** A passage chosen to comment on or suggest an edit to, or (without a draft) a whole record. */
interface PendingComment {
  readonly kind: "comment" | "suggest";
  readonly record: string;
  readonly draft?: CommentDraft;
}

interface Notice {
  readonly cancelExport?: () => void;
  readonly retryExport?: boolean;
  readonly details?: string | undefined;
  readonly text: string;
  readonly tone: "busy" | "ok" | "problem";
}

function useWorkspaceNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (notice?.tone !== "ok") return;
    const timer = setTimeout(() => setNotice(null), 2400);
    return () => clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice] as const;
}

type ExportFormat = "pdf" | "docx" | "bundle";
const EXPORT_NAME: Record<ExportFormat, string> = { pdf: "PDF", docx: "Word", get bundle() { return translate`Quarto project`; } };
const EXPORT_KEY = "mdbase-writer:export";
/** The format the Export button makes: the one used last (in this browser). */
function loadExportFormat(): ExportFormat {
  try {
    const saved = localStorage.getItem(EXPORT_KEY);
    return saved === "docx" || saved === "bundle" ? saved : "pdf";
  } catch {
    return "pdf";
  }
}
function saveExportFormat(format: ExportFormat): void {
  try {
    localStorage.setItem(EXPORT_KEY, format);
  } catch {
    // Storage may be blocked; the button then starts from PDF next time.
  }
}

const NO_DIAGNOSTICS: readonly WriterDiagnostic[] = [];
/** How long typing pauses before problems on the line being typed are shown. */
const SETTLE_MS = 1500;
/** How long the first open waits for the other chapters before showing the editor without them. */
const FIRST_OPEN_HOLD_MS = 1500;
const NO_POSITIONS: readonly BlockPosition[] = [];
const NO_MARKS: readonly SourceMark[] = [];
const INSERTION_SPECS: readonly Omit<InsertCommand, "run">[] = [
  { id: "citation", get label() { return translate`Citation`; }, syntax: "[@citekey, p. 12]", get keywords() { return translate`cite source reference`; } },
  { id: "footnote", get label() { return translate`Footnote`; }, syntax: "[^1] … with its text at the end", get keywords() { return translate`note`; } },
  { id: "crossref", get label() { return translate`Cross-reference`; }, syntax: "@sec-intro, @fig-plan", get keywords() { return translate`refer section figure table label`; } },
  { id: "figure", get label() { return translate`Figure from an image…`; }, syntax: "![Caption](figures/plan.png){#fig-plan}", get keywords() { return translate`image picture photo upload`; } },
  { id: "table", get label() { return translate`Table`; }, syntax: "| … | … | with : Caption {#tbl-x}", get keywords() { return translate`grid columns rows`; } },
  { id: "equation", get label() { return translate`Equation`; }, syntax: "$$ … $$ {#eq-x}", get keywords() { return translate`math formula display`; } },
  { id: "subfigures", get label() { return translate`Figures side by side`; }, syntax: "::: {#fig-x layout-ncol=2} … :::", get keywords() { return translate`subfigures panels images layout`; } },
  { id: "theorem", get label() { return translate`Theorem`; }, syntax: "::: {#thm-x} … :::", get keywords() { return translate`lemma definition proposition corollary`; } },
  { id: "proof", get label() { return translate`Proof`; }, syntax: "::: {.proof} … :::", get keywords() { return translate`qed`; } },
  { id: "callout", get label() { return translate`Callout`; }, syntax: "::: {.callout-note #nte-x} … :::", get keywords() { return translate`note tip warning box`; } },
  { id: "pagebreak", get label() { return translate`Page break`; }, syntax: "{{< pagebreak >}}", get keywords() { return translate`new page`; } },
];

const THEME_NAME: Record<ThemePreference, string> = { get system() { return translate`System`; }, get light() { return translate({ message: "Light", context: "color theme" }); }, get dark() { return translate({ message: "Dark", context: "color theme" }); } };

const VIEW_ORDER: readonly View[] = ["both", "write", "preview"];
const SIDEBAR_TABS: readonly SidebarTab[] = ["outline", "sources", "comments"];
const TAB_NAME: Record<SidebarTab, string> = { get outline() { return translate`Outline`; }, get sources() { return translate`Sources`; }, get comments() { return translate`Comments`; } };
/** Whether the window is laid out for a phone (one pane at a time). */
function useNarrow(maxWidth = 900): boolean {
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && matchMedia(`(max-width: ${maxWidth}px)`).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const query = matchMedia(`(max-width: ${maxWidth}px)`);
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [maxWidth]);
  return narrow;
}
const VIEW_NAME: Record<View, string> = { get both() { return translate`Editor and preview`; }, get write() { return translate`Editor only`; }, get preview() { return translate`Preview only`; } };

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const isMod = (e: KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);
/** Typing a "?" into a field or the editor is text, not a request for help. */
const isTextEntry = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest("input, textarea, [contenteditable='true']"));

/** True once `flag` has held for `delay` ms, so a quick flicker of work never shows. */
function useSustained(flag: boolean, delay: number): boolean {
  const [held, setHeld] = useState(false);
  const [observed, setObserved] = useState(flag);
  if (observed !== flag) {
    setObserved(flag);
    setHeld(false);
  }
  useEffect(() => {
    if (!flag) return;
    const t = setTimeout(() => setHeld(true), delay);
    return () => clearTimeout(t);
  }, [flag, delay]);
  return flag && observed && held;
}

export function WorkspaceView({ workspace, since, onClose }: { workspace: ManuscriptWorkspace; /** When this manuscript was last opened here, so what others wrote since can be marked. */ since?: string | undefined; onClose(force?: boolean, create?: boolean): void }) {
  const { i18n } = useLingui();
  const interfaceLocale = i18n.locale;
  const snap = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const { reportError } = useFeedback();
  const failedSaves = useRef(new Set<string>());
  useEffect(() => {
    if (snap.phase === "failed") reportError({ code: "source_open_failed" });
  }, [snap.phase, reportError]);
  useEffect(() => {
    if (snap.previewProblem) reportError({ code: "preview_failed" });
  }, [snap.previewProblem, reportError]);
  useEffect(() => {
    const failed = new Set([...snap.records].filter(([, view]) => view.snapshot.state === "error" && !/cancel|abort|supersed/u.test(view.snapshot.problem?.code ?? "")).map(([path]) => path));
    if ([...failed].some((path) => !failedSaves.current.has(path))) reportError({ code: "save_failed" });
    failedSaves.current = failed;
  }, [snap.records, reportError]);
  // Most typesets finish between keystrokes; saying so each time only flickers.
  const slowCompile = useSustained(snap.compiling, 600);
  const [selection, setSelection] = useState({ path: workspace.main, opening: false });
  const active = selection.path;
  const navigation = useRef(0);
  const openedChapter = useRef(false);
  const [pane, setPane] = useState<Pane>("write");
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const lower = useOverlay<HTMLDivElement>(layout.lowerTab !== null);
  const lastLowerTab = useRef<SidebarTab>(layout.lowerTab ?? "comments");
  if (layout.lowerTab) lastLowerTab.current = layout.lowerTab;
  const lowerTab = layout.lowerTab ?? lastLowerTab.current;
  const narrow = useNarrow();
  const compactSave = useNarrow(1200);
  const [notice, setNotice] = useWorkspaceNotice();
  const [exportNotice, setExportNotice] = useWorkspaceNotice();
  const exporting = exportNotice?.tone === "busy";
  useMdbaseMarkBusy((exporting || notice?.tone === "busy") && "stream");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocus | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>(loadExportFormat);
  const [moreOpen, setMoreOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const themeChoice = useContext(ThemeChoice);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sourcesRequest, setSourcesRequest] = useState<SourcesRequest | null>(null);
  const sourceQuery = useRef("");
  const [previewView, setPreviewView] = useState<PreviewView | null>(null);
  const reportPreviewView = useCallback((view: PreviewView) => {
    setPreviewView(previous => previous?.page === view.page && previous.pages === view.pages && previous.scale === view.scale ? previous : view);
  }, []);
  const scale = layout.zoom === "fit" ? previewView?.scale ?? 1 : layout.zoom;
  const zoomLabel = useMemo(() => formatNumber(scale, { style: "percent", maximumFractionDigits: 0 }), [scale, interfaceLocale]);
  const [cursor, setCursor] = useState<{ record: string; offset: number } | null>(null);
  const [pendingComment, setPendingComment] = useState<PendingComment | null>(null);
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const editor = useRef<EditorHandle | null>(null);
  useLayoutEffect(() => () => editor.current?.rememberPosition(), []);
  const [problemAnnouncement, setProblemAnnouncement] = useState<{ message: string; sequence: number } | null>(null);
  const [editorStates] = useState(() => new Map<string, RetainedEditor>());
  const [position] = useState(() => recentManuscripts(workspace.namespace).find(entry => entry.path === workspace.main)?.position);
  const savePosition = useCallback((position: WritingPosition) => recordOpened(workspace.namespace, workspace.main, undefined, undefined, position.path === workspace.main ? undefined : position.path, position), [workspace]);
  const [comparisonPath, setComparisonPath] = useState<string | null>(null);
  const [leaveProblem, setLeaveProblem] = useState<{ message: string; create: boolean } | null>(null);
  const [savingBeforeLeave, setSavingBeforeLeave] = useState(false);
  const [pendingExport, setPendingExport] = useState<PendingExport | null>(null);
  const exportJob = useRef<AbortController | null>(null);
  const lastExport = useRef<ExportFormat>(exportFormat);
  useEffect(() => () => exportJob.current?.abort(), []);
  const revealRequest = useRef<{ record: string; offset: number; to?: number; focus?: boolean } | { record: string; marked: true } | null>(null);
  /** Where the writer was before a jump took them elsewhere. */
  const [leftFrom, setLeftFrom] = useState<{ record: string; label: string } | null>(null);
  const [backShown, setBackShown] = useState(false);
  /** Where the last jump put the cursor: jumping on from there is still the same excursion. */
  const landed = useRef<{ record: string; offset: number } | null>(null);
  const searchQuery = useRef("");
  const [searchRequest, setSearchRequest] = useState<SearchRequest | null>(null);
  const cursorTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const grid = useRef<HTMLDivElement>(null);
  const motionLayout = useRef({ view: layout.view, sidebar: layout.sidebar, active });
  const sidebarAnimation = useRef<Animation | null>(null);
  useLayoutEffect(() => () => sidebarAnimation.current?.cancel(), []);
  useLayoutEffect(() => {
    const previous = motionLayout.current;
    motionLayout.current = { view: layout.view, sidebar: layout.sidebar, active };
    if (narrow) sidebarAnimation.current?.cancel();
    if (!grid.current?.dataset["ready"]) return;
    const paneChanged = previous.view !== layout.view;
    const sidebarChanged = previous.sidebar !== layout.sidebar;
    if (!paneChanged && !sidebarChanged && previous.active === active) return;
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    if (media.matches) { sidebarAnimation.current?.cancel(); return; }
    if (sidebarChanged && !narrow) {
      const element = grid.current.querySelector(".outline");
      const interrupted = sidebarAnimation.current?.playState === "running" || sidebarAnimation.current?.pending;
      const from = element && interrupted ? getComputedStyle(element).opacity : String(Number(previous.sidebar));
      sidebarAnimation.current?.cancel();
      sidebarAnimation.current = element?.animate([{ opacity: from }, { opacity: Number(layout.sidebar) }], {
        duration: layout.sidebar ? 160 : 120, easing: "cubic-bezier(.22,1,.36,1)",
      }) ?? null;
      if (sidebarAnimation.current) sidebarAnimation.current.startTime = document.timeline.currentTime;
    }
    const proseChanged = paneChanged || previous.active !== active;
    const animations = [...(!proseChanged || (paneChanged && layout.view === "preview") ? [] : grid.current.querySelectorAll<HTMLElement>(paneChanged ? ".write" : ".editor"))].map(element => element.animate(
      paneChanged ? [{ opacity: .7, transform: "translateX(6px)" }, { opacity: 1, transform: "none" }] : [{ opacity: .8 }, { opacity: 1 }],
      { duration: paneChanged ? 160 : 120, easing: "cubic-bezier(.22,1,.36,1)" },
    ));
    const cancel = () => { animations.forEach(animation => animation.cancel()); sidebarAnimation.current?.cancel(); };
    media.addEventListener("change", cancel);
    return () => { animations.forEach(animation => animation.cancel()); media.removeEventListener("change", cancel); };
  }, [layout.view, layout.sidebar, active, narrow]);
  // Where the cursor is now (the cursor state above trails it slightly), and
  // whether typing has paused, for holding back problems on the line being typed.
  const [liveCursor, setLiveCursor] = useState<{ record: string; offset: number } | null>(null);
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const setLayout = useCallback((change: (l: Layout) => Layout) => {
    setLayoutState((l) => {
      const next = change(l);
      saveLayout(next);
      return next;
    });
  }, []);
  const toggleLivePreview = useCallback(() => setLayout((l) => ({ ...l, livePreview: !l.livePreview })), [setLayout]);
  const restoreEditorScroll = useRef<(() => void) | undefined>(undefined);
  const toggleSidebar = useCallback(() => {
    restoreEditorScroll.current = editor.current?.captureScroll();
    setLayout(current => ({ ...current, sidebar: !current.sidebar }));
  }, [setLayout]);
  useLayoutEffect(() => {
    restoreEditorScroll.current?.();
    restoreEditorScroll.current = undefined;
  }, [layout.sidebar]);
  const setView = useCallback((view: View) => {
    setLayout(current => ({ ...current, view }));
    requestAnimationFrame(() => { if (view === "preview") grid.current?.querySelector<HTMLElement>(".preview")?.focus(); else editor.current?.focus(); });
  }, [setLayout]);
  const findInChapter = useCallback(() => {
    flushSync(() => {
      setPane("write");
      if (!narrow && layout.view === "preview") setLayout(current => ({ ...current, view: "write" }));
    });
    requestAnimationFrame(() => editor.current?.search());
  }, [narrow, layout.view, setLayout]);
  const setSidebarTab = useCallback((tab: SidebarTab) => {
    // The lower panel never repeats the upper: the two swap.
    setLayout((l) => ({ ...l, tab, lowerTab: l.lowerTab === tab ? l.tab : l.lowerTab }));
  }, [setLayout, workspace.main]);
  const setLowerTab = useCallback((lowerTab: SidebarTab | null) => setLayout((l) => ({ ...l, lowerTab: lowerTab === l.tab ? null : lowerTab })), [setLayout]);
  const toggleLower = useCallback(() => setLayout((l) => ({ ...l, lowerTab: l.lowerTab ? null : l.tab === "comments" ? "outline" : "comments" })), [setLayout]);

  const order = workspace.readingOrder();
  const citationNavRef = useRef({ order, snap, cursor, active });
  useLayoutEffect(() => { citationNavRef.current = { order, snap, cursor, active }; }, [order, snap, cursor, active]);
  // The first chapter shows complete: chosen once the collection says which
  // records the chapters are (never the manuscript's own text first), with its
  // word count and references to other chapters already known. A collection
  // slower than FIRST_OPEN_HOLD_MS gets the editor anyway; once shown, it stays.
  const [holdExpired, setHoldExpired] = useState(false);
  const [shownFirst, setShownFirst] = useState(false);
  useEffect(() => {
    setHoldExpired(false);
    setShownFirst(false);
    const timer = setTimeout(() => setHoldExpired(true), FIRST_OPEN_HOLD_MS);
    return () => clearTimeout(timer);
  }, [workspace]);
  // Counts and lookups over every record's text trail typing slightly (deferred).
  const records = useDeferredValue(snap.records);
  const choosingChapter = !openedChapter.current && snap.indexLoad.phase !== "failed" && workspace.chaptersPending();
  // The count reads the deferred records: wait for those.
  const readingChapters = order.some(path => !records.has(path) && !snap.recordProblems.has(path));
  const holding = !shownFirst && !holdExpired && (choosingChapter || readingChapters);
  const activeView = selection.opening || holding ? undefined : snap.records.get(active);
  useLayoutEffect(() => { if (!shownFirst && activeView && !selection.opening) setShownFirst(true); }, [shownFirst, activeView, selection.opening]);
  // Controls animate only once the first chapter has painted without them.
  useLayoutEffect(() => {
    if (!shownFirst && !holdExpired) return;
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { if (grid.current) grid.current.dataset["ready"] = "true"; }); });
    return () => cancelAnimationFrame(frame);
  }, [shownFirst, holdExpired]);
  const editorReadOnly = !activeView || activeView.snapshot.state === "deleted" || snap.recoveredDrafts.has(active);
  // Leaving a workspace drops its pending navigation, including the first
  // chapter it was opening, so the next mount must be free to open it again.
  useLayoutEffect(() => () => { navigation.current++; openedChapter.current = false; }, [workspace]);
  const setActive = useCallback((path: string, reveal: typeof revealRequest.current = null) => {
    // Without a place to show, a chapter opens where it was left, not at the last jump into it.
    revealRequest.current = reveal;
    const request = ++navigation.current;
    if (workspace.isEditing(path)) {
      void workspace.activateChapter(path);
      setSelection(previous => previous.path === path && !previous.opening ? previous : { path, opening: false });
      return;
    }
    // A quick acquisition can switch editors in one commit. Surface a slow
    // acquisition without leaving the outline selection stuck on the old row.
    const timer = setTimeout(() => {
      if (navigation.current === request) setSelection({ path, opening: true });
    }, 120);
    void workspace.activateChapter(path).then(opened => {
      clearTimeout(timer);
      if (navigation.current !== request) return;
      // Install the editor in the same turn that releases the previous lease.
      if (opened) flushSync(() => setSelection({ path, opening: false }));
      else {
        const problem = `${path} (${workspace.getSnapshot().recordProblems.get(path)})`;
        setNotice({ tone: "problem", text: translate`Chapter could not be loaded: ${problem}` });
        motionLayout.current.active = workspace.main;
        void workspace.activateChapter(workspace.main);
        setSelection({ path: workspace.main, opening: false });
      }
    });
  }, [workspace]);
  useLayoutEffect(() => {
    if (snap.phase !== "ready" || snap.indexLoad.phase === "loading" || openedChapter.current) return;
    // Which records the chapters are is the collection's answer: wait for it
    // (a collection that cannot answer leaves the index failed, and the manuscript opens).
    if (snap.indexLoad.phase === "ready" && workspace.chaptersPending()) return;
    openedChapter.current = true;
    if (workspace.hasUnsavedChanges()) return;
    const chapters = workspace.chapterPaths();
    const last = recentManuscripts(workspace.namespace).find(entry => entry.path === workspace.main)?.chapter;
    const initialChapter = last && (last === workspace.main || chapters.includes(last)) ? last : chapters.find(chapter => chapter !== null) ?? workspace.main;
    // A chapter the manuscript lists is opening or open unless it has a problem.
    // The index that names it can arrive just before its text does: go to it
    // now, and the editor says "Opening…" until the text is here.
    motionLayout.current.active = initialChapter;
    // Say "Opening…" rather than paint the manuscript's own text first.
    if (!workspace.isEditing(initialChapter)) setSelection({ path: initialChapter, opening: true });
    setActive(initialChapter);
  }, [workspace, snap.phase, snap.indexLoad.phase, snap.links, setActive]);
  useLayoutEffect(() => {
    if (narrow && pane === "write") editor.current?.focus();
  }, [pane, narrow]);
  const { indexLoad, libraryLoad, annotationsLoad, assetProblems, recordProblems } = snap;
  const compileDiagnostics = snap.result?.diagnostics ?? NO_DIAGNOSTICS;
  const dependencyDiagnostics = useMemo(() => assetProblems.size || recordProblems.size ? workspace.dependencyDiagnostics() : NO_DIAGNOSTICS,
    [workspace, indexLoad, assetProblems, recordProblems, snap.records, snap.recordIndex, snap.fileIndex, interfaceLocale]);
  const allDiagnostics = useMemo(() => [...discoveredDiagnostics(compileDiagnostics, { indexLoad, libraryLoad, annotationsLoad }), ...dependencyDiagnostics]
    .map(d => ({ ...d, message: diagnosticMessage(d.message, d.copy) })), [compileDiagnostics, indexLoad, libraryLoad, annotationsLoad, dependencyDiagnostics, interfaceLocale]);
  // A citation or label half typed is not a problem yet: problems on the line
  // being typed wait until typing pauses or the cursor leaves the line.
  const diagnostics = useMemo(() => {
    const at = liveCursor;
    const body = at && typing ? snap.records.get(at.record)?.snapshot.body : undefined;
    if (!at || body === undefined) return allDiagnostics;
    const from = body.lastIndexOf("\n", at.offset - 1) + 1;
    const end = body.indexOf("\n", at.offset);
    const to = end < 0 ? body.length : end;
    const shown = allDiagnostics.filter((d) => d.field || d.record !== at.record || d.from < from || d.from > to);
    return shown.length === allDiagnostics.length ? allDiagnostics : shown;
  }, [allDiagnostics, typing, snap.records, liveCursor]);
  // Problems on the line being typed, held back until typing pauses.
  const heldProblems = allDiagnostics.length - diagnostics.length;
  const byRecord = useMemo(() => {
    const map = new Map<string, WriterDiagnostic[]>();
    // Problems with a setting belong to the settings dialog, not to a line of the body.
    for (const d of diagnostics) if (!d.field) map.set(d.record, [...(map.get(d.record) ?? []), d]);
    return map;
  }, [diagnostics]);


  const incomplete = Boolean(workspace.firstUnavailableChapter()) || order.some(path => !records.has(path));
  const [statsCache] = useState(() => new ManuscriptStats());
  const stats = useMemo(() => statsCache.derive(order, records, snap.library), [statsCache, records, snap.library, order]);
  const libraryByKey = useMemo(() => new Map(snap.library.map(entry => [entry.key, entry])), [snap.library]);
  const completion = useMemo(
    () => ({ library: snap.library, labels: snap.result?.labels ?? [], recordPaths: snap.recordPaths, cited: stats.cited }),
    [snap.library, snap.result?.labels, snap.recordPaths, stats.cited],
  );
  const insight = useMemo<EditorInsight>(
    () => ({
      library: libraryByKey,
      references: new Map((snap.result?.references ?? []).map((r) => [r.key, r.text])),
      labels: stats.labels,
      image: (target) => workspace.imageUrl(target, active),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- images redraw as their bytes load (assetVersion) and resolve from the active record
    [workspace, libraryByKey, snap.result?.references, stats.labels, snap.assetVersion, snap.fileIndex, active],
  );

  // Threads on the manuscript's records, placed in their (slightly deferred) text.
  const [threadPlacement] = useState(() => new ThreadPlacement());
  const placed = useMemo(
    () => threadPlacement.place(snap.comments, order, (path) => records.get(path)?.snapshot.body, { answers: snap.links, record: (from, occurrence) => workspace.linkedRecord(from, occurrence) }),
    [threadPlacement, snap.comments, records, snap.links, order],
  );
  // Threads are placed again after every edit, but the editor's anchors follow
  // edits themselves: it is only given new ones when they change.
  const nextAnchors = anchorsFor(placed, active);
  const anchorKey = JSON.stringify([active, nextAnchors]);
  const [shownAnchors, setShownAnchors] = useState({ key: anchorKey, anchors: nextAnchors });
  if (shownAnchors.key !== anchorKey) {
    setShownAnchors({ key: anchorKey, anchors: nextAnchors });
  }
  const anchors = shownAnchors.key === anchorKey ? shownAnchors.anchors : nextAnchors;

  const showComments = useCallback(() => {
    setLayout((l) => (l.sidebar && (l.tab === "comments" || l.lowerTab === "comments") ? l : { ...l, sidebar: true, tab: "comments", lowerTab: l.lowerTab === "comments" ? l.tab : l.lowerTab }));
    setPane("outline");
  }, [setLayout]);

  /** Starts a comment (or a suggestion) on the editor's selection; with nothing to anchor to, on the whole record. */
  const startComment = useCallback((kind: PendingComment["kind"]) => {
    const view = snap.records.get(active);
    if (!view || view.snapshot.state === "deleted") return;
    const selection = editor.current?.selection();
    setPendingComment(selection && selection.text ? { kind, record: active, draft: { record: active, body: selection.text, from: selection.from, to: selection.to } } : { kind: "comment", record: active });
    setActiveComment(null);
    // The comment is written beside its passage.
    setLayout((l) => (l.view === "preview" ? { ...l, view: "both" } : l));
    showComments();
  }, [snap.records, active, showComments, setLayout]);

  const anchorCard = useCallback((id: string): CommentAnchorCard | null => {
    const hit = placed.find((p) => p.thread.root.path === id);
    if (!hit) return null;
    const { root, replies } = hit.thread;
    return {
      kind: root.motivation === "editing" ? "suggestion" : "comment",
      author: personName(root.createdBy, snap.people) ?? translate`Unsigned`,
      when: when(root.createdAt, intlLocale()),
      text: root.text || (root.suggestion ? translate`Replace with “${root.suggestion.replacement}”` : ""),
      replies: replies.filter((r) => !r.deletedAt).length,
    };
  }, [placed, snap.people]);
  // Where each record's open threads are anchored, for the outline's quiet counts.
  const commentOffsets = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const p of placed) {
      if (p.thread.root.status !== "open" || !p.at || p.at === "whole") continue;
      const offsets = map.get(p.record);
      if (offsets) offsets.push(p.at.from);
      else map.set(p.record, [p.at.from]);
    }
    return map;
  }, [placed]);
  const openThreads = useMemo(() => placed.filter((p) => p.thread.root.status === "open"), [placed]);

  const manuscriptTitle = recordTitle(snap.records.get(workspace.main), workspace.main);
  const states = [...snap.records.values()].map((r) => r.snapshot.state);
  if (snap.pendingSettings) states.push("unsaved");
  const overall = states.find((s) => STATE_TONE[s] === "attention") ?? states.find((s) => s === "saved_on_device") ?? states.find((s) => STATE_TONE[s] !== "saved") ?? "saved";
  const collectionNotice = useContext(ConnectionNoticeContext);
  const confirmed = overall === "saved" && snap.records.size > 0 && !snap.draftProblem && !snap.recoveredDrafts.size
    && [...snap.records.values()].every(({ snapshot }) => !snapshot.dirty && snapshot.record.state.state === "confirmed");
  const connection = collectionNotice === "retained_rejection" ? (confirmed ? null : "sync_delayed") : collectionNotice;
  const locallySaved = !snap.pendingSettings && !snap.draftProblem && [...snap.records.values()].every(record => !record.snapshot.dirty || record.localSaved);
  const saveNotice = workspaceSaveNotice(overall, snap.recoveredDrafts.size > 0, connection, locallySaved);
  const writeTone = workspaceSaveNotice(overall, snap.recoveredDrafts.size > 0, null, locallySaved).tone;
  const previousSaveTone = useRef(writeTone);
  const [hasSaved, setHasSaved] = useState(false);
  useEffect(() => {
    setHasSaved(saveNotice.tone === "saved" && saveToneSignal(previousSaveTone.current, writeTone) === "saved");
    if (writeTone !== "saved" || saveNotice.tone === "saved") previousSaveTone.current = writeTone;
  }, [writeTone, saveNotice.tone]);
  const saveLabel = compactSave ? saveNotice.shortLabel ?? saveNotice.label : saveNotice.label;

  useEffect(() => {
    document.title = `${manuscriptTitle} · mdbase writer`;
  }, [manuscriptTitle]);

  const showSetting = useCallback((field: SettingsFocus["field"]) => {
    setSettingsOpen(true);
    setSettingsFocus((f) => ({ field, nonce: (f?.nonce ?? 0) + 1 }));
  }, []);

  // The preview follows the cursor's block (after the cursor rests briefly).
  const onCursor = useCallback((offset: number, docChanged = false) => {
    // Only typing can suppress a diagnostic on the current line.
    if (docChanged || typing) setLiveCursor({ record: active, offset });
    clearTimeout(cursorTimer.current);
    cursorTimer.current = setTimeout(() => setCursor(previous => previous?.record === active && previous.offset === offset ? previous : { record: active, offset }), 120);
  }, [active, typing]);
  useEffect(() => () => {
    clearTimeout(cursorTimer.current);
    clearTimeout(typingTimer.current);
  }, []);
  const positions = snap.result?.positions;
  const follow = useMemo(() => {
    if (!cursor || !positions) return undefined;
    let hit: BlockPosition | undefined;
    for (const p of positions) if (p.record === cursor.record && p.offset <= cursor.offset && (!hit || p.offset >= hit.offset)) hit = p;
    return hit;
  }, [cursor, positions]);

  /** Puts the editor on screen before something is written, or the cursor moved, in it. */
  const showEditor = useCallback(() => {
    flushSync(() => {
      setPane("write");
      setLayout((l) => (l.view === "preview" ? { ...l, view: "both" } : l));
    });
  }, [setLayout]);
  /** Remembers where the writer is before the editor moves to `offset`, unless that is already in view. */
  const leavePlace = useCallback((record: string, offset: number) => {
    const { active, snap } = citationNavRef.current;
    const handle = editor.current;
    const body = snap.records.get(active)?.snapshot.body;
    if (!handle || body === undefined || (record === active && handle.onScreen(offset))) return;
    const { from, text } = handle.selection();
    const at = landed.current;
    const browsing = leftFrom && at?.record === active && at.offset === from;
    if (!browsing) {
      const looking = handle.markPlace();
      if (looking === null) return;
      setLeftFrom({ record: active, label: headingAt(headings(text), looking)?.text ?? recordTitle(snap.records.get(active), active) });
    }
    setBackShown(true);
  }, [leftFrom]);
  const goBack = useCallback(() => {
    if (!leftFrom || !citationNavRef.current.order.includes(leftFrom.record)) return;
    setLeftFrom(null);
    landed.current = null;
    showEditor();
    if (leftFrom.record === citationNavRef.current.active && editor.current) editor.current.returnToPlace();
    else setActive(leftFrom.record, { record: leftFrom.record, marked: true });
  }, [leftFrom, showEditor, setActive]);

  /** Shows `offset` in its record (selecting up to `to`, when given); focus goes to the editor unless `focus` is false. */
  const jump = useCallback((record: string, offset: number, options?: { to?: number; focus?: boolean }) => {
    leavePlace(record, offset);
    landed.current = { record, offset };
    // On a phone the editor replaces the sidebar only when it is to take focus.
    if (options?.focus !== false) showEditor();
    else setLayout((l) => (l.view === "preview" ? { ...l, view: "both" } : l));
    setCursor({ record, offset });
    const request = { record, offset, ...options };
    if (record === citationNavRef.current.active && editor.current) {
      revealRequest.current = request;
      editor.current.reveal(offset, options);
    } else setActive(record, request);
  }, [leavePlace, showEditor, setLayout, setActive]);
  const selectThread = useCallback((p: PlacedThread) => {
    setActiveComment(p.thread.root.path);
    if (p.at && p.at !== "whole") jump(p.record, p.at.from);
    else if (p.record !== active) jump(p.record, 0);
  }, [active, jump]);

  // Stable handlers, so the editor and preview only render when what they show changes.
  const onEditorChange = useCallback((text: string) => {
    openedChapter.current = true;
    // Writing at the new place settles the writer there, except in a footnote's text: it belongs to the place they left.
    if (backShown) {
      const from = editor.current?.selection().from ?? 0;
      if (!text.startsWith("[^", text.lastIndexOf("\n", from - 1) + 1)) setBackShown(false);
    }
    workspace.setBody(active, text);
    setTyping(true);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(false), SETTLE_MS);
  }, [workspace, active, backShown]);
  const onEditorAnchor = useCallback((id: string) => {
    setActiveComment(id);
    showComments();
  }, [showComments]);
  const onPreviewJump = useCallback((p: BlockPosition) => jump(p.record, p.offset), [jump]);
  const openChapter = useCallback((path: string) => {
    setActive(path);
    setPane("write");
  }, [setActive]);
  const moveChapter = useCallback((from: number, to: number) => workspace.moveChapter(from, to), [workspace]);
  const addChapter = useCallback(async (title: string, intent: string) => signalFailure(await workspace.addChapter(title, intent)), [workspace]);
  const renameChapter = useCallback(async (path: string, title: string) => signalFailure(await workspace.renameChapter(path, title)), [workspace]);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const retryPreview = useCallback(() => { void workspace.retryPreview(); }, [workspace]);
  const closeWritingDialog = useCallback((close: () => void) => {
    flushSync(close);
    // Native dialog focus restoration can leave the DOM selection in the
    // dismissed dialog. Synchronize it before the next keystroke, while
    // respecting other openers such as the More menu button.
    const handle = editor.current;
    const focused = document.activeElement;
    if (focused?.matches(".cm-content") && handle?.scroller().contains(focused)) handle.focus();
  }, []);
  const closePalette = useCallback(() => closeWritingDialog(() => setPaletteOpen(false)), [closeWritingDialog]);
  const closeShortcuts = useCallback(() => closeWritingDialog(() => setShortcutsOpen(false)), [closeWritingDialog]);

  const onEditorReady = useCallback((handle: EditorHandle) => {
    editor.current = handle;
    const request = revealRequest.current;
    if (request?.record === active) {
      if ("marked" in request) handle.returnToPlace();
      else handle.reveal(request.offset, request);
    } else {
      handle.focus();
    }
  }, [active]);

  const showSources = useCallback((key?: string) => {
    setLayout((l) => (l.sidebar && l.tab === "sources" ? l : { ...l, sidebar: true, tab: "sources" }));
    setPane("outline");
    setSourcesRequest((r) => ({ ...(key ? { key } : {}), nonce: (r?.nonce ?? 0) + 1 }));
  }, [setLayout]);

  /** Sources, searching for a short passage (a name, a title) or afresh for a longer one. */
  const citePassage = useCallback((passage: string) => {
    const words = passage.replace(/[*_`“”"‘’()[\]{}.,;:!?]/g, " ").trim().split(/\s+/).filter(Boolean);
    setLayout((l) => (l.sidebar && l.tab === "sources" ? l : { ...l, sidebar: true, tab: "sources" }));
    setPane("outline");
    setSourcesRequest((r) => ({ query: words.length <= 4 ? words.join(" ") : "", nonce: (r?.nonce ?? 0) + 1 }));
  }, [setLayout]);

  const onSelectionAction = useCallback((action: SelectionAction, selected: string) => {
    if (action === "cite") citePassage(selected);
    else startComment(action);
  }, [citePassage, startComment]);

  // A bibliography entry shows its source; a citation note also goes to its citation in the text.
  const onPreviewSource = useCallback((mark: SourceMark) => {
    if (mark.record !== undefined && mark.offset !== undefined) jump(mark.record, mark.offset, { focus: false });
    showSources(mark.keys[0]);
  }, [jump, showSources]);

  const showSearch = useCallback(() => {
    setLayout((l) => (l.sidebar && l.tab === "outline" ? l : { ...l, sidebar: true, tab: "outline" }));
    setPane("outline");
    setSearchRequest((r) => ({ nonce: (r?.nonce ?? 0) + 1 }));
  }, [setLayout]);

  const onFollow = useCallback((target: FollowTarget) => {
    if (target.kind === "label") jump(target.target.record, target.target.offset);
    else showSources(target.key);
  }, [jump, showSources]);

  // The next or previous open comment, in reading order from the cursor (F7 / Shift-F7).
  const stepComment = useCallback((direction: 1 | -1) => {
    const { order, cursor, active } = citationNavRef.current;
    const located = openThreads.filter((p) => p.at && p.at !== "whole");
    if (!located.length) return;
    const here = cursor ?? { record: active, offset: -1 };
    const rank = (record: string, offset: number) => order.indexOf(record) * 1e9 + offset;
    const at = rank(here.record, here.offset);
    const pos = (p: PlacedThread) => rank(p.record, (p.at as { from: number }).from);
    const next = direction > 0
      ? located.find((p) => pos(p) > at) ?? located[0]
      : [...located].reverse().find((p) => pos(p) < at) ?? located[located.length - 1];
    if (next) { setActiveComment(next.thread.root.path); jump(next.record, (next.at as { from: number }).from); showComments(); }
  }, [openThreads, jump, showComments]);

  // Where a source is cited, named by section, for the Sources panel.
  const sitesFor = useCallback((key: string): readonly CitationSite[] => {
    const out: CitationSite[] = [];
    const seen = new Set<string>();
    for (const record of order) {
      const body = snap.records.get(record)?.snapshot.body ?? "";
      const list = headings(body);
      for (const offset of referenceOffsets(body, key)) {
        const heading = headingAt(list, offset);
        const id = `${record}:${heading?.offset ?? -1}`;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ record, offset, name: heading?.text ?? recordTitle(snap.records.get(record), record) });
      }
    }
    return out;
  }, [order, snap.records]);

  // Where the manuscript already quotes a highlight: embedded, or written out (in running text or as a block quote).
  const quotedAt = useMemo(() => {
    const embeds = new Map<string, { record: string; offset: number }>();
    for (const record of order) {
      const body = snap.records.get(record)?.snapshot.body ?? "";
      for (const embed of body.matchAll(/!\[\[([^\]|#\n]+)/g)) {
        const path = workspace.embeddedRecord(record, (embed[1] ?? "").trim());
        if (path && snap.annotationPaths.has(path) && !embeds.has(path)) embeds.set(path, { record, offset: embed.index });
      }
    }
    const known = new Map<string, CitationSite | null>();
    const named = (record: string, offset: number): CitationSite => {
      const body = snap.records.get(record)?.snapshot.body ?? "";
      return { record, offset, name: headingAt(headings(body), offset)?.text ?? recordTitle(snap.records.get(record), record) };
    };
    return (annotation: { path: string; quote: string | null }): CitationSite | null => {
      const cached = known.get(annotation.path);
      if (cached !== undefined) return cached;
      let site: CitationSite | null = null;
      const embedded = embeds.get(annotation.path);
      const words = (annotation.quote ?? "").trim().split(/\s+/).filter(Boolean);
      if (embedded) site = named(embedded.record, embedded.offset);
      else if (words.length >= 3) {
        // Line breaks, and the markers of a block quote, may fall between any two words.
        const passage = new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(?:\\s|>)+"));
        for (const record of order) {
          const found = passage.exec(snap.records.get(record)?.snapshot.body ?? "");
          if (found) { site = named(record, found.index); break; }
        }
      }
      known.set(annotation.path, site);
      return site;
    };
  }, [order, snap.records, snap.links, snap.annotationPaths]);

  // The next or previous citation of a source, in reading order from the cursor.
  const stepCitation = useCallback((key: string, direction: 1 | -1) => {
    const { order, snap, cursor, active } = citationNavRef.current;
    const uses = order.flatMap((record) => referenceOffsets(snap.records.get(record)?.snapshot.body ?? "", key).map((offset) => ({ record, offset })));
    if (!uses.length) return;
    const here = cursor ?? { record: active, offset: -1 };
    const rank = (record: string, offset: number) => order.indexOf(record) * 1e9 + offset;
    const at = rank(here.record, here.offset);
    const next =
      direction > 0
        ? uses.find((u) => rank(u.record, u.offset) > at) ?? uses[0]
        : [...uses].reverse().find((u) => rank(u.record, u.offset) < at) ?? uses[uses.length - 1];
    if (next) jump(next.record, next.offset + 1);
  }, [jump]);

  // The cited source under the cursor, for the sources list.
  const citedAtCursor = useMemo(() => {
    if (!cursor) return null;
    const key = referenceAtOffset(snap.records.get(cursor.record)?.snapshot.body ?? "", cursor.offset);
    return key && stats.cited.has(key) ? key : null;
  }, [cursor, snap.records, stats.cited]);

  const mainBody = snap.records.get(workspace.main)?.snapshot.body;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recomputed when the manuscript's body, the index or the annotations change
  const chapters = useMemo(() => workspace.chapterPaths(), [workspace, mainBody, snap.recordPaths, snap.annotationPaths, records]);
  const linkAnswers = snap.links;
  const cards = useMemo<ChapterCards>(() => {
    const keys = sourceKeys(snap.library);
    return {
      card(target) {
        const path = workspace.embeddedRecord(active, target);
        if (!path) return { path: null, title: target };
        const view = records.get(path);
        // An embedded annotation shows the quotation it renders (once loaded, and if it has one).
        const annotation = view && workspace.isQuotation(path) ? sourceAnnotation(path, view.snapshot.frontmatter, view.snapshot.body) : null;
        if (annotation?.quote) {
          const sourcePath = workspace.linkedRecord(annotation.path, annotation.source) ?? null;
          const key = sourcePath ? (keys.get(sourcePath) ?? null) : null;
          const entry = key ? libraryByKey.get(key) : undefined;
          const cite = entry ? [authorYear(entry) || entry.key, annotation.locator].filter(Boolean).join(", ") : "";
          const href = sourcePath && workspace.kind === "connect" ? readerSourceHref(sourcePath, path) : undefined;
          return { quotation: true, path, quote: annotation.quote, cite, detached: blockQuotation(key, annotation), ...(href ? { href } : {}) };
        }
        return { path, title: recordTitle(view, path), ...(view ? { words: recordWordCount(view) } : {}), problems: byRecord.get(path)?.length ?? 0 };
      },
      open(path) {
        setActive(path);
        setPane("write");
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isQuotation reads the annotations the snapshot holds
  }, [active, linkAnswers, records, byRecord, snap.library, libraryByKey, snap.annotationPaths, setActive]);
  const insertSource = useCallback((text: string) => {
    showEditor();
    const at = editor.current?.selection();
    if (!at) return;
    const placement = placeInsertion(text, at.text, at.from, at.to);
    if (placement.repeated) {
      if (editor.current?.onScreen(at.from)) editor.current.focus();
      else editor.current?.reveal(at.from);
      setNotice({ tone: "ok", text: translate`Already cited here.` });
    } else editor.current?.replace(placement.from, placement.to, placement.insert);
  }, [showEditor]);
  const figureInput = useRef<HTMLInputElement>(null);
  const labelSet = useMemo(() => new Set(snap.result?.labels ?? []), [snap.result?.labels]);
  const labels = useRef(labelSet);
  useLayoutEffect(() => { labels.current = labelSet; }, [labelSet]);
  /** Settles whether Writer may add images; call it in the user's gesture. False when it may not. */
  const allowImages = useCallback(async (): Promise<boolean> => {
    const access = await workspace.allowFileWrites(translate`Writer stores the images you add to a manuscript in this collection.`);
    if (!access.ok) { setNotice({ tone: "problem", text: access.message }); return false; }
    if (access.value === "declined") setNotice({ tone: "problem", text: translate`Writer was not allowed to add images to this collection.` });
    if (access.value === "cancelled") setNotice({ tone: "problem", text: translate`File access was cancelled. Try adding the image again.` });
    return access.value === "allowed";
  }, [workspace]);
  /** Stores each image in the collection and writes a figure for it at the cursor. */
  const addFigures = useCallback(async (files: readonly File[]) => {
    const insertion = editor.current?.trackBlockInsertion();
    try {
      if (!(await allowImages())) return;
      const skipped: string[] = [];
      for (const file of files) {
        setNotice({ tone: "busy", text: translate`Storing ${file.name}…` });
        const stored = signalFailure(await workspace.addFigure({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), type: file.type }, active));
        if (!stored.ok) {
          setNotice({ tone: "problem", text: [...skipped, translate`${file.name} could not be stored: ${stored.message}`].join(" ") });
          return;
        }
        if (!insertion?.insert(figureSnippet(stored.value.link, labels.current))) {
          skipped.push(translate`Stored ${stored.value.path}. The figure could not be inserted in ${active}.`);
          setNotice({ tone: "problem", text: skipped.join(" ") });
          continue;
        }
        showEditor();
        setNotice({ tone: "ok", text: translate`Stored ${stored.value.path}. Write the caption.` });
      }
    } finally {
      insertion?.release();
    }
  }, [workspace, allowImages, active, showEditor]);
  const insertFigure = useCallback(() => {
    if (!workspace.canStoreFiles) { setNotice({ tone: "problem", text: translate`Image upload is coming soon. Existing image links still work.` }); return; }
    // Asking may open Connect; the picker opens only while the click still counts.
    void allowImages().then((allowed) => {
      if (!allowed) return;
      if (hasUserActivation()) figureInput.current?.click();
      else setNotice({ tone: "ok", text: translate`Writer can now add images. Choose Figure from an image again.` });
    });
  }, [workspace, allowImages]);
  const insertSnippet = useCallback((snippet: Snippet) => { showEditor(); editor.current?.insertBlock(snippet); }, [showEditor]);
  const insertTable = useCallback(() => insertSnippet(tableSnippet(labelSet)), [insertSnippet, labelSet]);
  const insertEquation = useCallback(() => insertSnippet(equationSnippet(labelSet)), [insertSnippet, labelSet]);
  const insertReference = useCallback(() => { showEditor(); editor.current?.insert("@", { complete: true }); }, [showEditor]);
  const insertFootnote = useCallback(() => {
    showEditor();
    const handle = editor.current;
    if (!handle || editorReadOnly) return;
    // Its text is written at the end of the record; the place it is for stays a step away.
    landed.current = null;
    leavePlace(active, handle.selection().text.length);
    handle.insertFootnote();
  }, [showEditor, leavePlace, editorReadOnly, active]);
  /** What can be inserted, offered by "/" in the editor, the Insert menu and the command palette alike. */
  const canStoreFiles = workspace.canStoreFiles;
  const insertionSpecs = useMemo(() => INSERTION_SPECS.filter((spec) => spec.id !== "figure" || canStoreFiles), [canStoreFiles]);
  const runInsertion = useCallback((id: string) => {
    switch (id) {
      case "citation": showSources(); break;
      case "footnote": insertFootnote(); break;
      case "crossref": insertReference(); break;
      case "figure": insertFigure(); break;
      case "table": insertTable(); break;
      case "equation": insertEquation(); break;
      case "subfigures": insertSnippet(subfiguresSnippet(labelSet)); break;
      case "theorem": insertSnippet(theoremSnippet(labelSet)); break;
      case "proof": insertSnippet(proofSnippet()); break;
      case "callout": insertSnippet(calloutSnippet(labelSet)); break;
      case "pagebreak": insertSnippet(pagebreakSnippet()); break;
    }
  }, [showSources, insertFootnote, insertReference, insertFigure, insertTable, insertEquation, insertSnippet, labelSet]);
  const inserts = useMemo<readonly InsertCommand[]>(() => insertionSpecs.map((spec) => ({ ...spec, run: () => runInsertion(spec.id) })), [insertionSpecs, runInsertion, interfaceLocale]);
  const [insertOpen, setInsertOpen] = useState(false);
  const replyToThread = useCallback(async (thread: Parameters<typeof workspace.reply>[0], text: string) => signalResult(await workspace.reply(thread, text)), [workspace]);
  const changeComment = async (comment: Parameters<typeof workspace.changeComment>[0], change: Parameters<typeof workspace.changeComment>[1]) => signalResult(await workspace.changeComment(comment, change));
  const acceptSuggestion = useCallback(async (p: PlacedThread) => signalFailure(await workspace.acceptSuggestion(p.record, p.thread.root)), [workspace]);
  const [commentDrafts] = useState<CommentDrafts>(() => new Map());
  const sidebarPanel = useRef<HTMLDivElement>(null);
  const sidebarScroll = useRef(new Map<SidebarTab, number>());
  useEffect(() => {
    const panel = sidebarPanel.current;
    if (panel) panel.scrollTop = sidebarScroll.current.get(layout.tab) ?? 0;
  }, [layout.tab]);
  const sourceHref = useMemo(() => (workspace.kind === "connect" ? (e: { path: string }) => readerSourceHref(e.path) : undefined), [workspace]);

  // Problems in reading order, for F8 / Shift-F8.
  const bodyProblems = useMemo(
    () => diagnostics.filter((d) => !d.field).slice().sort((a, b) => order.indexOf(a.record) - order.indexOf(b.record) || a.from - b.from),
    [diagnostics, order],
  );
  const stepProblem = useCallback((direction: 1 | -1) => {
    if (!bodyProblems.length) {
      if (!diagnostics.length) {
        const message = snap.previewProblem || !snap.result || snap.compiling
          ? translate`Could not check manuscript problems`
          : translate`No manuscript problems`;
        setProblemAnnouncement(previous => ({ message, sequence: (previous?.sequence ?? 0) + 1 }));
      }
      return;
    }
    const here = cursor ?? { record: active, offset: -1 };
    const rank = (record: string, offset: number) => order.indexOf(record) * 1e9 + offset;
    const at = rank(here.record, here.offset);
    const next =
      direction > 0
        ? bodyProblems.find((d) => rank(d.record, d.from) > at) ?? bodyProblems[0]
        : [...bodyProblems].reverse().find((d) => rank(d.record, d.from) < at) ?? bodyProblems[bodyProblems.length - 1];
    if (next) jump(next.record, next.from);
  }, [bodyProblems, diagnostics, cursor, active, jump, order, snap.previewProblem, snap.result, snap.compiling]);

  const submitComment = useCallback(async (text: string, replacement?: string) => {
    if (!pendingComment) return { ok: true as const, value: null };
    const created = signalResult(await workspace.addComment(pendingComment.draft ?? { record: pendingComment.record }, text, replacement));
    if (created.ok) {
      setPendingComment(null);
      setActiveComment(created.value.path);
      editor.current?.reveal(pendingComment.draft?.to ?? 0, { focus: true });
    }
    return created;
  }, [pendingComment, workspace]);
  const bodyOf = useCallback((record: string) => snap.records.get(record)?.snapshot.body, [snap.records]);
  const titleOf = useCallback((record: string) => recordTitle(snap.records.get(record), record), [snap.records]);
  const panelPending = (pending: PendingComment): PanelPending => ({
    ...(pending.draft ? { quote: pending.draft.body.slice(pending.draft.from, pending.draft.to) } : {}),
    suggest: pending.kind === "suggest",
    on: titleOf(pending.record),
  });
  const fileStem = manuscriptTitle.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "manuscript";
  const download = (bytes: Uint8Array, type: string, name: string) => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };
  const exported = (name: string, problems: readonly string[]) => {
    const firstProblem = problems[0] ?? "";
    setExportNotice(
      problems.length
        ? { tone: "problem", retryExport: true, text: icuPlural(problems.length, { one: `Exported ${name} with # problem: ${firstProblem}`, other: `Exported ${name} with # problems: ${firstProblem}` }) }
        : { tone: "ok", text: translate`Exported ${name}.` },
    );
  };
  /** Preflight loads every dependency; no incomplete file downloads without consent. */
  const runExport = (format: ExportFormat, options: { includes?: boolean } = {}) => {
    if (exportJob.current || pendingExport || snap.phase !== "ready") return;
    lastExport.current = format;
    setExportFormat(format);
    saveExportFormat(format);
    const controller = new AbortController();
    exportJob.current = controller;
    setExportNotice({ tone: "busy", cancelExport, text: format === "docx" ? translate`Checking chapters and images, then making Word… (first use loads about 16 MB)` : translate`Checking chapters and images, then making ${EXPORT_NAME[format]}…` });
    void (async () => {
      try {
        const out = await (format === "pdf" ? workspace.exportPdf(controller.signal) : format === "docx" ? workspace.exportDocx(controller.signal) : workspace.exportBundle(controller.signal, options));
        controller.signal.throwIfAborted();
        if (!out.bytes) throw new UserFacingError("error" in out ? out.error ?? translate`Export failed.` : translate`Export failed.`);
        const type = format === "pdf" ? "application/pdf" : format === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/zip";
        const name = format === "bundle" ? `${fileStem} (Quarto).zip` : `${fileStem}.${format}`;
        if (out.problems.length) {
          setPendingExport({ bytes: out.bytes, type, name, problems: out.problems });
          setExportNotice(null);
        } else {
          download(out.bytes, type, name);
          exported(EXPORT_NAME[format], []);
          signalMdbaseMark("saved");
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          reportError({ code: "unknown_error" });
          setExportNotice(error instanceof UserFacingError
            ? { tone: "problem", retryExport: true, text: error.message, details: error.details }
            : { tone: "problem", retryExport: true, text: translate`Export failed.` });
          signalMdbaseMark("error");
        }
      } finally {
        if (exportJob.current === controller) exportJob.current = null;
      }
    })();
  };
  const cancelExport = () => {
    exportJob.current?.abort();
    exportJob.current = null;
    setExportNotice(null);
    setPendingExport(null);
  };
  const canExport: Record<ExportFormat, boolean> = { pdf: snap.phase === "ready", docx: snap.phase === "ready", bundle: snap.phase === "ready" };
  const downloadDrafts = () => download(zip(workspace.localDrafts()), "application/zip", `${fileStem} (local drafts).zip`);
  const requestClose = async (create = false) => {
    if (savingBeforeLeave) return;
    editor.current?.rememberPosition();
    setSavingBeforeLeave(true);
    const saved = await workspace.retrySave();
    setSavingBeforeLeave(false);
    if (saved.ok) { cancelExport(); onClose(true, create); }
    else setLeaveProblem({ message: saved.message, create });
  };
  const compared = comparisonPath ? snap.records.get(comparisonPath)?.snapshot : undefined;
  const recovered = comparisonPath ? snap.recoveredDrafts.get(comparisonPath) : undefined;
  const comparison: Comparison | null = comparisonPath && compared && (recovered || compared.remote) ? {
    path: comparisonPath, kind: recovered ? "draft" : "conflict",
    mine: recovered?.body ?? compared.body, theirs: recovered ? compared.body : compared.remote?.body ?? "",
    mineFields: recovered ? workspace.canonicalFields(recovered.frontmatter, compared.record.types) : compared.frontmatter,
    theirFields: recovered ? compared.frontmatter : workspace.canonicalFields(compared.remote?.frontmatter ?? {}, compared.remote?.types ?? []),
  } : null;
  const closeSettings = useCallback(() => {
    flushSync(() => { setSettingsOpen(false); setSettingsFocus(null); });
    if (narrow && pane !== "write") document.querySelector<HTMLButtonElement>(".bar .more-trigger")?.focus();
    else editor.current?.focus();
  }, [narrow, pane]);
  // Keyboard shortcuts (listed in the shortcuts dialog).
  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => {});
  useLayoutEffect(() => {
    shortcuts.current = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const mod = isMod(e);
    const blockingDialog = document.querySelector("dialog[open]:not([inert]):not(.settings-sheet), .settings-sheet:modal");
    if (mod && !e.shiftKey && e.key.toLowerCase() === "k" && (paletteOpen || !blockingDialog)) {
      e.preventDefault(); e.stopPropagation();
      if (paletteOpen) closePalette(); else setPaletteOpen(true);
      return;
    }
    if (mod && e.key === "/" && (shortcutsOpen || !blockingDialog)) {
      e.preventDefault(); e.stopPropagation();
      if (shortcutsOpen) closeShortcuts(); else setShortcutsOpen(true);
      return;
    }
    if (e.target instanceof Element && e.target.closest("dialog[open]:not(.settings-sheet), .settings-sheet:modal")) return;
    if (blockingDialog && e.key !== "F8") return;
    let handled = true;
    if (mod && !e.shiftKey && e.code === "Backslash") toggleSidebar();
    else if (mod && e.shiftKey && e.code === "Backslash") setView(VIEW_ORDER[(VIEW_ORDER.indexOf(layout.view) + 1) % VIEW_ORDER.length] as View);
    else if (mod && e.shiftKey && e.code === "KeyF") showSearch();
    else if (mod && e.shiftKey && e.code === "KeyE") showSources();
    else if (mod && e.shiftKey && e.code === "KeyM") showComments();
    else if (e.key === "F7" && !mod) stepComment(e.shiftKey ? -1 : 1);
    else if (mod && !e.shiftKey && e.key === ",") { if (settingsOpen) closeSettings(); else setSettingsOpen(true); }
    else if (mod && e.altKey && e.code === "KeyM") startComment("comment");
    else if (mod && e.altKey && e.code === "KeyS") startComment("suggest");
    else if (mod && e.altKey && e.code === "KeyF") insertFootnote();
    else if (mod && e.altKey && e.code === "KeyB") goBack();
    else if (mod && e.shiftKey && e.code === "KeyS") setExportOpen(true);
    else if (mod && !e.shiftKey && e.code === "KeyS") void workspace.retrySave().then(signalResult);
    else if (!mod && e.key === "?" && !isTextEntry(e.target)) setShortcutsOpen(true);
    else if (e.key === "F8" && !mod) stepProblem(e.shiftKey ? -1 : 1);
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
    };
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => shortcuts.current(e);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);

  const retryMetadata = useCallback(() => { void workspace.retryMetadata().catch(() => {}); }, [workspace]);
  const citedSources = useMemo(() => [...stats.cited.keys()].filter((key) => libraryByKey.has(key)).length, [stats.cited, libraryByKey]);
  const annotationHref = useMemo(() => (workspace.kind === "connect" ? (e: { path: string }, a: { path: string }) => readerSourceHref(e.path, a.path) : undefined), [workspace]);
  const sourcesPanel = (
    <SourcesPanel
      shown={(narrow ? pane === "outline" : layout.sidebar) && (layout.tab === "sources" || layout.lowerTab === "sources")}
      loadCounts={workspace.annotationCounts}
      quotedAt={quotedAt}
      annotationsUnread={workspace.setupStatus?.annotationsUnread === true}
      {...(annotationHref ? { annotationHref } : {})}
      savedQuery={sourceQuery}
      library={snap.library}
      cited={stats.cited}
      atCursor={citedAtCursor}
      loadAnnotations={workspace.annotationsForSource}
      loadAllAnnotations={workspace.allAnnotations}
      annotationVersion={snap.annotationVersion}
      loading={snap.libraryLoad.phase === "loading"}
      unavailable={snap.libraryLoad.phase === "failed"}
      notSetUp={workspace.setupStatus?.sources === false}
      annotationsNotSetUp={workspace.setupStatus?.annotations === false}
      canInsert={!editorReadOnly}
      onInsert={insertSource}
      onStepCitation={stepCitation}
      sitesFor={sitesFor}
      onJump={jump}
      {...(sourceHref ? { sourceHref } : {})}
      request={sourcesRequest}
    />
  );
  /** A sidebar panel's contents (Sources in the upper slot is rendered by the sidebar itself, kept mounted). */
  const panelFor = (tab: SidebarTab) =>
    tab === "sources" ? sourcesPanel : (
          tab === "outline" ? (
          <>
          {incomplete && <p className="muted small" role="status"><Trans>Search results and word counts are incomplete until all chapters load.</Trans></p>}
          <ManuscriptSearch
            savedQuery={searchQuery}
            order={order}
            records={records}
            recordTitle={titleOf}
            onGo={(hit, focus) => jump(hit.record, hit.from, { to: hit.to, focus })}
            request={searchRequest}
          >
            <OutlinePanel
              main={workspace.main}
              order={order}
              records={records}
              chapters={chapters}
              words={stats.words}
              byRecord={byRecord}
              active={active}
              cursor={cursor}
              onOpen={openChapter}
              onJump={jump}
              onMove={moveChapter}
              onAdd={addChapter}
              onRename={renameChapter}
              commentOffsets={commentOffsets}
            />
          </ManuscriptSearch>
          </>
      ) : workspace.setupStatus?.comments === false ? (
        <p className="muted pad"><Trans>Comments are not set up in this collection.</Trans></p>
      ) : (
        <CommentsPanel
          loading={snap.commentsLoad.phase === "loading" || snap.indexLoad.phase === "loading"}
          onRetry={() => void workspace.loadComments()}
          threads={placed}
          drafts={commentDrafts}
          people={snap.people}
          problem={snap.commentsProblem}
          active={activeComment}
          pending={pendingComment && !(pendingComment.draft && !narrow) ? panelPending(pendingComment) : null}
          since={since}
          {...(order.length > 1 ? { recordTitle: titleOf } : {})}
          hint={<Trans>Select a passage and press <kbd>{shortcutLabel("mod+alt+m")}</kbd> to comment, or <kbd>{shortcutLabel("mod+alt+s")}</kbd> to suggest an edit.</Trans>}
          notice={<>
            <CommentSigning people={snap.people} onCheck={() => workspace.refreshPeople()} {...(workspace.kind === "connect" ? { onReviewAccess: () => workspace.reviewIdentityAccess() } : {})} />
            {snap.commentsLoad.details && <TechnicalDetails details={snap.commentsLoad.details} />}
          </>}
          onSelect={(thread) => selectThread(thread as PlacedThread)}
          onSubmit={submitComment}
          onCancel={() => setPendingComment(null)}
          onReply={replyToThread}
          onChange={changeComment}
          onAccept={(thread) => acceptSuggestion(thread as PlacedThread)}
          onStart={() => {
            setPendingComment({ kind: "comment", record: active });
            setActiveComment(null);
          }}
        />
      )
    );

  if (snap.phase === "failed") {
    return (
      <ConnectLayout app="writer" title={translate`This manuscript could not be opened`} error={snap.problem}>
        {workspace.kind === "demo" && <p><Trans>Demo manuscripts reset on reload. Return to the demo manuscripts to start again.</Trans></p>}
        <FeedbackButton topic="problem" />
        {workspace.kind !== "demo" && <button className="mdbase-connect-action" type="button" onClick={() => void workspace.retryOpen()}><Trans>Retry opening</Trans></button>}
        {snap.draftProblem && <p role="alert">{snap.draftProblem}</p>}
        {snap.recoveredDrafts.size > 0 && <><p><Trans>A local draft is still available in this browser.</Trans></p><button type="button" className="mdbase-connect-action" onClick={downloadDrafts}><Trans>Download local drafts</Trans></button></>}
        <button className="mdbase-connect-action" type="button" onClick={() => onClose()}><Trans>
          Back to manuscripts
        </Trans></button>
      </ConnectLayout>
    );
  }

  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const timings = snap.result?.timings;
  const { columns, areas } = gridFor(layout);
  const commands: Command[] = paletteOpen || shortcutsOpen ? [
    ...order.map(path => ({ id: `chapter-${path}`, group: translate`Chapters`, label: recordTitle(snap.records.get(path), path), keywords: path, run: () => { setActive(path); setPane("write"); } })),
    { id: "find-chapter", group: translate`Manuscript`, label: translate`Find in chapter`, shortcut: "mod+f", run: findInChapter },
    { id: "save", group: translate`Manuscript`, label: translate`Save now`, shortcut: "mod+s", run: () => { void workspace.retrySave().then(signalResult); } },
    { id: "local-drafts", group: translate`Manuscript`, label: translate`Download local drafts`, keywords: translate`backup unsaved recovery`, run: downloadDrafts },
    { id: "add-chapter", group: translate`Manuscript`, label: translate`Add chapter`, run: () => { setLayout(current => ({ ...current, sidebar: true, tab: "outline" })); setPane("outline"); requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>(".outline .add-chapter")?.click()); } },
    { id: "settings", group: translate`Manuscript`, label: translate`Manuscript settings`, shortcut: "mod+,", run: () => setSettingsOpen(true) },
    { id: "search", group: translate`Manuscript`, label: translate`Search the manuscript`, shortcut: "mod+shift+f", keywords: translate`find all chapters`, run: showSearch },
    { id: "sources", group: translate`Manuscript`, label: translate`Find a source`, shortcut: "mod+shift+e", run: () => showSources() },
    { id: "back-to-place", group: translate`Manuscript`, label: translate`Back to where you were`, shortcut: "mod+alt+b", keywords: translate`return previous place jump`, run: goBack },
    { id: "next-problem", group: translate`Manuscript`, label: translate`Next problem`, shortcut: "F8", run: () => stepProblem(1) },
    { id: "previous-problem", group: translate`Manuscript`, label: translate`Previous problem`, shortcut: "shift+F8", run: () => stepProblem(-1) },
    { id: "manuscripts", group: translate`Manuscript`, label: translate`All manuscripts`, keywords: translate`back home close`, run: () => void requestClose() },
    { id: "new-manuscript", group: translate`Manuscript`, label: translate`New manuscript`, run: () => void requestClose(true) },
    ...(snap.records.get(workspace.main)?.snapshot.state !== "deleted" ? [{ id: "delete-document", group: translate`Manuscript`, label: translate`Delete document…`, keywords: translate`remove trash`, run: () => setDeleteOpen(true) }] : []),
    { id: "problems", group: translate`Manuscript`, label: problemsOpen ? translate`Hide problems` : translate`Show problems`, keywords: translate`errors warnings list`, run: () => setProblemsOpen(!problemsOpen) },
    { id: "bold", group: translate`Format`, label: translate`Bold`, shortcut: "mod+b", run: () => { showEditor(); editor.current?.format("bold"); } },
    { id: "italic", group: translate`Format`, label: translate`Italic`, shortcut: "mod+i", run: () => { showEditor(); editor.current?.format("italic"); } },
    { id: "code", group: translate`Format`, label: translate`Inline code`, run: () => { showEditor(); editor.current?.format("code"); } },
    { id: "link", group: translate`Format`, label: translate`Link`, shortcut: "mod+shift+k", run: () => { showEditor(); editor.current?.format("link"); } },
    { id: "edit-citation", group: translate`Format`, label: translate`Change the citation at the cursor`, shortcut: "alt+enter", keywords: translate`cite page locator source remove`, run: () => { showEditor(); editor.current?.editCitation(); } },
    ...insertionSpecs.map((spec) => ({ id: `insert-${spec.id}`, group: translate`Insert`, label: spec.label, detail: spec.syntax, keywords: spec.keywords, ...(spec.id === "footnote" ? { shortcut: "mod+alt+f" } : {}), run: () => runInsertion(spec.id) })),
    { id: "comment", group: translate`Comments`, label: translate`Comment on the selection`, shortcut: "mod+alt+m", run: () => startComment("comment") },
    { id: "suggest", group: translate`Comments`, label: translate`Suggest an edit to the selection`, shortcut: "mod+alt+s", keywords: translate`track changes`, run: () => startComment("suggest") },
    { id: "comments", group: translate`Comments`, label: translate`Show comments`, shortcut: "mod+shift+m", run: showComments },
    { id: "next-comment", group: translate`Comments`, label: translate`Next comment`, shortcut: "F7", run: () => stepComment(1) },
    { id: "previous-comment", group: translate`Comments`, label: translate`Previous comment`, shortcut: "shift+F7", run: () => stepComment(-1) },
    { id: "zoom-fit", group: translate`View`, label: translate`Fit to width`, run: () => setLayout(current => ({ ...current, zoom: "fit" })) },
    ...SIDEBAR_TABS.map(tab => ({ id: `tab-${tab}`, group: translate`View`, label: TAB_NAME[tab], run: () => { setLayout(current => ({ ...current, sidebar: true, tab })); setPane("outline"); } })),
    { id: "retry-preview", group: translate`View`, label: translate`Retry preview`, run: retryPreview },
    { id: "zoom-actual", group: translate`View`, label: translate`Actual size`, run: () => setLayout(current => ({ ...current, zoom: 1 })) },
    { id: "zoom-in", group: translate`View`, label: translate`Zoom in`, run: () => setLayout(current => ({ ...current, zoom: nextZoom(previewView?.scale ?? 1, 1) })) },
    { id: "zoom-out", group: translate`View`, label: translate`Zoom out`, run: () => setLayout(current => ({ ...current, zoom: nextZoom(previewView?.scale ?? 1, -1) })) },
    { id: "lower-panel", group: translate`View`, label: layout.lowerTab ? translate`Close the lower panel` : translate`Split sidebar`, keywords: translate`split stack outline comments sources`, run: toggleLower },
    { id: "sidebar", group: translate`View`, label: layout.sidebar ? translate`Hide the sidebar` : translate`Show the sidebar`, shortcut: "mod+\\", run: toggleSidebar },
    { id: "live-preview", group: translate`View`, label: layout.livePreview ? translate`Show Markdown as written` : translate`Read as the manuscript`, keywords: translate`source markup raw live preview chips`, run: toggleLivePreview },
    { id: "cycle-view", group: translate`View`, label: translate`Cycle editor and preview`, shortcut: "mod+shift+\\", run: () => setView(VIEW_ORDER[(VIEW_ORDER.indexOf(layout.view) + 1) % VIEW_ORDER.length]!) },
    ...VIEW_ORDER.filter((view) => view !== layout.view).map((view) => ({ id: `view-${view}`, group: translate`View`, label: VIEW_NAME[view], run: () => setView(view) })),
    ...(themeChoice
      ? themePreferences.filter((t) => t !== themeChoice.theme).map((t) => ({ id: `theme-${t}`, group: translate`View`, label: translate`${THEME_NAME[t]} theme`, keywords: translate`appearance dark light`, run: () => themeChoice.setTheme(t) }))
      : []),
    ...(snap.phase === "ready" ? [{ id: "export-pdf", group: translate`Export`, label: translate`Export PDF`, run: () => runExport("pdf") }] : []),
    { id: "export-docx", group: translate`Export`, label: translate`Export Word (DOCX)`, run: () => runExport("docx") },
    { id: "export-bundle", group: translate`Export`, label: translate`Export Quarto project (zip)`, keywords: translate`pandoc qmd`, run: () => runExport("bundle") },
    { id: "export-bundle-files", group: translate`Export`, label: translate`Export Quarto project with a file per chapter (zip)`, keywords: translate`pandoc qmd include`, run: () => runExport("bundle", { includes: true }) },
    { id: "export-menu", group: translate`Export`, label: translate`Choose export format`, shortcut: "mod+shift+s", run: () => setExportOpen(true) },
    { id: "shortcuts", group: translate`Help`, label: translate`Keyboard shortcuts`, shortcut: "mod+/", run: () => setShortcutsOpen(true) },
  ] : [];


  return (
    <main
      ref={grid}
      aria-labelledby="manuscript-title"
      className={`workspace pane-${pane} view-${layout.view}${layout.sidebar ? "" : " no-sidebar"}`}
      style={{ gridTemplateColumns: narrow ? undefined : columns, gridTemplateAreas: narrow ? undefined : areas }}
    >
      <div className="visually-hidden problem-announcement" aria-live="polite" aria-atomic="true">{problemAnnouncement && <span key={problemAnnouncement.sequence}>{problemAnnouncement.message}</span>}</div>
      <InTopbar>
        <div className="bar mdbase-settle-host">
          <button type="button" className="bar-back" onClick={() => void requestClose()} aria-disabled={savingBeforeLeave || undefined} aria-label={translate`Manuscripts`} title={translate`All manuscripts`}>
            <ChevronLeft />
            <span><Trans>Manuscripts</Trans></span>
          </button>
          <span className="bar-divider" aria-hidden="true" />
          <h1 id="manuscript-title" className="bar-title" title={manuscriptTitle}>{manuscriptTitle}</h1>
          {workspace.kind === "demo" && <span className="demo-identity" title={translate`Demo manuscripts reset on reload.`}><Trans>Demo</Trans></span>}
          <div className={`save-slot${hasSaved ? " has-saved" : ""}`}>
            {saveNotice.tone === writeTone
              ? <SaveNotice tone={writeTone} label={saveLabel} />
              : <span className={`mdbase-save-notice is-${saveNotice.tone}`} aria-live="polite">{saveLabel}</span>}
            {(connection === "sync_delayed" || connection === "outcome_unknown") && <button type="button" className="sync-status link small" onClick={downloadDrafts}><Trans>Download local drafts</Trans></button>}
            <span className="bar-words" title={translate`In the whole manuscript; citations, code and math are not counted`}>
              {incomplete ? "…" : countLabel(stats.words, "word")}
            </span>
          </div>
          <ProblemsButton
            checking={heldProblems > 0}
            diagnostics={diagnostics}
            open={problemsOpen}
            setOpen={setProblemsOpen}
          />
          <span className="bar-spacer" />
          <div className="bar-layout" role="group" aria-label={translate`Layout`}>
            <button
              type="button"
              className="mdbase-icon-button"
              aria-pressed={layout.sidebar}
              onClick={toggleSidebar}
              title={layout.sidebar ? translate`Hide the sidebar (${shortcutLabel("mod+\\")})` : translate`Show the sidebar (${shortcutLabel("mod+\\")})`}
              aria-label={translate`Sidebar`}
            >
              <SidebarIcon />
            </button>
            <div className="segmented icons" role="group" aria-label={translate`Editor and preview`}>
              {VIEW_ORDER.map((v) => {
                const Icon = v === "both" ? SplitIcon : v === "write" ? EditorOnly : PageIcon;
                return (
                  <button key={v} type="button" aria-pressed={layout.view === v} onClick={() => setView(v)} aria-label={VIEW_NAME[v]} title={translate`${VIEW_NAME[v]} (${shortcutLabel("mod+shift+\\")} cycles)`}>
                    <Icon />
                  </button>
                );
              })}
            </div>
          </div>
          <InsertMenu open={insertOpen} setOpen={setInsertOpen} commands={inserts} disabled={editorReadOnly} />
          <button type="button" className="mdbase-button keyboard-only" aria-label={translate`Settings`} aria-pressed={settingsOpen} onClick={() => (settingsOpen ? closeSettings() : setSettingsOpen(true))} title={translate`Title, authors, abstract, citation style, layout and language (${shortcutLabel("mod+,")})`}>
            <GearIcon />
            <span className="button-label"><Trans>Settings</Trans></span>
            {diagnostics.some((d) => d.field) && <span className="count tone-warning">{diagnostics.filter((d) => d.field).length}</span>}
          </button>
          <ExportMenu
            open={exportOpen}
            setOpen={setExportOpen}
            busy={exporting || Boolean(pendingExport)}
            format={exportFormat}
            can={canExport}
            wordStyles={snap.result ? wordStyles(snap.result.meta) : "own"}
            onExport={runExport}
          />
          <MoreMenu
            narrow={narrow}
            open={moreOpen}
            setOpen={setMoreOpen}
            onCommands={() => setPaletteOpen(true)}
            onShortcuts={() => setShortcutsOpen(true)}
            onSettings={openSettings}
            onFind={findInChapter}
            onExport={runExport}
            canExport={snap.phase === "ready" && !(exporting || Boolean(pendingExport))}
            onDelete={() => setDeleteOpen(true)}
            canDelete={snap.records.get(workspace.main)?.snapshot.state !== "deleted"}
            {...(themeChoice ? { theme: themeChoice.theme, onTheme: themeChoice.setTheme } : {})}
          />
        </div>
      </InTopbar>

      <MetadataNotice states={[indexLoad, libraryLoad, annotationsLoad]} onRetry={retryMetadata} />
      <aside className={`outline${layout.lowerTab ? " has-lower" : ""}`} style={{ "--sidebar-split": `${layout.sidebarSplit}fr`, "--sidebar-lower": `${1 - layout.sidebarSplit}fr` } as React.CSSProperties} aria-label={translate`Manuscript sidebar`} inert={narrow ? pane !== "outline" : !layout.sidebar} aria-hidden={(narrow ? pane !== "outline" : !layout.sidebar) || undefined}>
        <SidebarTabs
          tab={layout.tab}
          onTab={setSidebarTab}
          sources={citedSources}
          comments={openThreads.length}
          commentsTitle={openCommentCount(placed)}
          split={layout.lowerTab !== null}
          onSplit={toggleLower}
        />
        <div ref={sidebarPanel} onScroll={(e) => sidebarScroll.current.set(layout.tab, e.currentTarget.scrollTop)} className="sidebar-panel" role="tabpanel" id={`sidebar-${layout.tab}`} aria-labelledby={`sidebar-tab-${layout.tab}`}>
          {layout.tab !== "sources" && panelFor(layout.tab)}
          {/* Sources stays mounted (hidden) so its search, expanded source and scroll last across tab switches. */}
          {(!lower.present || lowerTab !== "sources") && <div hidden={layout.tab !== "sources"}>{sourcesPanel}</div>}
        </div>
        {layout.lowerTab && <LowerResizer split={layout.sidebarSplit} onChange={sidebarSplit => setLayout(layout => ({ ...layout, sidebarSplit }))} />}
        <div className="lower-host">{lower.present && (
          <div ref={lower.ref} className="sidebar-lower mdbase-overlay" data-open={layout.lowerTab !== null} inert={layout.lowerTab === null}>
            <div className="sidebar-lower-tabs">
              <div className="sidebar-tab-list" style={{ "--tab-count": 2, "--tab-index": SIDEBAR_TABS.filter(tab => tab !== layout.tab).indexOf(lowerTab) } as React.CSSProperties} role="tablist" aria-label={translate`Lower panel`} onKeyDown={(event) => moveSidebarTab(event, SIDEBAR_TABS.filter((tab) => tab !== layout.tab), lowerTab, setLowerTab, "lower-sidebar-tab")}>
                {SIDEBAR_TABS.filter((t) => t !== layout.tab).map((t) => (
                  <button key={t} id={`lower-sidebar-tab-${t}`} type="button" role="tab" aria-selected={lowerTab === t} aria-controls={`lower-sidebar-${t}`} tabIndex={lowerTab === t ? 0 : -1} onClick={() => setLowerTab(t)}>{TAB_NAME[t]}</button>
                ))}
              </div>
              <button type="button" className="mdbase-icon-button is-small" aria-label={translate`Close the lower panel`} title={translate`Close the lower panel`} onClick={(event) => { setLowerTab(null); event.currentTarget.closest(".outline")?.querySelector<HTMLButtonElement>(".sidebar-split")?.focus(); }}><CloseIcon /></button>
            </div>
            <div className="sidebar-panel is-lower" role="tabpanel" id={`lower-sidebar-${lowerTab}`} aria-labelledby={`lower-sidebar-tab-${lowerTab}`}>{panelFor(lowerTab)}</div>
          </div>
        )}</div>
        <SidebarResizer width={layout.sidebarWidth} onChange={(sidebarWidth) => setLayout((l) => ({ ...l, sidebarWidth }))} />
      </aside>

      {!layout.sidebar && (
        <nav className="sidebar-rail" aria-label={translate`Sidebar`}>
          {SIDEBAR_TABS.map((t) => {
            const Icon = t === "outline" ? OutlineIcon : t === "sources" ? BooksIcon : ChatIcon;
            const count = t === "sources" ? citedSources : t === "comments" ? openThreads.length : 0;
            return (
              <button key={t} type="button" className="rail-button" onClick={() => { setLayout((l) => ({ ...l, sidebar: true })); setSidebarTab(t); }} title={`${TAB_NAME[t]}${count ? ` (${count})` : ""}`} aria-label={TAB_NAME[t]}>
                <Icon />
                {count > 0 && <span className="rail-count">{count}</span>}
              </button>
            );
          })}
        </nav>
      )}
      <section className="write" aria-label={translate`Editor`} inert={narrow ? pane !== "write" : layout.view === "preview"}>
        {active !== workspace.main && (
          <header className="pane-header">
            <button type="button" className="link small" onClick={() => setActive(workspace.main)}>
              ← {recordTitle(snap.records.get(workspace.main), workspace.main)}
            </button>
            <span className="pane-title">{recordTitle(activeView, active)}</span>
            <code className="pane-path">{active}</code>
          </header>
        )}
        {snap.draftProblem && <div className="banner" role="alert"><span>{snap.draftProblem}</span><button type="button" className="mdbase-button" onClick={downloadDrafts}><Trans>Download local drafts</Trans></button></div>}
        {snap.recoveredDrafts.size > 0 && <div className="banner" role="alert">
          <span><Plural value={snap.recoveredDrafts.size} one="Review # recovered local draft. Editing is paused in that chapter until you restore the local draft or use the collection version." other="Review # recovered local drafts. Editing is paused in those chapters until you restore the local drafts or use the collection versions." /></span>
          {[...snap.recoveredDrafts.keys()].map((path) => <button key={path} type="button" className="mdbase-button" onClick={() => setComparisonPath(path)}>{translate`Review ${recordTitle(snap.records.get(path), path)}`}</button>)}
        </div>}
        {activeView?.snapshot.state === "conflict" && (
          <div className="banner" role="alert">
            <span>{activeView.snapshot.remote ? <Trans>This chapter changed elsewhere while you were editing it.</Trans> : <Trans>The collection version is not available for comparison. Resolve the conflicting changes in the collection before saving here, or download your local drafts.</Trans>}</span>
            {activeView.snapshot.remote && <button type="button" className="mdbase-button" onClick={() => setComparisonPath(active)}><Trans>Compare versions</Trans></button>}
            <button type="button" className="mdbase-button" onClick={downloadDrafts}><Trans>Download local drafts</Trans></button>
          </div>
        )}
        {activeView?.snapshot.state === "deleted" && <div className="banner" role="alert"><span><Trans>This chapter was deleted elsewhere. Your local text is still available here.</Trans></span><button type="button" className="mdbase-button" onClick={downloadDrafts}><Trans>Download local drafts</Trans></button></div>}
        {activeView?.snapshot.state === "error" && activeView.snapshot.problem && (
          <div className="banner" role="alert">
            <span>{translate`Not saved: ${recordProblem(activeView.snapshot.problem)} Your text is kept here.`}</span>
            {problemDetails(activeView.snapshot.problem) && <TechnicalDetails details={problemDetails(activeView.snapshot.problem)} />}
            {activeView.snapshot.problem.code === "invalid_record"
              ? active === workspace.main && <button type="button" className="mdbase-button" onClick={() => setSettingsOpen(true)}><Trans>Manuscript settings</Trans></button>
              : <button type="button" className="mdbase-button" onClick={() => void workspace.retrySave(active).then(signalResult)}><Trans>Retry save</Trans></button>}
            <button type="button" className="mdbase-button" onClick={downloadDrafts}><Trans>Download local drafts</Trans></button>
          </div>
        )}
        {activeView ? (
          <Editor
            key={active}
            states={editorStates}
            position={position}
            onPosition={savePosition}
            path={active}
            text={activeView.snapshot.body}
            readOnly={editorReadOnly}
            livePreview={layout.livePreview}
            {...(workspace.canStoreFiles ? { onImageFiles: (files: readonly File[]) => void addFigures(files) } : {})}
            diagnostics={byRecord.get(active) ?? NO_DIAGNOSTICS}
            completion={completion}
            inserts={inserts}
            insight={insight}
            onChange={onEditorChange}
            onReady={onEditorReady}
            onCursor={onCursor}
            onFollow={onFollow}
            chapters={cards}
            onFindSource={showSources}
            anchors={anchors}
            activeComment={activeComment}
            onAnchor={onEditorAnchor}
            anchorCard={anchorCard}
            onSelectionAction={onSelectionAction}
          />
        ) : (
          <p className="muted pad"><Trans>Opening…</Trans></p>
        )}
        {backShown && leftFrom && order.includes(leftFrom.record) && (
          <div className="back-to-place">
            <button type="button" onClick={goBack} title={translate`Back to where you were (${shortcutLabel("mod+alt+b")})`}>
              ← {translate`Back to ${leftFrom.label}`}
            </button>
            <button type="button" className="mdbase-icon-button is-small" aria-label={translate`Dismiss`} onClick={() => { setBackShown(false); editor.current?.focus(); }}><CloseIcon /></button>
          </div>
        )}
        {pendingComment?.draft && !narrow && (
          <InlineComposer key={`${pendingComment.record}:${pendingComment.draft.from}:${pendingComment.kind}`} editor={editor} at={pendingComment.draft.to}>
            <CommentComposer
              pending={panelPending(pendingComment)}
              signer={snap.people.signing?.kind === "linked" ? snap.people.me?.name : undefined}
              onSubmit={submitComment}
              onCancel={() => setPendingComment(null)}
            />
          </InlineComposer>
        )}
        {problemsOpen && diagnostics.length > 0 && (
          <ProblemsStrip
            diagnostics={diagnostics}
            order={order}
            body={bodyOf}
            title={titleOf}
            current={active}
            onPick={(d) => (d.field ? showSetting(d.field) : jump(d.record, d.from))}
            onClose={() => setProblemsOpen(false)}
          />
        )}
        <input ref={figureInput} type="file" accept="image/png,image/jpeg,image/gif,image/svg+xml,image/webp" multiple hidden onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length) void addFigures(files); }} />
      </section>

      <Divider
        split={layout.split}
        grid={grid}
        onChange={(split) => setLayout((l) => ({ ...l, split }))}
      />

      <section className="preview-pane" aria-label={translate`Preview`} inert={narrow ? pane !== "preview" : layout.view === "write"}>
        <div className="preview-top">
        <header className="pane-header preview-header">
          <span
            className="muted small preview-meta"
            title={timings && !snap.compiling ? translate`Typeset in ${Math.round(timings.assembleMs + timings.compileMs)} ms` : undefined}
          >
            {slowCompile && snap.artifact ? (
              translate`Typesetting…`
            ) : snap.result ? (
              <>
                {errors > 0 && <span className="preview-errors">{countLabel(errors, "error")} · </span>}
                <button type="button" className="preview-setting" onClick={() => showSetting("csl")} title={translate`Change the citation style`}>
                  {styleName(snap.result.meta.style)}
                </button>
                <span aria-hidden="true"> · </span>
                <button type="button" className="preview-setting" onClick={() => showSetting("template")} title={translate`Change the layout`}>
                  {templateName(snap.result.meta.template)}
                </button>
              </>
            ) : null}
          </span>
          <span className="bar-spacer" />
          {previewView && <span className="muted small page-indicator"><Trans>Page {previewView.page} of {previewView.pages}</Trans></span>}
          <div className="zoom" role="group" aria-label={translate`Zoom`}>
            <button type="button" className="mdbase-icon-button is-small" aria-label={translate`Zoom out`} onClick={() => setLayout((l) => ({ ...l, zoom: nextZoom(previewView?.scale ?? 1, -1) }))}>
              <MinusIcon />
            </button>
            <button
              type="button"
              className="zoom-value"
              onClick={() => setLayout((l) => ({ ...l, zoom: l.zoom === "fit" ? 1 : "fit" }))}
              title={layout.zoom === "fit" ? translate`Fitting the width; click for actual size` : translate`Click to fit the width`}
            >
              {layout.zoom === "fit" ? translate`Fit · ${zoomLabel}` : zoomLabel}
            </button>
            <button type="button" className="mdbase-icon-button is-small" aria-label={translate`Zoom in`} onClick={() => setLayout((l) => ({ ...l, zoom: nextZoom(previewView?.scale ?? 1, 1) }))}>
              <PlusIcon />
            </button>
          </div>
        </header>
        {(snap.assetProblems.size > 0 || snap.recordProblems.size > 0) && <div className="banner" role="alert">
          <span><Trans>Some images or chapters could not be loaded. See Problems for their locations.</Trans></span>
          <button type="button" className="mdbase-button" onClick={() => { void workspace.retryAssets(); void workspace.retryRecords(); }}><Trans>Retry dependencies</Trans></button>
        </div>}
        </div>
        <Preview
          visible={narrow ? pane === "preview" : layout.view !== "write"}
          {...(snap.artifact ? { artifact: snap.artifact } : {})}
          {...(snap.artifactRevision !== undefined ? { revision: snap.artifactRevision } : {})}
          positions={snap.result?.positions ?? NO_POSITIONS}
          marks={snap.result?.marks ?? NO_MARKS}
          onSource={onPreviewSource}
          problem={snap.previewProblem}
          onRetry={retryPreview}
          stale={Boolean(snap.previewProblem || snap.indexLoad.phase !== "ready" || snap.libraryLoad.phase !== "ready" || snap.annotationsLoad.phase !== "ready" || snap.result && !snap.result.artifact)}
          onJump={onPreviewJump}
          follow={follow}
          zoom={layout.zoom}
          onView={reportPreviewView}
          onTitleClick={openSettings}
        />
      </section>

      <nav className="pane-tabs" aria-label={translate`View`}>
        {(["outline", "write", "preview"] as const).map((p) => {
          const Icon = p === "outline" ? OutlineIcon : p === "write" ? PenIcon : PageIcon;
          return (
            <button key={p} type="button" aria-pressed={pane === p} onClick={() => setPane(p)}>
              <span className="pane-tab-icon">
                <Icon />
                {p === "write" && diagnostics.length > 0 && (
                  <span className={`tab-badge tone-${errors ? "danger" : "warning"}`} aria-label={countLabel(diagnostics.length, "problem")}>{diagnostics.length}</span>
                )}
                {p === "outline" && openThreads.length > 0 && (
                  <span className="tab-badge tone-comments" aria-label={countLabel(openThreads.length, "open comment")}>{openThreads.length}</span>
                )}
              </span>
              {p === "outline" ? translate`Sidebar` : p === "write" ? translate`Write` : translate`Preview`}
            </button>
          );
        })}
      </nav>

      <Settings
        workspace={workspace}
        view={snap.records.get(workspace.main)}
        filePaths={snap.filePaths}
        problems={diagnostics}
        open={settingsOpen}
        modal={narrow}
        onClose={closeSettings}
        focus={settingsFocus}
        livePreview={layout.livePreview}
        onLivePreview={toggleLivePreview}
        onDelete={() => {
          setSettingsOpen(false);
          setSettingsFocus(null);
          setDeleteOpen(true);
        }}
      />
      <DeleteDocumentDialog
        target={{ path: workspace.main, title: manuscriptTitle }}
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onDelete={() => workspace.deleteDocument()}
        onDeleted={(path) => {
          rememberUsedCollection(workspace.namespace);
          removeRecent(workspace.namespace, path);
          setWordGoal(workspace.namespace, path, null);
          cancelExport();
          onClose(true);
        }}
      />
      <Shortcuts open={shortcutsOpen} onClose={closeShortcuts} commands={commands} />
      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        label={translate`Writer commands`}
        commands={commands}
      />
      <CompareDialog comparison={comparison} canRestore={compared?.state !== "deleted"} onClose={() => setComparisonPath(null)} onDownload={downloadDrafts} onResolve={(choice) => {
        if (!comparisonPath) return;
        if (recovered) {
          if (choice === "theirs") workspace.discardDraft(comparisonPath);
          else workspace.restoreDraft(comparisonPath);
        }
        else workspace.resolveConflict(comparisonPath, choice);
        setComparisonPath(null);
      }} />
      <Dialog open={Boolean(leaveProblem)} onClose={() => setLeaveProblem(null)} title={translate`Review local drafts`}>
        <p className="problem">{leaveProblem?.message}</p>
        <p><Trans>Your local drafts are backed up in this browser when storage is available. Download a copy before leaving if you need an independent backup.</Trans></p>
        <div className="compare-actions">
          <button type="button" className="mdbase-button" onClick={downloadDrafts}><Trans>Download local drafts</Trans></button>
          <button type="button" className="mdbase-button is-primary" onClick={() => setLeaveProblem(null)}><Trans>Keep writing</Trans></button>
          <button type="button" className="mdbase-button" onClick={() => void requestClose(leaveProblem?.create)} aria-disabled={savingBeforeLeave || undefined}><Trans>Retry saving</Trans></button>
          <button type="button" className="mdbase-button" onClick={() => { cancelExport(); onClose(true, leaveProblem?.create); }}><Trans>Leave without saving</Trans></button>
        </div>
      </Dialog>
      <ExportReview pending={pendingExport} onCancel={cancelExport} onExport={(pending) => {
        setPendingExport(null);
        download(pending.bytes, pending.type, pending.name);
        exported(EXPORT_NAME[lastExport.current], pending.problems);
        signalMdbaseMark("saved");
      }} onError={() => {
        reportError({ code: "unknown_error" });
        setExportNotice({ tone: "problem", retryExport: true, text: translate`Export failed.` });
        signalMdbaseMark("error");
      }} />
      <div className="workspace-toasts">
        {notice && <WorkspaceToast notice={notice} onDismiss={() => setNotice(null)} />}
        {exportNotice && <WorkspaceToast notice={exportNotice} onDismiss={() => setExportNotice(null)} onRetry={() => runExport(lastExport.current)} />}
      </div>
    </main>
  );
}

function WorkspaceToast({ notice, onDismiss, onRetry }: { notice: Notice; onDismiss(): void; onRetry?: () => void }) {
  return (
    <div className={`toast tone-${notice.tone}${notice.tone === "ok" ? " mdbase-settle" : ""}`} role={notice.tone === "problem" ? "alert" : "status"}>
      {notice.tone === "busy" ? <span className="spinner" aria-hidden="true" /> : notice.tone === "ok" ? <CheckIcon /> : <AlertIcon />}
      <span>{notice.text}</span>
      {notice.details && <TechnicalDetails details={notice.details} />}
      {notice.cancelExport && <button type="button" className="text-button" onClick={notice.cancelExport}><Trans>Cancel export</Trans></button>}
      {notice.retryExport && <button type="button" className="text-button" onClick={onRetry}><Trans>Retry export</Trans></button>}
      {notice.tone !== "busy" && (
        <button type="button" className="mdbase-icon-button is-small" aria-label={translate`Dismiss`} onClick={onDismiss}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

function moveSidebarTab(event: React.KeyboardEvent, tabs: readonly SidebarTab[], current: SidebarTab, onTab: (tab: SidebarTab) => void, prefix: string) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs[tabs.length - 1] : tabs[(tabs.indexOf(current) + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
  if (!next) return;
  onTab(next);
  requestAnimationFrame(() => document.getElementById(`${prefix}-${next}`)?.focus());
}

/** Outline, Sources and Comments, as tabs: ←/→ move between them. A second panel can open beneath. */
function SidebarTabs({ tab, onTab, sources, comments, commentsTitle, split, onSplit }: { tab: SidebarTab; onTab(tab: SidebarTab): void; sources: number; comments: number; commentsTitle: string; split: boolean; onSplit(): void }) {
  useLingui();
  const tabs = SIDEBAR_TABS;
  return (
    <div className="sidebar-tabs">
      <div className="sidebar-tab-list" style={{ "--tab-count": 3, "--tab-index": tabs.indexOf(tab) } as React.CSSProperties} role="tablist" aria-label={translate`Sidebar`} onKeyDown={(event) => moveSidebarTab(event, tabs, tab, onTab, "sidebar-tab")}>
        {tabs.map((t) => (
          <button
            key={t}
            id={`sidebar-tab-${t}`}
            type="button"
            role="tab"
            aria-selected={tab === t}
            aria-controls={`sidebar-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => onTab(t)}
            title={t === "sources" ? translate`Find a source (${shortcutLabel("mod+shift+e")})` : t === "comments" ? translate`${commentsTitle} (${shortcutLabel("mod+shift+m")})` : translate`Outline, and search the manuscript (${shortcutLabel("mod+shift+f")})`}
          >
            {TAB_NAME[t]}
            {t === "sources" && sources > 0 && <span className="tab-count">{sources}</span>}
            {t === "comments" && comments > 0 && <span className="tab-count">{comments}</span>}
          </button>
        ))}
      </div>
      <button type="button" className="mdbase-icon-button is-small sidebar-split" aria-pressed={split} onClick={onSplit} title={split ? translate`Close the lower panel` : translate`Split sidebar`} aria-label={translate`Split sidebar`}>
        <SplitVerticalIcon />
      </button>
    </div>
  );
}

/** A comment composer beside the passage it is for, following the text as it scrolls. */
function InlineComposer({ editor, at, children }: { editor: React.RefObject<EditorHandle | null>; at: number; children: ReactNode }) {
  useLingui();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const host = el?.parentElement;
    const handle = editor.current;
    if (!el || !host || !handle) return;
    const place = () => {
      const coords = handle.coords(at);
      const frame = host.getBoundingClientRect();
      if (!coords) { el.style.visibility = "hidden"; return; }
      el.style.visibility = "";
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      const left = Math.max(8, Math.min(coords.left - frame.left, frame.width - width - 8));
      const below = coords.bottom - frame.top + 8;
      const top = below + height <= frame.height - 8 ? below : Math.max(8, coords.top - frame.top - height - 8);
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    };
    place();
    const scroller = handle.scroller();
    scroller.addEventListener("scroll", place, { passive: true });
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => { scroller.removeEventListener("scroll", place); window.removeEventListener("resize", place); observer.disconnect(); };
  }, [editor, at]);
  return <div ref={box} className="inline-composer">{children}</div>;
}

function ProblemsButton({ diagnostics, checking, open, setOpen }: { diagnostics: readonly WriterDiagnostic[]; checking: boolean; open: boolean; setOpen(open: boolean): void }) {
  useLingui();
  if (!diagnostics.length) {
    if (!checking) return null;
    return (
      <span className="bar-problems is-checking" title={translate`The line being typed is checked once typing pauses`}>
        <span className="spinner" aria-hidden="true" />
        <span className="button-label"><Trans>Checking…</Trans></span>
      </span>
    );
  }
  const errors = diagnostics.some((d) => d.severity === "error");
  return (
    <button
      type="button"
      className={`bar-problems tone-${errors ? "danger" : "warning"}`}
      aria-pressed={open}
      onClick={() => setOpen(!open)}
      title={open ? translate`Hide the problems under the editor (F8 goes to the next one)` : translate`List the problems under the editor (F8 goes to the next one)`}
    >
      <AlertIcon />
      <span>{diagnostics.length}</span>
      <span className="button-label">{diagnostics.length === 1 ? translate`problem` : translate`problems`}</span>
    </button>
  );
}

/** What can be inserted at the cursor, each with the Markdown it stands for. */
function InsertMenu({ open, setOpen, commands, disabled }: { open: boolean; setOpen(open: boolean): void; commands: readonly InsertCommand[]; disabled: boolean }) {
  useLingui();
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="mdbase-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={translate`Insert`}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        title={translate`Insert a citation, footnote, cross-reference, figure, table or equation (or type / in the text)`}
      >
        <InsertIcon />
        <span className="button-label"><Trans>Insert</Trans></span>
      </button>
      <Popover open={open} id={id} trigger={trigger} width={340} label={translate`Insert`} align="end" focus={`[role="menuitem"]`} onClose={(refocus) => {
          setOpen(false);
          if (refocus) trigger.current?.focus();
        }}>
        {() => <>
          {commands.map((c) => (
            <button key={c.id} type="button" role="menuitem" className="menu-item" onClick={() => { setOpen(false); c.run(); }}>
              <strong>{c.label}</strong>
              <small><code>{c.syntax}</code></small>
            </button>
          ))}
          <p className="popover-note"><Trans>Or type <kbd>/</kbd> in the text to pick one there.</Trans></p>
        </>}
      </Popover>

    </>
  );
}

/** Export as a split button: the main part makes the format used last; the chevron offers them all. */
/** Exported for tests. */
export function ExportMenu(props: { open: boolean; setOpen(open: boolean): void; busy: boolean; format: ExportFormat; can: Record<ExportFormat, boolean>; wordStyles: WordStyles; onExport(format: ExportFormat): void }) {
  useLingui();
  const { open, setOpen, busy, format, can, wordStyles: styles, onExport } = props;
  const trigger = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const id = useId();
  const item = (value: ExportFormat, label: string, description: string) => (
    <button
      type="button"
      role="menuitem"
      className="menu-item"
      disabled={!can[value] || busy}
      onClick={() => {
        setOpen(false);
        trigger.current?.focus();
        onExport(value);
      }}
    >
      <strong>{label}</strong>
      <small>{description}</small>
    </button>
  );
  return (
    <>
      <div ref={group} className="split-button" role="group" aria-label={translate`Export`}>
        <button
          type="button"
          className="mdbase-button is-primary"
          disabled={!can[format]}
          aria-disabled={busy || undefined}
          onClick={() => { if (!busy) onExport(format); }}
          aria-label={translate`Export ${EXPORT_NAME[format]}`}
          title={!can[format] ? translate`Opening the manuscript…` : format === "docx" && styles === "custom" ? translate`Export Word using article styles; your custom Typst layout applies only to PDF` : format === "docx" && styles === "article" ? translate`Export Word using article styles; this layout applies only to PDF` : translate`Export ${EXPORT_NAME[format]}`}
        >
          <DownloadIcon />
          <span className="button-label"><Trans>Export {EXPORT_NAME[format]}</Trans></span>
        </button>
        <button
          ref={trigger}
          type="button"
          className="mdbase-button is-primary split-toggle"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={translate`Export formats`}
          onClick={() => setOpen(!open)}
          title={translate`Export formats (${shortcutLabel("mod+shift+s")})`}
        >
          <ChevronDown className="chevron" />
        </button>
      </div>
      <Popover open={open} id={id} trigger={group} width={320} label={translate`Export`} align="end" focus={`[role="menuitem"]:not(:disabled)`} onClose={(refocus) => {
          setOpen(false);
          if (refocus) trigger.current?.focus();
        }}>
        {() => <>
          {item("pdf", "PDF", translate`Typeset from your latest text, with chapters and images checked before download`)}
          {item("docx", translate`Word (DOCX)`, styles === "custom" ? translate`Your custom Typst layout is PDF-only. Word uses article styles and different pagination. First use downloads about 16 MB.` : styles === "article" ? translate`This layout is PDF-only. Word uses article styles and different pagination. First use downloads about 16 MB.` : translate`Uses the layout’s Word styles, but pagination can differ from PDF. First use downloads about 16 MB.`)}
          {item("bundle", translate`Quarto project (zip)`, translate`The manuscript as Quarto files with its layout, sources, style and images: quarto render builds this document, or other formats`)}
        </>}
      </Popover>

    </>
  );
}

/** Commands, keyboard shortcuts and the theme, out of the bar's way; on a phone, export too. */
function MoreMenu({ narrow, open, setOpen, onCommands, onShortcuts, onSettings, onFind, onExport, canExport, onDelete, canDelete, theme, onTheme }: { narrow: boolean; open: boolean; setOpen(open: boolean): void; onCommands(): void; onShortcuts(): void; onSettings(): void; onFind(): void; onExport(format: ExportFormat): void; canExport: boolean; onDelete(): void; canDelete: boolean; theme?: ThemePreference; onTheme?(theme: ThemePreference): void }) {
  useLingui();
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  // Only what this layout shows is rendered: focus cannot move to a hidden item.
  const keyboard = !narrow && !(typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
  const run = (action: () => void) => () => {
    setOpen(false);
    trigger.current?.focus();
    action();
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="mdbase-icon-button more-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={translate`More`}
        onClick={() => setOpen(!open)}
        title={translate`Commands, shortcuts and theme`}
      >
        <MoreIcon />
      </button>
      <Popover open={open} id={id} trigger={trigger} width={240} label={translate`More`} align="end" focus={`[role="menuitem"]:not(:disabled)`} onClose={(refocus) => {
          setOpen(false);
          if (refocus) trigger.current?.focus();
        }}>
        {() => <>
          {keyboard && <>
            <button type="button" role="menuitem" className="menu-item is-row" onClick={run(onCommands)}>
              <span><Trans>Commands</Trans></span>
              <kbd>{shortcutLabel("mod+k")}</kbd>
            </button>
            <button type="button" role="menuitem" className="menu-item is-row" onClick={run(onShortcuts)}>
              <span><Trans>Keyboard shortcuts</Trans></span>
              <kbd>?</kbd>
            </button>
          </>}
          {narrow && <>
            <div role="group" aria-label={translate`Manuscript`} className="menu-group">
              <button type="button" role="menuitem" className="menu-item" onClick={run(onSettings)}><Trans>Settings</Trans></button>
              <button type="button" role="menuitem" className="menu-item" onClick={run(onFind)}><Trans>Find in chapter</Trans></button>
            </div>
            <div role="group" aria-label={translate`Export`} className="menu-group">
              <span className="menu-label" aria-hidden="true"><Trans>Export</Trans></span>
              {(["pdf", "docx", "bundle"] as const).map((format) => (
                <button key={format} type="button" role="menuitem" className="menu-item is-row" disabled={!canExport} onClick={run(() => onExport(format))}>
                  <span>{format === "bundle" ? translate`Quarto project (zip)` : format === "docx" ? translate`Word (DOCX)` : "PDF"}</span>
                  <DownloadIcon />
                </button>
              ))}
            </div>
          </>}
          {theme && onTheme && (
            <div role="group" aria-label={translate`Theme`} className="menu-group">
              <span className="menu-label" aria-hidden="true"><Trans>Theme</Trans></span>
              {themePreferences.map((t) => (
                <button key={t} type="button" role="menuitemradio" aria-checked={theme === t} className="menu-item is-row" onClick={() => onTheme(t)}>
                  <span>{THEME_NAME[t]}</span>
                  {theme === t && <CheckIcon />}
                </button>
              ))}
            </div>
          )}
          <div role="group" aria-label={translate`Manuscript`} className="menu-group">
            <button type="button" role="menuitem" className="menu-item is-danger" disabled={!canDelete} onClick={run(onDelete)}>
              <Trans>Delete document…</Trans>
            </button>
          </div>
        </>}
      </Popover>
    </>
  );
}

function Divider({ split, grid, onChange }: { split: number; grid: React.RefObject<HTMLDivElement | null>; onChange(split: number): void }) {
  useLingui();
  const measure = () => {
    const write = grid.current?.querySelector<HTMLElement>(".write")?.getBoundingClientRect();
    const preview = grid.current?.querySelector<HTMLElement>(".preview-pane")?.getBoundingClientRect();
    return write && preview ? { left: write.left, width: preview.right - write.left } : null;
  };
  return (
    <div
      className="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={translate`Resize the editor and preview`}
      aria-valuemin={20}
      aria-valuemax={80}
      aria-valuenow={Math.round(split * 100)}
      tabIndex={0}
      title={translate`Drag to resize; double-click to split evenly`}
      onDoubleClick={() => onChange(0.5)}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? -0.05 : e.key === "ArrowRight" ? 0.05 : 0;
        if (step) {
          e.preventDefault();
          onChange(clampSplit(split + step));
        } else if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          onChange(e.key === "Home" ? 0.2 : 0.8);
        }
      }}
      onPointerDown={(e) => {
        const box = measure();
        if (box) dragResize(e, (x) => onChange(clampSplit((x - box.left) / box.width)));
      }}
    />
  );
}

function LowerResizer({ split, onChange }: { split: number; onChange(split: number): void }) {
  return <div className="lower-resizer" role="separator" aria-orientation="horizontal" aria-label={translate`Resize sidebar panels`} aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round(split * 100)} tabIndex={0}
    onDoubleClick={() => onChange(.5)}
    onKeyDown={event => {
      if (event.key === "ArrowUp" || event.key === "ArrowDown") onChange(clampSplit(split + (event.key === "ArrowUp" ? -.05 : .05)));
      else if (event.key === "Home" || event.key === "End") onChange(event.key === "Home" ? .2 : .8);
      else return;
      event.preventDefault();
    }}
    onPointerDown={event => {
      const parent = event.currentTarget.parentElement!;
      const tabs = parent.querySelector(".sidebar-tabs")!.getBoundingClientRect();
      const height = parent.getBoundingClientRect().bottom - tabs.bottom - 7;
      dragResize(event, clientY => onChange(clampSplit((clientY - tabs.bottom) / height)), true);
    }} />;
}

function dragResize(e: React.PointerEvent<HTMLElement>, onMove: (client: number) => void, vertical = false): void {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  document.body.classList.add("is-resizing");
  const move = (ev: PointerEvent) => onMove(vertical ? ev.clientY : ev.clientX);
  const up = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    document.body.classList.remove("is-resizing");
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

/** The sidebar's right edge: drag, or use the arrow keys, to resize it; double-click restores its width. */
function SidebarResizer({ width, onChange }: { width: number; onChange(width: number): void }) {
  useLingui();
  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={translate`Resize the sidebar`}
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width}
      tabIndex={0}
      title={translate`Drag to resize; double-click to restore`}
      onDoubleClick={() => onChange(DEFAULT_LAYOUT.sidebarWidth)}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0;
        if (step) onChange(clampSidebar(width + step));
        else if (e.key === "Home" || e.key === "End") onChange(e.key === "Home" ? SIDEBAR_MIN : SIDEBAR_MAX);
        else return;
        e.preventDefault();
      }}
      onPointerDown={(e) => {
        const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
        dragResize(e, (x) => onChange(clampSidebar(x - left)));
      }}
    />
  );
}
