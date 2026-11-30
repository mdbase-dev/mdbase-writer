import { t } from "@lingui/core/macro";
import { I18nProvider, useLingui } from "@lingui/react";
// A citation edited where it stands: click one (or press Alt-Enter on it) for
// a small form with a page for each source it cites, a way to take a source
// out, and a search to add another. Every change is written straight into the
// Markdown, so the form never holds anything the text does not; whatever it
// does not offer (a prefix, a suppressed author) is kept as written.
import { syntaxTree } from "@codemirror/language";
import { Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { closeHoverTooltips, EditorView, keymap, showTooltip, type Tooltip, type TooltipView } from "@codemirror/view";
import { LinkPicker } from "@mdbase-dev/ui/link-picker";
import { locatorAsTyped, locatorAsWritten, readCluster, writeCluster, type WrittenCiteItem } from "@mdbase-writer/core/cite-items";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import type { LibraryEntry } from "../backend/types.js";
import { i18n } from "../i18n/app.js";
import { CloseIcon } from "../ui/icons.js";
import { authorYear, searchLibrary, shortTitle } from "./library-search.js";

export interface CitationRange {
  readonly from: number;
  readonly to: number;
}

export interface CitationSources {
  /** Every source that can be cited, as completion lists them. */
  readonly library: readonly LibraryEntry[];
  readonly entries: ReadonlyMap<string, LibraryEntry>;
  /** Sources the manuscript already cites, offered first. */
  readonly cited?: { has(key: string): boolean } | undefined;
}

/** Sources offered to add before anything is typed, and for each search. */
const OFFERED = 8;
/** How far into a chip, in pixels, a press still counts as beside it. */
const EDGE = 4;

const setEditing = StateEffect.define<CitationRange | null>();

/** The citation whose form is open. It closes when the writer moves on or the text stops being a citation. */
const editing = StateField.define<CitationRange | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setEditing)) return e.value;
    if (!value || tr.selection) return null;
    if (!tr.docChanged) return value;
    const range = { from: tr.changes.mapPos(value.from, 1), to: tr.changes.mapPos(value.to, -1) };
    return citationItems(tr.state, range) ? range : null;
  },
});

/** Whether a citation's form is open (its hover card would only be in the way). */
export const editingCitation = (state: EditorState): boolean => Boolean(state.field(editing, false));

/** The bracketed citation `pos` is in or against. */
export function citationNear(state: EditorState, pos: number): CitationRange | null {
  for (const side of [1, -1] as const) {
    let node: { name: string; from: number; to: number; parent: unknown } | null = syntaxTree(state).resolveInner(pos, side);
    while (node && node.name !== "Citation") node = node.parent as typeof node;
    if (node && citationItems(state, node)) return { from: node.from, to: node.to };
  }
  return null;
}

/** The items of the citation written at `range`, or null when that text is not one. */
export function citationItems(state: EditorState, range: CitationRange): WrittenCiteItem[] | null {
  if (range.to - range.from < 4 || range.to > state.doc.length) return null;
  const text = state.sliceDoc(range.from, range.to);
  return /^\[[^[\]\n]*\]$/.test(text) ? readCluster(text.slice(1, -1)) : null;
}

/** What a writer may type after a key: nothing that would end the item or the citation. */
export const citationDetail = (typed: string): string => typed.replace(/[;[\]\n]/g, "");

/**
 * Writes `items` in place of the citation at `range`. With none left the
 * citation goes, with the space that set it off from the words before it.
 */
export function rewriteCitation(view: EditorView, range: CitationRange, items: readonly WrittenCiteItem[], userEvent: string): void {
  if (items.length) {
    const insert = `[${writeCluster(items)}]`;
    view.dispatch({ changes: { from: range.from, to: range.to, insert }, effects: setEditing.of({ from: range.from, to: range.from + insert.length }), userEvent });
    return;
  }
  const doc = view.state.doc;
  const before = doc.sliceString(Math.max(0, range.from - 1), range.from), after = doc.sliceString(range.to, range.to + 1);
  const from = before === " " && (!after || /[\s.,;:!?)\]”’»]/.test(after)) ? range.from - 1 : range.from;
  const to = from === range.from && after === " " && (!before || before === "\n") ? range.to + 1 : range.to;
  view.dispatch({ changes: { from, to }, selection: { anchor: from }, effects: setEditing.of(null), userEvent });
  view.focus();
}

/** Opens the form in place of the citation's hover card. */
const open = (view: EditorView, range: CitationRange): void => view.dispatch({ effects: [setEditing.of(range), closeHoverTooltips] });

/** Opens the form for the citation at the cursor; false when the cursor is not on one. */
export function editCitationAtCursor(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const range = citationNear(view.state, view.state.selection.main.head);
  if (!range) return false;
  open(view, range);
  return true;
}

/** Whether a click on the citation at `pos` would open its form: it is drawn as a chip and can be changed. */
export function citationOpensOnClick(view: EditorView, range: CitationRange): boolean {
  if (view.state.readOnly || !view.dom.classList.contains("is-live-preview")) return false;
  return !view.state.selection.ranges.some((r) => view.state.doc.lineAt(r.from).from <= range.to && view.state.doc.lineAt(r.to).to >= range.from);
}

export function citationEditor(sources: () => CitationSources, show: (key: string) => void): Extension {
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const close = (view: EditorView, focus: boolean) => {
    if (view.state.field(editing, false)) view.dispatch({ effects: setEditing.of(null) });
    if (focus) view.focus();
  };

  // One function for the form's whole life: CodeMirror keeps a tooltip whose
  // `create` it has seen, so the form survives its own edits to the text.
  const create = (view: EditorView): TooltipView => {
    const dom = document.createElement("div");
    dom.className = "cm-cite-editor";
    const root = createRoot(dom);
    const render = () => {
      const range = view.state.field(editing, false);
      const items = range ? citationItems(view.state, range) : null;
      if (!range || !items) return;
      root.render(
        <I18nProvider i18n={i18n}>
          <CitationForm
            items={items}
            sources={sources()}
            autoFocus={!coarse}
            onItems={(next, userEvent) => {
              const at = view.state.field(editing, false);
              if (at) rewriteCitation(view, at, next, userEvent);
            }}
            onShow={(key) => { close(view, false); show(key); }}
            onDone={() => close(view, true)}
          />
        </I18nProvider>,
      );
    };
    render();
    // A press anywhere else puts the form away; one in the text also moves the cursor, which does the same.
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !dom.contains(event.target)) close(view, false);
    };
    const left = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && !dom.contains(event.relatedTarget)) close(view, false);
    };
    document.addEventListener("mousedown", outside, true);
    dom.addEventListener("focusout", left);
    return {
      dom,
      update: render,
      // Under the citation itself. Where it starts a wrapped line, the position
      // before it is drawn at the end of the line above, so ask for what is drawn.
      getCoords(pos) {
        for (const chip of view.contentDOM.querySelectorAll(".cm-lp-chip.opens-form")) if (view.posAtDOM(chip) === pos) return chip.getBoundingClientRect();
        return (view.coordsAtPos(Math.min(pos + 1, view.state.doc.length), -1) ?? view.coordsAtPos(pos)) as NonNullable<ReturnType<EditorView["coordsAtPos"]>>;
      },
      destroy() {
        document.removeEventListener("mousedown", outside, true);
        dom.removeEventListener("focusout", left);
        queueMicrotask(() => root.unmount());
      },
    };
  };
  const form = showTooltip.compute([editing], (state): Tooltip | null => {
    const range = state.field(editing);
    return range ? { pos: range.from, above: false, create } : null;
  });

  const click = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || view.state.readOnly) return false;
      const chip = event.target instanceof Element ? event.target.closest(".cm-lp-chip.opens-form") : null;
      if (!chip) return false;
      // A press on the chip's very edge is aimed at the text beside it (the end
      // of a line that closes with a citation): the cursor goes there as usual.
      const box = chip.getBoundingClientRect();
      if (event.clientX < box.left + EDGE || event.clientX > box.right - EDGE) return false;
      const range = citationNear(view.state, view.posAtDOM(chip));
      if (!range) return false;
      // The cursor stays where the writer left it, so the line keeps reading as the manuscript.
      event.preventDefault();
      open(view, range);
      return true;
    },
  });

  const keys = Prec.high(keymap.of([
    { key: "Alt-Enter", run: editCitationAtCursor },
    { key: "Escape", run: (view) => { if (!view.state.field(editing)) return false; close(view, false); return true; } },
  ]));

  return [editing, form, click, keys];
}

function CitationForm({ items, sources, autoFocus, onItems, onShow, onDone }: {
  items: readonly WrittenCiteItem[];
  sources: CitationSources;
  autoFocus: boolean;
  onItems(items: readonly WrittenCiteItem[], userEvent: string): void;
  onShow(key: string): void;
  onDone(): void;
}) {
  useLingui();
  const [query, setQuery] = useState("");
  const pages = useRef<(HTMLInputElement | null)[]>([]);
  const add = useRef<HTMLInputElement>(null);
  /** The page field to move to once the source just added is drawn. */
  const [focusPage, setFocusPage] = useState<number | null>(null);
  useEffect(() => {
    if (focusPage === null || !pages.current[focusPage]) return;
    pages.current[focusPage]?.focus();
    setFocusPage(null);
  }, [focusPage, items.length]);
  const here = new Set(items.map((item) => item.key));
  const offered = searchLibrary(sources.library, query, OFFERED + here.size, sources.cited).filter((entry) => !here.has(entry.key)).slice(0, OFFERED);
  const name = (key: string) => {
    const entry = sources.entries.get(key);
    return entry ? authorYear(entry) || shortTitle(entry.title) : `@${key}`;
  };
  return (
    <div role="group" aria-label={t`Citation`} className="cite-form">
      <ul>
        {items.map((item, index) => {
          const entry = sources.entries.get(item.key);
          const who = entry ? authorYear(entry) : "";
          return (
            // A citation may name one source twice; its place tells them apart.
            <li key={`${index}:${item.key}`}>
              {entry ? (
                <button type="button" className="cite-form-source" onClick={() => onShow(item.key)} title={t`${entry.title} · Show in Sources`}>
                  {who && <span className="cite-form-who">{who}</span>}
                  <span className="cite-form-title">{shortTitle(entry.title)}</span>
                </button>
              ) : (
                <span className="cite-form-source">
                  <span className="cite-form-who">@{item.key}</span>
                  <span className="cite-form-title"><span className="cite-form-missing">{t`Not in your sources`}</span></span>
                </span>
              )}
              <PageField
                ref={(node) => { pages.current[index] = node; }}
                detail={item.detail}
                label={t`Page or locator for ${name(item.key)}`}
                autoFocus={autoFocus && index === 0}
                onDetail={(detail) => onItems(items.map((other, i) => (i === index ? { ...other, detail } : other)), "input.type")}
                onDone={onDone}
              />
              <button
                type="button"
                className="cite-form-remove"
                aria-label={items.length > 1 ? t`Take ${name(item.key)} out of this citation` : t`Remove this citation`}
                title={items.length > 1 ? t`Take ${name(item.key)} out of this citation` : t`Remove this citation`}
                onClick={() => {
                  // Focus must not be left on a button that is about to go.
                  if (items.length > 1) add.current?.focus();
                  onItems(items.filter((_, i) => i !== index), "delete");
                }}
              >
                <CloseIcon />
              </button>
            </li>
          );
        })}
      </ul>
      <LinkPicker
        ref={add}
        className="cite-form-add"
        label={t`Add a source to this citation`}
        placeholder={t`Add a source…`}
        query={query}
        onQueryChange={setQuery}
        options={offered.map((entry) => {
          const who = authorYear(entry), title = shortTitle(entry.title);
          return { id: entry.key, title: who || title, ...(who ? { detail: title } : {}) };
        })}
        emptyMessage={t`No source matches.`}
        onPick={(option) => {
          setQuery("");
          setFocusPage(items.length);
          onItems([...items, { lead: "", key: option.id, detail: "" }], "input");
        }}
        // Escape with the list closed ends the form; the field merely losing focus does not.
        onClose={() => { if (document.activeElement === add.current) onDone(); }}
      />
    </div>
  );
}

function PageField({ detail, label, autoFocus, onDetail, onDone, ref }: {
  detail: string;
  label: string;
  autoFocus: boolean;
  onDetail(detail: string): void;
  onDone(): void;
  ref(node: HTMLInputElement | null): void;
}) {
  // What is typed stays as typed ("12-") while the text takes its written form ("p. 12-").
  const [typed, setTyped] = useState(() => locatorAsTyped(detail));
  const written = useRef(detail);
  useEffect(() => {
    // The text changed some other way (an undo, another editor): show what it says now.
    if (detail === written.current) return;
    written.current = detail;
    setTyped(locatorAsTyped(detail));
  }, [detail]);
  return (
    <input
      ref={ref}
      className="mdbase-field cite-form-page"
      value={typed}
      // eslint-disable-next-line jsx-a11y/no-autofocus -- the form opens because the writer asked to change this citation.
      autoFocus={autoFocus}
      placeholder={t`Page`}
      aria-label={label}
      title={t`A page (12, 12–14) or a locator (ch. 3, sec. 2)`}
      autoComplete="off"
      spellCheck={false}
      onChange={(e) => {
        const next = citationDetail(e.target.value);
        setTyped(next);
        const now = locatorAsWritten(next);
        if (now === written.current) return;
        written.current = now;
        onDetail(now);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onDone();
      }}
    />
  );
}
