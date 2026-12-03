// @vitest-environment jsdom
import { act, cleanup } from "@testing-library/react";
import { render } from "../test/render.js";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Editor, type EditorProps, type RetainedEditor } from "./Editor.js";
import { DEFAULT_LAYOUT } from "../ui/layout.js";
import { runtime } from "../i18n/app.js";
import { loadCodeMirrorPhrases } from "@mdbase-dev/i18n/codemirror";
import { t } from "@lingui/core/macro";

beforeEach(() => {
  // Layout is exercised in the real-browser recovery regression. This test
  // checks CodeMirror's editing facets without jsdom's absent text geometry.
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
});
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await runtime.selectLocale("en"); });

it.each(["\r\n", "\r", "\n"])("normalizes %j before computing the first body position and clamping restored selection", newline => {
  const text = `# Chapter${newline}${newline}`;
  const props: EditorProps = {
    path: "chapter.md", text, readOnly: false, livePreview: false, diagnostics: [],
    completion: { library: [], labels: [], recordPaths: [] },
    insight: { library: new Map(), references: new Map(), labels: new Map() }, onChange: vi.fn(),
  };
  const rendered = render(<Editor {...props} />);
  const getView = () => EditorView.findFromDOM(rendered.container.querySelector<HTMLElement>(".cm-editor")!)!;
  expect(getView().state.doc.toString()).toBe("# Chapter\n\n");
  expect(getView().state.selection.main.head).toBe(getView().state.doc.length);
  rendered.rerender(<Editor key="restored" {...props} position={{ path: props.path, anchor: text.length + 10, head: text.length + 20, top: text.length + 30, offset: 0 }} />);
  expect(getView().state.selection.main.anchor).toBe(getView().state.doc.length);
  expect(getView().state.selection.main.head).toBe(getView().state.doc.length);
});

it("advertises paused editing and becomes editable after recovery is reviewed", () => {
  const props: EditorProps = {
    states: new Map<string, RetainedEditor>(), path: "main.md", text: "Collection text",
    readOnly: true, livePreview: false, diagnostics: [],
    completion: { library: [], labels: [], recordPaths: [] },
    insight: { library: new Map(), references: new Map(), labels: new Map() },
    onChange: vi.fn(),
  };
  const rendered = render(<Editor {...props} />);
  const editor = () => {
    const element = rendered.container.querySelector<HTMLElement>(".cm-editor");
    if (!element) throw new Error("Missing editor");
    return EditorView.findFromDOM(element)!;
  };
  expect(editor().state.readOnly).toBe(true);
  expect(editor().contentDOM.getAttribute("contenteditable")).toBe("false");
  expect(editor().contentDOM.getAttribute("aria-readonly")).toBe("true");
  rendered.rerender(<Editor {...props} readOnly={false} />);
  expect(editor().state.readOnly).toBe(false);
  expect(editor().contentDOM.getAttribute("contenteditable")).toBe("true");
  expect(editor().state.doc.toString()).toBe("Collection text");
});

it.each(["en", "ja", "de", "it"] as const)("reuses %s phrases synchronously across keyed chapter remounts before scroll measurement", async (locale) => {
  await runtime.selectLocale(locale);
  const phrases = await loadCodeMirrorPhrases(locale);
  const props: EditorProps = {
    states: new Map<string, RetainedEditor>(), path: "first.md", text: "First chapter",
    readOnly: false, livePreview: false, diagnostics: [],
    completion: { library: [], labels: [], recordPaths: [] },
    insight: { library: new Map(), references: new Map(), labels: new Map() }, onChange: vi.fn(),
  };
  const rendered = render(<Editor key="first.md" {...props} />);
  await act(async () => { await loadCodeMirrorPhrases(locale); });
  const getView = () => EditorView.findFromDOM(rendered.container.querySelector<HTMLElement>(".cm-editor")!)!;
  expect(getView().state.phrase("Find")).toBe(phrases["Find"]);
  const first = getView();
  const dispatch = vi.spyOn(EditorView.prototype, "dispatch");
  // WorkspaceView uses key={active}: changing props on the same instance hid
  // the regression, since its phrase refs survived while real chapters' didn't.
  rendered.rerender(<Editor key="second.md" {...props} path="second.md" text="Second chapter" />);
  const view = getView();
  expect(view).not.toBe(first);
  const initialPhrase = view.state.phrase("Find");
  dispatch.mockClear();
  await act(async () => { await loadCodeMirrorPhrases(locale); });
  expect(dispatch).not.toHaveBeenCalled();
  expect(initialPhrase).toBe(phrases["Find"]);
  const path = "second.md";
  expect(view.contentDOM.getAttribute("aria-label")).toBe(t`Markdown for ${path}`);
});

it("keeps every source line visible with workspace defaults, wherever the caret is", () => {
  const text = "first\nsecond\n\nthird\nfourth";
  const props: EditorProps = {
    ...DEFAULT_LAYOUT, path: "lines.md", text, readOnly: false, diagnostics: [],
    completion: { library: [], labels: [], recordPaths: [] },
    insight: { library: new Map(), references: new Map(), labels: new Map() }, onChange: vi.fn(),
  };
  const rendered = render(<Editor {...props} />);
  const view = EditorView.findFromDOM(rendered.container.querySelector<HTMLElement>(".cm-editor")!)!;
  const lines = () => [...view.contentDOM.querySelectorAll(".cm-line")].map(el => el.textContent);
  expect(lines()).toEqual(text.split("\n"));
  act(() => view.dispatch({ selection: { anchor: text.length } }));
  expect(lines()).toEqual(text.split("\n"));
  expect(view.state.doc.toString()).toBe(text);
});

function editorForPaste() {
  const onChange = vi.fn();
  const onImageFiles = vi.fn();
  const rendered = render(<Editor path="chapter.md" text="Before replace me after" readOnly={false} diagnostics={[]}
    completion={{ library: [], labels: [], recordPaths: [] }}
    insight={{ library: new Map(), references: new Map(), labels: new Map() }} onChange={onChange} onImageFiles={onImageFiles} />);
  const view = EditorView.findFromDOM(rendered.container.querySelector<HTMLElement>(".cm-editor")!)!;
  function paste(text: string, html?: string, files: File[] = []) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      files, types: html ? ["text/plain", "text/html"] : ["text/plain"],
      getData: (type: string) => type === "text/plain" ? text : type === "text/html" ? html ?? "" : "",
    } });
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: 7, head: 17 } });
      view.contentDOM.dispatchEvent(event);
    });
  }
  return { view, paste, onChange, onImageFiles };
}

it("pastes formatted prose over the selection as Markdown through the normal editor change callback", () => {
  const { paste, onChange } = editorForPaste();
  paste("Bold, italic and source.", '<p><strong>Bold</strong>, <em>italic</em> and <a href="https://example.org/source">source</a>.</p>');
  expect(onChange).toHaveBeenLastCalledWith("Before **Bold**, *italic* and [source](https://example.org/source). after");
});

it("inserts the original text unchanged when the clipboard offers plain text", () => {
  const { paste, onChange } = editorForPaste();
  paste("**already Markdown**\n  second line");
  expect(onChange).toHaveBeenLastCalledWith("Before **already Markdown**\n  second line after");
});

it("sends pasted images through figure insertion even when the clipboard also offers rich text", () => {
  const { view, paste, onChange, onImageFiles } = editorForPaste();
  const image = new File(["image fixture"], "figure.png", { type: "image/png" });
  paste("Figure", "<b>Figure</b>", [image]);
  expect(onImageFiles).toHaveBeenCalledWith([image]);
  expect(onChange).not.toHaveBeenCalled();
  expect(view.state.doc.toString()).toBe("Before replace me after");
});
