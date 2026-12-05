import { Trans } from "@lingui/react/macro";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
// The manuscript's settings: its frontmatter, edited as fields in a sheet beside
// the preview, so a new style or layout shows as it is chosen. Each field
// keeps its own draft while focused and commits after a pause or on blur, so
// typing never writes a half-parsed value per keystroke, and a change made
// elsewhere (another app, "Use theirs") shows up in every field not being
// edited. Problems with a setting appear under its field.
import type { JsonObject } from "@mdbase-dev/sdk";
import { Select, type SelectItems } from "@mdbase-dev/ui/select";
import { LOCALES, STYLES } from "@mdbase-writer/core/styles";
import { TEMPLATES, type MetaField } from "@mdbase-writer/core/meta";
import { collectionLayouts, formatLayoutName, layoutStyle } from "@mdbase-writer/core/layouts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { WriterDiagnostic } from "../compile/protocol.js";
import type { ManuscriptWorkspace, RecordView } from "../workspace/workspace.js";
import { ChevronUp, CloseIcon, MinusIcon, PlusIcon } from "./icons.js";
import { layoutDescription, styleName, templateName } from "./names.js";
import { isBundledLayout, LayoutGallery, layoutThumbnail } from "./LayoutGallery.js";
import { intlLocale } from "../i18n/presentation.js";
import { InterfaceLanguage } from "../i18n/provider.js";
import { useOverlay } from "@mdbase-dev/ui/overlay";

type JsonValue = JsonObject[string];

const COMMIT_AFTER_MS = 600;


export interface SettingsFocus {
  readonly field: MetaField;
  /** Changes on every request, so asking for the same field again refocuses it. */
  readonly nonce: number;
}

export function Settings({
  workspace,
  view,
  filePaths,
  problems,
  open,
  modal = false,
  onClose,
  focus,
  livePreview = true,
  onLivePreview,
  onDelete,
}: {
  workspace: ManuscriptWorkspace;
  view: RecordView | undefined;
  filePaths: readonly string[];
  problems: readonly WriterDiagnostic[];
  open: boolean;
  modal?: boolean;
  onClose(): void;
  focus: SettingsFocus | null;
  livePreview?: boolean;
  onLivePreview?(): void;
  onDelete?(): void;
}) {
  useLingui();
  const titleId = useId();
  const { ref: sheet, present } = useOverlay<HTMLDialogElement>(open);
  useLayoutEffect(() => {
    const dialog = sheet.current;
    if (!dialog) return;
    dialog.close();
    if (open && modal) dialog.showModal();
    else if (present) dialog.show();
    if (open && !focus) dialog.querySelector<HTMLElement>("input, textarea, button.mdbase-select")?.focus();
  }, [open, modal, present, Boolean(view)]);
  // Escape closes the sheet wherever focus is, unless something else (a choice list,
  // a menu, the editor's completions, a dialog) took it first.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]:not([inert]):not(.settings-sheet)")) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (!view || !present) return null;
  const fm = view.snapshot.frontmatter;
  const patch = (p: Partial<JsonObject>) => workspace.patchFrontmatter(workspace.main, p);
  const str = (k: string) => (typeof fm[k] === "string" ? (fm[k] as string) : typeof fm[k] === "number" ? String(fm[k]) : "");
  const problemsFor = (field: MetaField) => problems.filter((d) => d.field === field);
  const props = (field: MetaField) => ({ field, problems: problemsFor(field), focus });
  const textProps = (field: MetaField, value: (text: string) => JsonValue | undefined) => ({
    ...props(field),
    onDraft: (text: string) => workspace.stageFrontmatter(workspace.main, { [field]: value(text) }),
    onCommit: (text: string) => patch({ [field]: value(text) }),
  });
  const cslFiles = filePaths.filter((p) => /\.csl$/i.test(p)).sort();
  const typFiles = filePaths.filter((p) => /\.typ$/i.test(p) && !/(^|\/)_extensions\//.test(p)).sort();
  const extensions = collectionLayouts(workspace.main, filePaths);
  const bibFiles = filePaths.filter((p) => /\.(bib|bibtex|json|ya?ml)$/i.test(p) && !/(^|\/)_/.test(p)).sort();
  const style = str("csl") || "chicago-notes-bibliography";
  const template = str("template") || formatLayoutName(fm["format"]) || "article";
  const bibliography = (Array.isArray(fm["bibliography"]) ? fm["bibliography"] : [fm["bibliography"]]).filter((b): b is string => typeof b === "string" && b.trim() !== "");
  // Pandoc writes `author`, the manuscript type `authors`: edit the one the record has.
  const authorsKey = !("authors" in fm) && "author" in fm ? "author" : "authors";

  return (
    <div className="overlay-host"><dialog
      ref={sheet}
      className="settings-sheet mdbase-overlay"
      data-open={open}
      inert={!open}
      aria-hidden={!open || undefined}
      role="dialog"
      aria-modal={modal}
      aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        if (!modal || event.key !== "Tab" || event.defaultPrevented) return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button, input, textarea, select, [tabindex="0"]')].filter(element => element.checkVisibility() && !element.matches(":disabled") && !element.closest("[inert]"));
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
    >
      <header className="settings-sheet-header">
        <h2 id={titleId}><Trans>Manuscript settings</Trans></h2>
        <button type="button" className="mdbase-icon-button" onClick={onClose} aria-label={t`Close settings`} title={t`Close (Escape)`}>
          <CloseIcon />
        </button>
      </header>
      <fieldset className="settings" disabled={view.snapshot.state === "deleted" || workspace.getSnapshot().recoveredDrafts.has(workspace.main)}>
        <div className="span-2">
          <TextField label={t`Title`} multiline={1} grow singleLine value={str("title")} {...textProps("title", v => v)} />
        </div>
        <div className="span-2">
          <TextField label={t`Subtitle`} multiline={1} grow singleLine value={str("subtitle")} {...textProps("subtitle", v => v || undefined)} />
        </div>
        <div className="span-2">
          <AuthorsField
            label={t`Authors`}
            value={authorList(fm["authors"] ?? fm["author"])}
            onCommit={(authors) => patch({ [authorsKey]: authors.length ? authors.map(toAuthor) : undefined })}
            {...props("authors")}
            onDraft={(draft) => {
              const authors = parseAuthors(draft);
              workspace.stageFrontmatter(workspace.main, { [authorsKey]: authors.length ? authors : undefined });
            }}
          />
        </div>
        <TextField label={t`Date`} hint={t`as it should appear`} value={str("date")} {...textProps("date", v => v || undefined)} />
        <div className="span-2">
          <TextField label={t`Abstract`} multiline={7} grow value={str("abstract")} {...textProps("abstract", v => v || undefined)} />
        </div>
        <SelectField
          label={t`Citation style`}
          value={style}
          onCommit={(v) => patch({ csl: v })}
          options={[
            ...STYLES.map((s) => ({ value: s.id as string, label: styleName(s.id) })),
            ...fileOptions(t`From the collection`, cslFiles, style, STYLES.map((s) => s.id)),
          ]}
          {...props("csl")}
        />
        <LayoutField
          value={template}
          style={style}
          onCommit={(v) => patch({ template: v })}
          onStyle={(csl) => patch({ csl })}
          collection={[
            ...(extensions.length ? [{ label: t`Quarto extensions in the collection`, options: extensions.map((e) => ({ value: e, label: e })) }] : []),
            ...fileOptions(t`Typst templates in the collection`, typFiles, template, [...TEMPLATES, ...extensions]),
          ]}
          {...props("template")}
          label={t`Layout`}
        />
        <label className="pref-row">
          <input type="checkbox" checked={fm["number-sections"] !== false} onChange={(e) => patch({ "number-sections": e.target.checked })} />
          <span><Trans>Number sections</Trans></span>
        </label>
        <label className="pref-row">
          <input type="checkbox" checked={fm["toc"] === true} onChange={(e) => patch({ toc: e.target.checked })} />
          <span><Trans>Table of contents</Trans></span>
        </label>
        <div className="span-2">
          <TextField
            label={t`Bibliography files`}
            hint={t`.bib or CSL-JSON in the collection, besides Reader’s sources; separate several with commas`}
            list={bibFiles.map((f) => [f, f])}
            value={bibliography.join(", ")}
            {...textProps("bibliography", bibliographyValue)}
          />
        </div>
        <TextField
          label={t`Language`}
          hint={t`for citation terms and hyphenation`}
          placeholder={t`The style’s own (usually en-US)`}
          list={LOCALES.map((l) => [l, new Intl.DisplayNames([intlLocale()], { type: "language" }).of(l) ?? l])}
          value={str("lang")}
          {...textProps("lang", v => v.trim() || undefined)}
        />
      </fieldset>
      <p className="muted small dialog-note"><Trans>Changes are saved to the manuscript’s frontmatter as you type, and the preview follows them.</Trans></p>
      <section className="editor-prefs">
        <h2><Trans>Interface language</Trans></h2>
        <InterfaceLanguage />
        <p className="muted small dialog-note"><Trans>This changes the interface in this browser, not the manuscript’s language.</Trans></p>
      </section>
      {onLivePreview && (
        <section className="editor-prefs" aria-labelledby={`${titleId}-editor`}>
          <h2 id={`${titleId}-editor`}><Trans>Editor preferences</Trans></h2>
          <label className="pref-row" title={t`Citations show who they cite, figures and tables are drawn, and marks are hidden until the cursor reaches their line. The text is not changed.`}>
            <input type="checkbox" checked={livePreview} onChange={onLivePreview} />
            <span><Trans>Read as the manuscript<span className="muted small">Off shows the Markdown as written</span></Trans></span>
          </label>
          <p className="muted small dialog-note"><Trans>This applies in this browser, to every manuscript.</Trans></p>
        </section>
      )}
      {onDelete && view.snapshot.state !== "deleted" && (
        <section className="editor-prefs">
          <h2><Trans>Manuscript</Trans></h2>
          <div>
            <button type="button" className="mdbase-button is-danger" onClick={onDelete}>
              <Trans>Delete document…</Trans>
            </button>
          </div>
        </section>
      )}
    </dialog></div>
  );
}

/** One file as a string, several as a list (as Quarto writes them). */
function bibliographyValue(text: string): string | string[] | undefined {
  const files = text.split(",").map((f) => f.trim()).filter(Boolean);
  return files.length > 1 ? files : files[0];
}

function fileOptions(label: string, files: readonly string[], current: string, bundled: readonly string[]): SelectItems {
  // A value naming a file the index does not list (yet) still shows as chosen.
  const all = !bundled.includes(current) && !files.includes(current) ? [current, ...files] : files;
  return all.length ? [{ label, options: all.map((f) => ({ value: f, label: f })) }] : [];
}

interface FieldProps {
  field: MetaField;
  label: string;
  hint?: string;
  problems: readonly WriterDiagnostic[];
  focus: SettingsFocus | null;
  onDraft?(value: string): void;
}

function FieldFrame({ label, hint, problems, children, id }: FieldProps & { children: ReactNode; id: string }) {
  useLingui();
  return (
    <label className={problems.length ? "has-problem" : undefined}>
      <span>
        {label} {hint && <span className="muted small">{hint}</span>}
      </span>
      {children}
      {problems.map((p, i) => (
        <span key={i} id={i === 0 ? id : undefined} className={`field-problem severity-${p.severity}`}>
          {p.message}
        </span>
      ))}
    </label>
  );
}

/** Focuses the control when its field is asked for (from the Problems list). */
function useFocusRequest(field: MetaField, focus: SettingsFocus | null, element: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (focus?.field !== field) return;
    const el = element.current;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.focus({ preventScroll: true });
  }, [field, focus, element]);
}

function TextField(props: FieldProps & {
  value: string;
  onCommit(value: string): void;
  /** Rows of a text area (a text field without it); with `grow`, the fewest it shows. */
  multiline?: number;
  /** The text area grows with its text. */
  grow?: boolean;
  /** One line of text that wraps: Enter does not add a line break. */
  singleLine?: boolean;
  placeholder?: string;
  list?: readonly (readonly [string, string])[];
}) {
  useLingui();
  const { value, onCommit, onDraft, multiline, grow, singleLine, placeholder, list, field, problems, focus } = props;
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const element = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const problemId = useId();
  const listId = useId();
  useFocusRequest(field, focus, element);
  useLayoutEffect(() => {
    const el = element.current;
    if (!grow || !el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [grow, draft]);

  // Follow the record while this field is not being edited.
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  // A draft still waiting to commit (the sheet closed mid-pause) is saved, not dropped.
  const pending = useRef<{ draft: string; value: string; onCommit(value: string): void }>({ draft, value, onCommit });
  pending.current = { draft, value, onCommit };
  useEffect(
    () => () => {
      if (timer.current === undefined) return;
      clearTimeout(timer.current);
      const { draft: last, value: saved, onCommit: save } = pending.current;
      if (last !== saved) save(last);
    },
    [],
  );

  const commit = (next: string) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (next !== value) onCommit(next);
  };
  const common = {
    ref: element,
    value: draft,
    placeholder,
    "aria-invalid": problems.length > 0 || undefined,
    "aria-describedby": problems.length ? problemId : undefined,
    onFocus: () => (editing.current = true),
    onBlur: () => {
      editing.current = false;
      commit(draft);
    },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const next = singleLine ? e.target.value.replace(/\s*\n\s*/g, " ") : e.target.value;
      setDraft(next);
      onDraft?.(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => commit(next), COMMIT_AFTER_MS);
    },
  };
  return (
    <FieldFrame {...props} id={problemId}>
      {multiline ? (
        <textarea
          className={`mdbase-field${grow ? " is-growing" : ""}`}
          rows={multiline}
          {...common}
          {...(singleLine ? { onKeyDown: (e: React.KeyboardEvent) => e.key === "Enter" && e.preventDefault() } : {})}
        />
      ) : <input className="mdbase-field" {...common} list={list ? listId : undefined} />}
      {list && (
        <datalist id={listId}>
          {list.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
        </datalist>
      )}
    </FieldFrame>
  );
}

function SelectField(props: FieldProps & { value: string; onCommit(value: string): void; options: SelectItems }) {
  useLingui();
  const { value, onCommit, field, problems, focus, options, label } = props;
  const element = useRef<HTMLButtonElement>(null);
  const problemId = useId();
  useFocusRequest(field, focus, element);
  return (
    <FieldFrame {...props} id={problemId}>
      <Select ref={element} aria-label={label} value={value} options={options} aria-invalid={problems.length > 0 || undefined} aria-describedby={problems.length ? problemId : undefined} onChange={onCommit} />
    </FieldFrame>
  );
}

/**
 * The layout: the chosen one's picture and name, with the gallery of bundled
 * layouts and the collection's own behind "Change…", so the sheet stays short.
 * A bundled layout that implies a citation style (IEEE's, APA's) offers it
 * when the manuscript uses another.
 */
function LayoutField(props: FieldProps & { value: string; style: string; onCommit(value: string): void; onStyle(style: string): void; collection: SelectItems }) {
  useLingui();
  const { value, style, onCommit, onStyle, collection, field, problems, focus, label } = props;
  const [browsing, setBrowsing] = useState(false);
  const element = useRef<HTMLButtonElement>(null);
  const problemId = useId();
  const galleryId = useId();
  useFocusRequest(field, focus, element);
  const bundled = isBundledLayout(value);
  const implied = bundled ? layoutStyle(value) : undefined;
  return (
    <div className={problems.length ? "layout-field has-problem" : "layout-field"}>
      <span className="field-label">{label}</span>
      <div className="layout-current">
        {bundled && <img src={layoutThumbnail(value)} alt="" />}
        <span className="layout-current-text">
          <span className="layout-name">{templateName(value)}</span>
          {bundled && <span className="layout-note">{layoutDescription(value)}</span>}
        </span>
        <button
          ref={element}
          type="button"
          className="mdbase-button"
          aria-expanded={browsing}
          aria-controls={galleryId}
          aria-invalid={problems.length > 0 || undefined}
          aria-describedby={problems.length ? problemId : undefined}
          onClick={() => setBrowsing(!browsing)}
        >
          {browsing ? t({ message: "Done", context: "close the layout gallery" }) : t({ message: "Change…", context: "open the layout gallery" })}
        </button>
      </div>
      {problems.map((p, i) => (
        <span key={i} id={i === 0 ? problemId : undefined} className={`field-problem severity-${p.severity}`}>{p.message}</span>
      ))}
      {implied && implied !== style && (
        <p className="layout-style-offer muted small">
          <Trans>This layout is meant for {styleName(implied)} citations.</Trans>{" "}
          <button type="button" className="text-button" onClick={() => onStyle(implied)}><Trans>Use {styleName(implied)}</Trans></button>
        </p>
      )}
      {browsing && (
        <div id={galleryId} className="layout-browse">
          <LayoutGallery compact label={label} value={value} onChange={onCommit} />
          {collection.length > 0 && (
            <label className="layout-collection">
              <span><Trans>From the collection</Trans></span>
              <Select aria-label={t`Layouts in the collection`} value={bundled ? "" : value} placeholder={t`Choose one…`} options={collection} onChange={onCommit} />
            </label>
          )}
        </div>
      )}
    </div>
  );
}

export interface Author {
  readonly name: string;
  readonly affiliation: string;
}

/** Authors as the record has them (strings or objects), as rows to edit. */
export function authorList(raw: JsonValue | undefined): Author[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .map((a): Author | null => {
      if (typeof a === "string") { const [name = "", ...rest] = a.split(";").map((p) => p.trim()); return { name, affiliation: rest.filter(Boolean).join("; ") }; }
      if (a && typeof a === "object" && !Array.isArray(a)) return { name: String(a["name"] ?? ""), affiliation: typeof a["affiliation"] === "string" ? a["affiliation"] : "" };
      return null;
    })
    .filter((a): a is Author => a !== null && (a.name !== "" || a.affiliation !== ""));
}

const toAuthor = (a: Author): JsonObject => (a.affiliation.trim() ? { name: a.name.trim(), affiliation: a.affiliation.trim() } : { name: a.name.trim() });
const authorsDraft = (authors: readonly Author[]) => authors.map((a) => [a.name, a.affiliation].filter((p) => p.trim()).join("; ")).join("\n");

/** Authors as rows of name and affiliation: add, remove or reorder them. */
function AuthorsField(props: FieldProps & { value: readonly Author[]; onCommit(authors: readonly Author[]): void }) {
  useLingui();
  const { value, onCommit, onDraft, field, problems, focus, label } = props;
  const [rows, setRows] = useState<Author[]>(() => [...value]);
  const editing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const element = useRef<HTMLDivElement>(null);
  const problemId = useId();
  useFocusRequest(field, focus, element);
  useEffect(() => {
    if (!editing.current) setRows([...value]);
  }, [value]);
  const same = (a: readonly Author[], b: readonly Author[]) => JSON.stringify(a.map(toAuthor)) === JSON.stringify(b.map(toAuthor));
  const commit = (next: readonly Author[]) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const kept = next.filter((a) => a.name.trim() || a.affiliation.trim());
    if (!same(kept, value)) onCommit(kept);
  };
  const pending = useRef({ rows, value, onCommit });
  pending.current = { rows, value, onCommit };
  useEffect(() => () => {
    if (timer.current === undefined) return;
    clearTimeout(timer.current);
    const { rows: last, value: saved, onCommit: save } = pending.current;
    const kept = last.filter((a) => a.name.trim() || a.affiliation.trim());
    if (!same(kept, saved)) save(kept);
  }, []);
  const change = (next: Author[], immediate = false) => {
    setRows(next);
    onDraft?.(authorsDraft(next));
    clearTimeout(timer.current);
    if (immediate) commit(next);
    else timer.current = setTimeout(() => commit(next), COMMIT_AFTER_MS);
  };
  const shown = rows.length ? rows : [{ name: "", affiliation: "" }];
  return (
    <div className={`authors-field${problems.length ? " has-problem" : ""}`} ref={element} role="group" aria-label={label} aria-describedby={problems.length ? problemId : undefined}>
      <span className="authors-label">{label}</span>
      {shown.map((author, i) => (
        <div key={i} className="author-row" onFocus={() => (editing.current = true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { editing.current = false; commit(rows); } }}>
          <input className="mdbase-field" value={author.name} placeholder={t`Name`} aria-label={t`Author ${i + 1} name`} onChange={(e) => change(shown.map((a, j) => (j === i ? { ...a, name: e.target.value } : a)))} />
          <input className="mdbase-field" value={author.affiliation} placeholder={t`Affiliation`} aria-label={t`Author ${i + 1} affiliation`} onChange={(e) => change(shown.map((a, j) => (j === i ? { ...a, affiliation: e.target.value } : a)))} />
          <button type="button" className="mdbase-icon-button is-small" aria-label={t`Move author ${i + 1} up`} title={t`Move up`} disabled={i === 0} onClick={() => change(shown.map((a, j) => (j === i - 1 ? shown[i]! : j === i ? shown[i - 1]! : a)), true)}>
            <ChevronUp />
          </button>
          <button type="button" className="mdbase-icon-button is-small" aria-label={t`Remove author ${i + 1}`} title={t`Remove`} disabled={shown.length === 1 && !author.name && !author.affiliation} onClick={() => change(shown.filter((_, j) => j !== i), true)}>
            <MinusIcon />
          </button>
        </div>
      ))}
      <div className="author-actions">
        <button type="button" className="text-button" onClick={() => change([...shown, { name: "", affiliation: "" }])}><Trans>
          <PlusIcon />
          Add author
        </Trans></button>
      </div>
      {problems.map((p, i) => (
        <span key={i} id={i === 0 ? problemId : undefined} className={`field-problem severity-${p.severity}`}>{p.message}</span>
      ))}
    </div>
  );
}

export function parseAuthors(text: string): JsonObject[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [name = "", ...rest] = l.split(";").map((s) => s.trim());
      const affiliation = rest.filter(Boolean).join("; ");
      return affiliation ? { name, affiliation } : { name };
    });
}
