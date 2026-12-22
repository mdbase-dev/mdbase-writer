import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
// The Markdown editor for one record. The record session owns the text; the
// editor reports edits and adopts external changes as remote transactions.
import { mdbasePopupTheme } from "@mdbase-dev/ui/codemirror";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, ensureSyntaxTree, indentOnInput } from "@codemirror/language";
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { englishCodeMirrorPhrases, loadCodeMirrorPhrases } from "@mdbase-dev/i18n/codemirror";
import { isLocale } from "@mdbase-dev/i18n";
import { Annotation, Compartment, EditorSelection, EditorState, StateEffect, StateField, Text, Transaction } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, keymap, placeholder } from "@codemirror/view";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { WriterDiagnostic } from "../compile/protocol.js";
import { chapterCards, refreshChapterCards, type ChapterCards } from "./chapter-cards.js";
import { citationEditor, editCitationAtCursor } from "./citation-editor.js";
import { commentAnchors, showCommentAnchors, type CommentAnchor, type CommentAnchorCard } from "@mdbase-dev/ui/comment-anchors";
import { writerCompletions, type CompletionData } from "./completions.js";
import { fixesFor } from "./fixes.js";
import { formattingKeymap, makeLink, toggleBold, toggleCode, toggleItalic, type InlineFormat } from "./formatting.js";
import { collapseToEnd, selectionBar, type SelectionAction } from "./selection-bar.js";
import { writerInsight, type EditorInsight, type FollowTarget } from "./insight.js";
import { htmlPaste } from "./html-paste.js";
import { isFigureParagraph, markdownParser } from "@mdbase-writer/core/markdown";
import { writerLanguage } from "./language.js";
import { livePreview as livePreviewExtension, refreshLivePreview } from "./live-preview.js";
import { slashCommands, type InsertCommand } from "./slash.js";
import { nextFootnoteId, type Snippet } from "./snippets.js";
import type { WritingPosition } from "../ui/recent.js";
import { searchPanel } from "./search-panel.js";

const remote = Annotation.define<boolean>();
// WorkspaceView keys editors by chapter. Keep resolved phrases outside that
// lifetime so a remounted chapter starts localized, without a deferred redraw
// racing CodeMirror's retained-scroll measurement. English stays synchronous.
const phraseCache = new Map([["en", englishCodeMirrorPhrases]]);

export interface EditorHandle {
  focus(): void;
  search(): void;
  rememberPosition(): void;
  /** Scrolls to `offset` (selecting up to `to`, when given) and focuses the editor unless `focus` is false. */
  reveal(offset: number, options?: { to?: number; focus?: boolean }): void;
  /** Replaces the selection with text (a citation, a quotation) and leaves the cursor after it; with `complete`, opens completions there. */
  insert(text: string, options?: { complete?: boolean }): void;
  /** Writes `text` in place of `from`–`to` (body offsets) and leaves the cursor after it. */
  replace(from: number, to: number, text: string): void;
  /** Inserts a block (a figure, a table) on lines of its own at the cursor, selecting the snippet's placeholder. */
  insertBlock(snippet: Snippet): void;
  /** Tracks the cursor through edits for an upload. Insertion fails once this view closes. */
  trackBlockInsertion(): { insert(snippet: Snippet): boolean; release(): void };
  /** Puts a footnote marker at the cursor and its definition at the end of the record, ready to write. */
  insertFootnote(): void;
  /** The main selection (UTF-16 offsets) and the text it is in. */
  selection(): { from: number; to: number; text: string };
  /** Opens the form for the citation the cursor is on; false when it is not on one. */
  editCitation(): boolean;
  /** Formats the selection as Markdown (toggling bold, italic or code), or makes it a link. */
  format(kind: InlineFormat | "link"): void;
  /** Where a body offset is drawn, in viewport coordinates; null while it is not on screen. */
  coords(offset: number): { left: number; top: number; bottom: number } | null;
  /** The editor's scrolling element, to follow while something is placed beside the text. */
  scroller(): HTMLElement;
  /** Whether `offset` is in the part of the text on screen. */
  onScreen(offset: number): boolean;
  /** Keeps the cursor and viewport as they are now, following later edits, to return to after a jump. Gives the offset being looked at: the cursor, or the top of the text when the cursor is out of view. */
  markPlace(): number | null;
  /** Returns to the place last marked in this record. */
  returnToPlace(): void;
  /** Capture the viewport before a layout change and restore it on the same document. */
  captureScroll(): () => void;
}

export interface RetainedEditor {
  readonly state: EditorState;
  readonly scroll: ReturnType<EditorView["scrollSnapshot"]>;
}

/** A cursor and the text at the top of the viewport, `offset` px from its edge. */
type Place = Omit<WritingPosition, "path">;
const setPlace = StateEffect.define<Place>();
/** Kept in the editor's state, so it follows edits and outlasts a switch to another chapter. */
const markedPlace = StateField.define<Place | null>({
  create: () => null,
  update(place, tr) {
    for (const effect of tr.effects) if (effect.is(setPlace)) return effect.value;
    if (!place || !tr.docChanged) return place;
    return { ...place, anchor: tr.changes.mapPos(place.anchor, 1), head: tr.changes.mapPos(place.head, 1), top: tr.changes.mapPos(place.top, 1) };
  },
});

export interface EditorProps {
  /** Scoped to one workspace, retaining history and selection between chapters. */
  states?: Map<string, RetainedEditor>;
  position?: WritingPosition | undefined;
  onPosition?(position: WritingPosition): void;
  path: string;
  text: string;
  readOnly: boolean;
  /** Draws citations, figures, tables and marks as the manuscript reads, rather than as Markdown source. */
  livePreview?: boolean;
  /** Images pasted or dropped into the text, to store in the collection as figures. */
  onImageFiles?(files: readonly File[]): void;
  diagnostics: readonly WriterDiagnostic[];
  completion: CompletionData;
  /** What "/" offers to insert (a footnote, a figure…). */
  inserts?: readonly InsertCommand[];
  insight: EditorInsight;
  onChange(text: string): void;
  /** Mod-click on a citation or cross-reference. */
  onFollow?(target: FollowTarget): void;
  onReady?(handle: EditorHandle): void;
  /** The cursor moved (by typing, clicking or keys), to its body offset. */
  onCursor?(offset: number, docChanged?: boolean): void;
  /** Cards for records embedded on lines of their own. */
  chapters?: ChapterCards;
  /** Looks for a source in the Sources panel (a quick fix for an unknown citekey). */
  onFindSource?(query: string): void;
  /** Commented passages and suggestions to show, and the thread selected in the sidebar. */
  anchors?: readonly CommentAnchor[];
  activeComment?: string | null;
  /** A click on a commented passage or suggestion. */
  onAnchor?(id: string): void;
  /** What a hover over a commented passage shows of its thread. */
  anchorCard?(id: string): CommentAnchorCard | null;
  /** An action from the toolbar over a selection, with the selected text. */
  onSelectionAction?(action: SelectionAction, selected: string): void;
}

export const Editor = memo(function Editor({ states, position, onPosition, path, text, readOnly, livePreview = true, onImageFiles, diagnostics, completion, inserts, insight, onChange, onReady, onCursor, onFollow, chapters, onFindSource, anchors, activeComment = null, onAnchor, anchorCard, onSelectionAction }: EditorProps) {
  const { i18n } = useLingui();
  const locale = isLocale(i18n.locale) ? i18n.locale : "en";
  const language = useRef(new Compartment());
  const cachedPhrases = phraseCache.get(locale);
  const phrases = useRef(cachedPhrases ?? englishCodeMirrorPhrases);
  const phraseLocale = useRef(cachedPhrases ? locale : "en");
  const [phraseProblem, setPhraseProblem] = useState(false);
  const translatedExtensions = () => [
    EditorState.phrases.of(phrases.current),
    placeholder(t`Start writing. Type / to insert or @ to cite.`),
    EditorView.contentAttributes.of({ "aria-label": t`Markdown for ${path}`, tabindex: "0", spellcheck: "true", autocapitalize: "sentences" }),
  ];
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Texts this editor reported, newest last. The session echoes them back
  // through React, possibly after more typing; an echo must never be adopted
  // as an external change, or it would undo the keystrokes since.
  const emitted = useRef<string[]>([]);
  // Only a real change to the problems is dispatched: redrawing lint marks
  // replaces the line's DOM, which would cancel a hover in progress.
  const shownDiagnostics = useRef("");
  const preview = useRef<ReturnType<typeof livePreviewExtension> | null>(null);
  const decorated = useRef({ insight, chapters, livePreview });
  const latest = useRef({ onChange, completion, inserts, insight, onCursor, onFollow, chapters, onFindSource, onAnchor, anchorCard, onSelectionAction, onImageFiles });
  latest.current = { onChange, completion, inserts, insight, onCursor, onFollow, chapters, onFindSource, onAnchor, anchorCard, onSelectionAction, onImageFiles };

  // Layout cleanup snapshots the viewport before React detaches its DOM (which
  // would reset scrollTop), including development's setup/cleanup/setup cycle.
  useLayoutEffect(() => {
    if (!host.current) return;
    decorated.current = { insight, chapters, livePreview };
    preview.current = livePreviewExtension(() => latest.current.insight, livePreview);
    const imageFiles = (list: FileList | null | undefined) => {
      const files = [...(list ?? [])].filter((f) => /^image\//.test(f.type));
      return files.length ? files : null;
    };
    const insertionPoints = new Set<{ offset: number }>();
    const extensions = [
          preview.current.extension,
          EditorView.domEventHandlers({
            paste(event, view) {
              const files = imageFiles(event.clipboardData?.files);
              if (!files || view.state.readOnly || !latest.current.onImageFiles) return false;
              event.preventDefault();
              latest.current.onImageFiles(files);
              return true;
            },
            drop(event, view) {
              const files = imageFiles(event.dataTransfer?.files);
              if (!files || view.state.readOnly || !latest.current.onImageFiles) return false;
              event.preventDefault();
              const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
              if (pos !== null) view.dispatch({ selection: EditorSelection.cursor(pos) });
              view.focus();
              latest.current.onImageFiles(files);
              return true;
            },
          }),
          htmlPaste,
          history(),
          markedPlace,
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true, createPanel: searchPanel }),
          lintGutter(),
          autocompletion({ override: [slashCommands(() => latest.current.inserts ?? []), writerCompletions(() => latest.current.completion)] }),
          mdbasePopupTheme,
          keymap.of([...formattingKeymap, ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap]),
          writerLanguage(),
          writerInsight(() => latest.current.insight, (target) => latest.current.onFollow?.(target)),
          citationEditor(
            () => ({ library: latest.current.completion.library, entries: latest.current.insight.library, cited: latest.current.completion.cited }),
            (key) => latest.current.onFollow?.({ kind: "source", key }),
          ),
          chapterCards(() => latest.current.chapters),
          commentAnchors((id) => latest.current.onAnchor?.(id), (id) => latest.current.anchorCard?.(id) ?? null, { margin: true }),
          selectionBar((action, view) => {
            const { from, to } = view.state.selection.main;
            const selected = view.state.sliceDoc(from, to);
            // A citation follows the passage it is for rather than replacing it.
            if (action === "cite") collapseToEnd(view);
            latest.current.onSelectionAction?.(action, selected);
          }),
          EditorView.lineWrapping,
          // The line being written stays above the way back shown at the foot of the editor.
          EditorView.scrollMargins.of(() => ({ bottom: 56 })),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          language.current.of(translatedExtensions()),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) {
              for (const point of insertionPoints) point.offset = u.changes.mapPos(point.offset, 1);
            }
            if ((u.selectionSet || u.docChanged) && !u.transactions.some((tr) => tr.annotation(remote))) latest.current.onCursor?.(u.state.selection.main.head, u.docChanged);
            if (!u.docChanged || u.transactions.some((tr) => tr.annotation(remote))) return;
            const next = u.state.doc.toString();
            emitted.current.push(next);
            if (emitted.current.length > 50) emitted.current.shift();
            latest.current.onChange(next);
          }),
        ];
    const retained = states?.get(path);
    const doc = retained?.state.doc ?? Text.of(text.split(/\r\n?|\n/));
    const state = retained
      ? retained.state.update({ effects: StateEffect.reconfigure.of(extensions) }).state
      : EditorState.create({ doc, extensions, selection: position?.path === path ? { anchor: Math.min(doc.length, position.anchor), head: Math.min(doc.length, position.head) } : { anchor: Math.min(doc.length, /^(?:\s*\n)*(?:#{1,6}[^\n]*\n(?:[ \t]*\n)*)?/.exec(doc.toString())?.[0].length ?? 0) } });
    // CodeMirror restores against its measured viewport; assigning scrollTop in
    // an animation frame is clamped while long documents are still virtualised.
    const restored = position?.path === path ? position : undefined;
    const v = new EditorView({ parent: host.current, state, ...(retained ? { scrollTo: retained.scroll } : restored ? { scrollTo: EditorView.scrollIntoView(Math.min(doc.length, restored.top), { y: "start", yMargin: restored.offset }) } : {}) });
    let layoutScroll: { doc: Text; selection: EditorSelection; scroll: RetainedEditor["scroll"]; top: number; left: number } | undefined;
    let scrollFrame = 0;
    let measured = false;
    v.requestMeasure({ read: () => { measured = true; } });
    view.current = v;
    latest.current.onCursor?.(v.state.selection.main.head);
    shownDiagnostics.current = retained ? "" : "[]";
    function onScreen(offset: number): boolean {
      const at = v.coordsAtPos(Math.min(offset, v.state.doc.length));
      const edge = v.scrollDOM.getBoundingClientRect();
      return Boolean(at && at.top >= edge.top && at.bottom <= edge.bottom);
    }
    function insertBlock(snippet: Snippet, from = v.state.selection.main.to): boolean {
      if (view.current !== v || v.state.readOnly) return false;
      const to = from;
      const line = v.state.doc.lineAt(from);
      const after = line;
      // On lines of its own: blank lines open before and after as needed.
      const before = line.from === from ? (line.number > 1 && v.state.doc.line(line.number - 1).text.trim() ? "\n" : "") : (line.text.slice(0, from - line.from).trim() ? "\n\n" : "\n");
      const rest = after.text.slice(to - after.from);
      const next = after.number < v.state.doc.lines ? v.state.doc.line(after.number + 1).text : "";
      const trailing = rest.trim() ? "\n\n" : next.trim() ? "\n" : "";
      const text = `${before}${snippet.text}${trailing}`;
      const start = from + before.length + snippet.select[0];
      const end = from + before.length + snippet.select[1];
      v.dispatch({ changes: { from, to, insert: text }, selection: EditorSelection.range(start, end), scrollIntoView: true, userEvent: "input" });
      v.focus();
      return true;
    }
    onReady?.({
      search: () => { openSearchPanel(v); },
      rememberPosition: () => savePosition(),
      focus() { v.focus(); },
      reveal(offset, options) {
        const at = Math.min(offset, v.state.doc.length);
        const head = options?.to === undefined ? at : Math.min(options.to, v.state.doc.length);
        v.dispatch({ selection: { anchor: at, head }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
        if (options?.focus !== false) v.focus();
      },
      selection() {
        const { from, to } = v.state.selection.main;
        return { from, to, text: v.state.doc.toString() };
      },
      editCitation: () => editCitationAtCursor(v),
      format(kind) {
        const command = kind === "bold" ? toggleBold : kind === "italic" ? toggleItalic : kind === "code" ? toggleCode : makeLink;
        command(v);
        v.focus();
      },
      coords(offset) {
        const at = v.coordsAtPos(Math.min(offset, v.state.doc.length));
        return at ? { left: at.left, top: at.top, bottom: at.bottom } : null;
      },
      scroller() {
        return v.scrollDOM;
      },
      onScreen,
      markPlace() {
        const place = currentPlace();
        if (!place) return null;
        v.dispatch({ effects: setPlace.of(place) });
        return onScreen(place.head) ? place.head : place.top;
      },
      returnToPlace() {
        const place = v.state.field(markedPlace);
        if (!place) return;
        v.dispatch({ selection: { anchor: place.anchor, head: place.head }, effects: EditorView.scrollIntoView(place.top, { y: "start", yMargin: place.offset }) });
        v.focus();
      },
      captureScroll() {
        const { doc, selection } = v.state;
        const { scrollTop, scrollLeft } = v.scrollDOM;
        // A wrapped line can become shorter than its captured offset. Reuse
        // the original anchor on the next resize until the writer moves away.
        const scroll = layoutScroll?.doc === doc && layoutScroll.selection.eq(selection)
          && layoutScroll.top === scrollTop && layoutScroll.left === scrollLeft ? layoutScroll.scroll : v.scrollSnapshot();
        return () => {
          if (view.current !== v || v.state.doc !== doc || !v.state.selection.eq(selection)) return;
          v.dispatch({ effects: scroll });
          cancelAnimationFrame(scrollFrame);
          // CodeMirror applies its scroll target during the next measurement.
          scrollFrame = requestAnimationFrame(() => {
            layoutScroll = { doc, selection, scroll, top: v.scrollDOM.scrollTop, left: v.scrollDOM.scrollLeft };
          });
        };
      },
      insert(insertion, options) {
        if (v.state.readOnly) return;
        v.dispatch(v.state.replaceSelection(insertion), { scrollIntoView: true, userEvent: "input" });
        v.focus();
        if (options?.complete) startCompletion(v);
      },
      replace(from, to, text) {
        if (v.state.readOnly) return;
        const length = v.state.doc.length, start = Math.min(Math.max(from, 0), length), end = Math.min(Math.max(to, start), length);
        v.dispatch({ changes: { from: start, to: end, insert: text }, selection: { anchor: start + text.length }, scrollIntoView: true, userEvent: "input" });
        v.focus();
      },
      insertBlock,
      trackBlockInsertion() {
        const point = { offset: v.state.selection.main.to };
        insertionPoints.add(point);
        return {
          insert(snippet) {
            if (view.current !== v) return false;
            // The mapped upload anchor may still be inside the previous caption.
            // Move the anchor itself so later files in this batch keep their order.
            const tree = ensureSyntaxTree(v.state, point.offset) ?? markdownParser.parse(v.state.doc.toString());
            const cursor = tree.cursorAt(point.offset, -1);
            do {
              if (isFigureParagraph(cursor.node, (a, b) => v.state.sliceDoc(a, b))) {
                point.offset = cursor.to;
                break;
              }
            } while (cursor.parent());
            return insertBlock(snippet, point.offset);
          },
          release: () => insertionPoints.delete(point),
        };
      },
      insertFootnote() {
        if (v.state.readOnly) return;
        const id = nextFootnoteId(v.state.doc.toString());
        const at = v.state.selection.main.to;
        const end = v.state.doc.length;
        const tail = v.state.doc.sliceString(Math.max(0, end - 2), end);
        const gap = end === 0 ? "" : tail.endsWith("\n\n") ? "" : tail.endsWith("\n") ? "\n" : "\n\n";
        const definition = `${gap}[^${id}]: `;
        v.dispatch({
          changes: [{ from: at, insert: `[^${id}]` }, { from: end, insert: definition }],
          selection: EditorSelection.cursor(end + `[^${id}]`.length + definition.length),
          scrollIntoView: true,
          userEvent: "input",
        });
        v.focus();
      },
    });
    const currentPlace = (): Place | null => {
      if (!measured) return null;
      const edge = v.scrollDOM.getBoundingClientRect();
      if (!edge.height) return null;
      // Sample the very top, so a partially visible wrapped row is retained.
      const top = v.posAtCoords({ x: edge.left, y: edge.top });
      if (top === null) return null;
      const coordinates = v.coordsAtPos(top);
      if (!coordinates) return null;
      return { anchor: v.state.selection.main.anchor, head: v.state.selection.main.head, top, offset: coordinates.top - edge.top };
    };
    const savePosition = () => {
      const place = currentPlace();
      if (place) onPosition?.({ path, ...place });
    };
    window.addEventListener("pagehide", savePosition);
    return () => {
      // React's development setup/cleanup/setup must not replace the retained
      // scroll target with zero before CodeMirror has had a layout pass.
      if (measured || retained) states?.set(path, { state: v.state, scroll: retained && !measured ? retained.scroll : v.scrollSnapshot() });
      cancelAnimationFrame(scrollFrame);
      window.removeEventListener("pagehide", savePosition);
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the view is recreated per record
  }, [path, readOnly]);

  // Language changes reconfigure chrome in place, preserving document, history and selection.
  useEffect(() => {
    // A new chapter already has these phrases and current translated chrome.
    // Refreshing its decorations before the first measurement loses the retained
    // scroll anchor. Only an actual language change needs an async reconfigure.
    if (phraseLocale.current === locale) {
      setPhraseProblem(false);
      return;
    }
    let current = true;
    const apply = (loaded: typeof englishCodeMirrorPhrases) => {
      phraseCache.set(locale, loaded);
      if (!current) return;
      phrases.current = loaded;
      phraseLocale.current = locale;
      setPhraseProblem(false);
      view.current?.dispatch({ effects: [language.current.reconfigure(translatedExtensions()), refreshChapterCards.of(null), refreshLivePreview.of(null)] });
    };
    const cached = phraseCache.get(locale);
    if (cached) apply(cached);
    else void loadCodeMirrorPhrases(locale).then(apply).catch(() => { if (current) setPhraseProblem(true); });
    return () => { current = false; };
    // Also cancel a pending phrase load when the active record changes, so
    // its old path cannot overwrite the new editor’s accessible name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale, path]);

  // Adopt text the session changed underneath us (another view, a resolved conflict).
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    const incoming = text.replace(/\r\n?/g, "\n");
    if (current === incoming) {
      emitted.current = [];
      return;
    }
    const echo = emitted.current.indexOf(incoming);
    if (echo >= 0) {
      emitted.current = emitted.current.slice(echo + 1);
      return;
    }
    emitted.current = [];
    let from = 0;
    while (from < current.length && from < incoming.length && current[from] === incoming[from]) from++;
    let endA = current.length;
    let endB = incoming.length;
    while (endA > from && endB > from && current[endA - 1] === incoming[endB - 1]) {
      endA--;
      endB--;
    }
    v.dispatch({ changes: { from, to: endA, insert: incoming.slice(from, endB) }, annotations: [remote.of(true), Transaction.addToHistory.of(false)] });
  }, [text]);

  // The view builds decorations from these values on mount. Refresh only
  // inputs that changed afterward, including when returning to a chapter.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const previous = decorated.current;
    decorated.current = { insight, chapters, livePreview };
    const effects = [];
    if (previous.livePreview !== livePreview) preview.current?.set(v, livePreview);
    else if (previous.insight !== insight && livePreview) effects.push(refreshLivePreview.of(null));
    if (previous.chapters !== chapters) effects.push(refreshChapterCards.of(null));
    if (effects.length) v.dispatch({ effects });
  }, [insight, chapters, livePreview]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const signature = JSON.stringify(diagnostics.map((d) => [d.from, d.to, d.severity, d.message]));
    if (signature === shownDiagnostics.current) return;
    shownDiagnostics.current = signature;
    const length = v.state.doc.length;
    const cm: CmDiagnostic[] = diagnostics.map((d) => {
      const from = Math.min(d.from, length);
      const line = v.state.doc.lineAt(from);
      const to = d.to > d.from ? Math.min(d.to, length) : Math.min(line.to, from + 1);
      const actions = fixesFor(d, latest.current.insight, (query) => latest.current.onFindSource?.(query));
      return { from, to: Math.max(to, from), severity: d.severity, message: d.message, source: d.origin === "typst" ? "Typst" : "writer", ...(actions.length ? { actions } : {}) };
    });
    v.dispatch(setDiagnostics(v.state, cm));
  }, [diagnostics]);

  // Anchors are placed against the text they were located in; one render late
  // they are mapped through the edits since, so they never lag a keystroke.
  useEffect(() => {
    const v = view.current;
    if (v) showCommentAnchors(v, anchors ?? [], activeComment);
  }, [anchors, activeComment, path, readOnly]);

  return <><div className="editor" ref={host} />{phraseProblem && <p role="status">{t`The editor language could not be loaded. You can keep writing.`}</p>}</>;
});
