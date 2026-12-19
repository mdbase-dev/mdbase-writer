// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestApp } from "@mdbase-dev/sdk/testing";
import manifest from "../generated/mdbase-app.json";
import { App, WriterShell } from "../App.js";
import { createDemoApp, demoRecord, DemoWriterBackend } from "../backend/demo-fixture.js";
import { fail, ok } from "../backend/types.js";
import { render } from "../test/render.js";
import type { ManuscriptWorkspace } from "../workspace/workspace.js";
import { ConnectionNoticeContext, useWriterConnectionNotice } from "./connection-notice.js";
import { Manuscripts } from "./Manuscripts.js";

vi.mock("../compile/client.js", () => ({
  takeCompileClient: () => ({
    ready: Promise.resolve(0),
    send: vi.fn(),
    onResult: () => () => {},
    onFailure: () => () => {},
    onUnanswered: () => () => {},
    terminate() {},
  }),
}));
vi.mock("@myriaddreamin/typst.ts/renderer", () => ({
  createTypstRenderer: () => ({
    init: async () => {},
    runWithSession: (callback: (session: object) => Promise<void>) => callback({}),
  }),
}));
vi.mock("@mdbase-dev/ui/feedback", () => ({
  FeedbackButton: () => null,
  useFeedback: () => ({ reportError() {} }),
}));

const main = "first.md";
const chapter = "chapters/opening.md";
const originalChapter = "# Opening chapter\n\nOriginal text.\n";
let backend: DemoWriterBackend | undefined;
const originalMethods: Array<[object, string, PropertyDescriptor | undefined]> = [];

function supplyBrowserMethod(target: object, name: string, value: unknown) {
  originalMethods.push([target, name, Object.getOwnPropertyDescriptor(target, name)]);
  Object.defineProperty(target, name, { configurable: true, value });
}

beforeEach(() => {
  // Supply the missing browser APIs. The shared Dialog still owns autofocus,
  // keyboard dismissal and restoration of focus to its actual invoker.
  supplyBrowserMethod(HTMLDialogElement.prototype, "show", function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  supplyBrowserMethod(HTMLDialogElement.prototype, "showModal", function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
    this.focus();
  });
  supplyBrowserMethod(HTMLDialogElement.prototype, "close", function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  supplyBrowserMethod(Element.prototype, "getAnimations", () => []);
  supplyBrowserMethod(Element.prototype, "scrollIntoView", () => {});
  supplyBrowserMethod(HTMLElement.prototype, "checkVisibility", function (this: HTMLElement) {
    return this.isConnected && !this.closest("[hidden]");
  });
  supplyBrowserMethod(Range.prototype, "getClientRects", () => []);
  supplyBrowserMethod(Range.prototype, "getBoundingClientRect", () => new DOMRect());
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("ResizeObserver", Observer);
});

afterEach(() => {
  cleanup();
  backend?.dispose();
  backend = undefined;
  for (const [target, name, descriptor] of originalMethods.splice(0)) {
    if (descriptor) Object.defineProperty(target, name, descriptor);
    else Reflect.deleteProperty(target, name);
  }
  localStorage.clear();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function TestWriter({ collection }: { collection: DemoWriterBackend }) {
  const connection = useWriterConnectionNotice(collection.fixture.mdbase);
  return <ConnectionNoticeContext.Provider value={connection}>
    <WriterShell><Manuscripts backend={collection} /></WriterShell>
  </ConnectionNoticeContext.Provider>;
}

async function openWriter(extraChapter = false) {
  const app = await createDemoApp({ name: "Writing", records: [
    demoRecord(main, { type: "writer-manuscript", title: "First manuscript" }, "# First\n\n![[chapters/opening]]\n" + (extraChapter ? "\n![[chapters/ending]]\n" : "")),
    ...(extraChapter ? [demoRecord("chapters/ending.md", {}, "# Ending chapter\n")] : []),
    demoRecord("second.md", { type: "writer-manuscript", title: "Second manuscript" }, "# Second\n\nOther text.\n"),
    demoRecord(chapter, {}, originalChapter),
    demoRecord("source.md", { type: "reader-source", csl: { id: "reference", type: "book", title: "Reference book" } }, ""),
  ] });
  const collection = new DemoWriterBackend(app, "workspace-transitions");
  backend = collection;
  history.replaceState(null, "", "/?manuscript=first.md");
  render(<TestWriter collection={collection} />);
  await screen.findByRole("heading", { name: "First manuscript" });
  const workspace = (window as unknown as { writer?: { workspace: ManuscriptWorkspace | null } }).writer?.workspace;
  if (!workspace) throw new Error("Writer did not expose the open workspace.");
  await waitFor(() => {
    expect(workspace.getSnapshot().records.get(chapter)?.snapshot.state).toBe("saved");
    expect(workspace.getSnapshot().libraryLoad.phase).toBe("ready");
  });
  return { collection, workspace };
}

function press(button: HTMLElement) {
  button.focus();
  fireEvent.click(button);
}

it.each([
  { label: "one chapter", chapterCount: 1, withQuotation: false },
  { label: "one chapter and a Reader quotation", chapterCount: 1, withQuotation: true },
  { label: "a repeated chapter", chapterCount: 2, withQuotation: false },
])("shows seven words across Home and the workspace for $label", async ({ chapterCount, withQuotation }) => {
  vi.stubGlobal("IntersectionObserver", class extends IntersectionObserver {
    constructor(private readonly callback: IntersectionObserverCallback) { super(callback); }
    override observe(target: Element) {
      if (target.matches(".manuscript-row")) this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
    }
  });
  const title = "Harbor manuscript";
  const body = [
    "Opening words",
    ...Array<string>(chapterCount).fill("![[chapters/opening]]"),
    ...(withQuotation ? ["![[annotations/tides]]"] : []),
  ].join("\n\n");
  const app = await createDemoApp({ name: "Writing", records: [
    demoRecord(main, { type: "writer-manuscript", title }, body),
    demoRecord(chapter, {}, "Five words in this chapter.\n"),
    demoRecord("source.md", { type: "reader-source", csl: { id: "reference", type: "book", title: "Reference book" } }, ""),
    demoRecord("annotations/tides.md", { type: "reader-annotation", source: "[[source]]" }, "> Amber tides\n"),
  ] });
  const collection = new DemoWriterBackend(app, "workspace-word-count");
  backend = collection;
  render(<TestWriter collection={collection} />);

  const row = await screen.findByRole("button", { name: /^Harbor manuscript/ });
  await within(row).findByText(`${chapterCount} ${chapterCount === 1 ? "chapter" : "chapters"} · 7 words`);
  press(row);
  const toolbarWords = await screen.findByText("7 words", { selector: ".bar-words" });
  expect(toolbarWords.getAttribute("title")).toBe("In the whole manuscript; citations, code and math are not counted");
});

function seededOrder<T>(seed: number, items: readonly T[]): T[] {
  const remaining = [...items];
  const order: T[] = [];
  while (remaining.length) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const [next] = remaining.splice(Math.floor(seed / 2 ** 32 * remaining.length), 1);
    order.push(next!);
  }
  return order;
}

it.each(["failure", "success", "manual selection"] as const)("settles a delayed Continue chapter read after %s", async outcome => {
  const { collection } = await openWriter(true);
  press(await screen.findByRole("button", { name: /Opening chapter/ }));
  await screen.findByRole("textbox", { name: `Markdown for ${chapter}` });
  press(screen.getByRole("button", { name: "Manuscripts" }));
  const resume = await screen.findByRole("button", { name: /^Continue/ });

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const open = collection.records.open.bind(collection.records);
  vi.spyOn(collection.records, "open").mockImplementation(async (path, options) => {
    if (path === chapter) {
      await gate;
      if (outcome !== "success") throw new Error("Chapter read failed");
    }
    return open(path, options);
  });
  press(resume);
  await screen.findByText("Opening…");
  if (outcome === "manual selection") {
    press(await within(screen.getByRole("complementary", { name: "Manuscript sidebar" })).findByRole("button", { name: /Ending chapter/ }));
  }
  await act(async () => { release(); });
  const expectedChapter = outcome === "manual selection" ? "chapters/ending.md" : outcome === "success" ? chapter : main;
  await screen.findByRole("textbox", { name: `Markdown for ${expectedChapter}` });
  expect(document.querySelector(".toast[role=alert]")?.textContent ?? "").toEqual(
    outcome === "failure" ? expect.stringContaining(chapter) : "",
  );
});

it.each([17, 291, 1301])("keeps pane, panel and chapter state coherent (seed %i)", async seed => {
  const { workspace } = await openWriter();
  const layout = within(screen.getByRole("group", { name: "Editor and preview" }));
  const editor = screen.getByRole("region", { name: "Editor" });
  const preview = screen.getByRole("region", { name: "Preview" });
  for (const [name, editorHidden, previewHidden] of seededOrder(seed, [
    ["Editor only", false, true],
    ["Preview only", true, false],
    ["Editor and preview", false, false],
  ] as const)) {
    press(layout.getByRole("button", { name }));
    expect(layout.getByRole("button", { pressed: true }), name).toBe(layout.getByRole("button", { name }));
    expect(editor.hasAttribute("inert"), name).toBe(editorHidden);
    expect(preview.hasAttribute("inert"), name).toBe(previewHidden);
  }
  press(layout.getByRole("button", { name: "Editor and preview" }));

  const sidebar = screen.getByRole("complementary", { name: "Manuscript sidebar" });
  const sidebarToggle = within(screen.getByRole("group", { name: "Layout" })).getByRole("button", { name: "Sidebar" });
  press(sidebarToggle);
  expect(sidebarToggle.getAttribute("aria-pressed")).toBe("false");
  expect(sidebar.hasAttribute("inert")).toBe(true);
  expect(screen.queryByRole("complementary", { name: "Manuscript sidebar" })).toBeNull();
  press(sidebarToggle);

  const split = within(sidebar).getByRole("button", { name: "Split sidebar" });
  press(split);
  expect(within(sidebar).getByRole("tablist", { name: "Lower panel" })).toBeTruthy();
  press(within(sidebar).getByRole("button", { name: "Close the lower panel" }));
  expect(within(sidebar).queryByRole("tablist", { name: "Lower panel" })).toBeNull();
  expect(document.activeElement).toBe(split);

  const tabs = within(sidebar).getByRole("tablist", { name: "Sidebar" });
  const outline = within(tabs).getByRole("tab", { name: "Outline" });
  const sources = within(tabs).getByRole("tab", { name: /^Sources/ });
  const chapterButton = within(sidebar).getByRole("button", { name: /Opening chapter/ });
  press(chapterButton);
  expect(chapterButton.getAttribute("aria-current")).toBe("true");

  outline.focus();
  fireEvent.keyDown(outline, { key: "ArrowRight" });
  expect(sources.getAttribute("aria-selected")).toBe("true");
  expect(sources.tabIndex).toBe(0);
  expect(outline.tabIndex).toBe(-1);
  expect(within(sidebar).getByRole("tabpanel").id).toBe(sources.getAttribute("aria-controls"));
  await waitFor(() => expect(document.activeElement).toBe(sources));

  // Perform the panel and chapter switches in the same turn as the edit,
  // before the autosave debounce can expire.
  const local = originalChapter + `\nDraft for seed ${seed}.\n`;
  act(() => workspace.setBody(chapter, local));
  expect(workspace.hasUnsavedChanges()).toBe(true);
  const search = within(sidebar).getByRole("searchbox", { name: "Find a source" });
  fireEvent.change(search, { target: { value: "Reference" } });
  const reference = within(sidebar).getByRole("button", { name: /^Reference book/ });
  press(reference);
  expect(reference.getAttribute("aria-expanded")).toBe("true");
  expect(within(sidebar).getByRole("textbox", { name: "Page or locator for Reference book" })).toBeTruthy();
  press(outline);
  press(within(sidebar).getByRole("button", { name: /^First manuscript/ }));
  expect(within(sidebar).getByRole("button", { name: /^First manuscript/ }).getAttribute("aria-current")).toBe("true");
  press(within(sidebar).getByRole("button", { name: /Opening chapter/ }));
  expect(workspace.getSnapshot().records.get(chapter)?.snapshot.body).toBe(local);
  expect(editor.querySelector(".cm-content")?.textContent).toContain(`Draft for seed ${seed}.`);
  press(sources);
  expect(within(sidebar).getByRole("searchbox", { name: "Find a source" })).toBe(search);
  expect(search).toHaveProperty("value", "Reference");
  expect(reference.getAttribute("aria-expanded")).toBe("true");
  await act(async () => { expect((await workspace.retrySave()).ok).toBe(true); });
});

it("retries metadata, dismisses an export error and switches manuscripts through the save guard", async () => {
  const { workspace, collection } = await openWriter();
  const library = vi.spyOn(collection, "library").mockResolvedValue(fail("Library temporarily unavailable."));
  await act(async () => { await expect(workspace.retryMetadata()).rejects.toThrow("Library temporarily unavailable."); });
  const metadata = screen.getByText("Library temporarily unavailable.").closest('[role="alert"]') as HTMLElement;
  library.mockRestore();
  expect(within(metadata).getByText("Library temporarily unavailable.")).toBeTruthy();
  press(within(metadata).getByRole("button", { name: "Retry loading" }));
  await waitFor(() => {
    expect(workspace.getSnapshot().libraryLoad.phase).toBe("ready");
    expect(screen.queryByText("Library temporarily unavailable.")).toBeNull();
  });
  vi.spyOn(workspace, "exportPdf").mockResolvedValueOnce({ error: "Fixture export failed.", problems: [] });
  press(screen.getByRole("button", { name: "Export PDF" }));
  const exportError = (await screen.findByText("Fixture export failed.")).closest('[role="alert"]') as HTMLElement;
  expect(within(exportError).getByRole("button", { name: "Retry export" })).toBeTruthy();

  const local = originalChapter + "\nSaved before switching manuscripts.\n";
  act(() => workspace.setBody(chapter, local));
  press(within(exportError).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText("Fixture export failed.")).toBeNull();
  expect(workspace.hasUnsavedChanges()).toBe(true);
  press(screen.getByRole("button", { name: "Manuscripts" }));
  press(await screen.findByRole("button", { name: /Second manuscript/ }));
  await screen.findByRole("heading", { name: "Second manuscript" });
  expect(await collection.readBody(chapter)).toEqual({ ok: true, value: local });
  expect(screen.queryByText("Fixture export failed.")).toBeNull();
});

it("shows a confirmed manuscript as saved with a retained collection rejection, including after reopening", async () => {
  const { collection, workspace } = await openWriter();
  const { fixture } = collection;
  const client = fixture.client();
  const ledger = client.ledger;
  const original = ledger.getSnapshot();
  vi.spyOn(client, "ledger", "get").mockReturnValue({
    ...ledger,
    getSnapshot: () => ({
      ...original, restored: true, saveState: "rejected",
      rejected: [{
        mutationId: "11111111-1111-4111-8111-111111111111", records: [], createdAt: 0, state: "rejected",
        problem: { code: "conflict", recovery: "resolve_conflict", message: "Earlier change refused" },
      }],
    }),
  });
  act(() => fixture.controls.publishSnapshot(fixture.mdbase.getSnapshot()));
  const body = originalChapter + "Confirmed edit.";
  act(() => workspace.setBody(chapter, body));
  await act(async () => { expect((await workspace.retrySave()).ok).toBe(true); });
  expect(await collection.readBody(chapter)).toEqual({ ok: true, value: body });
  expect(fixture.mdbase.getSnapshot().sync).toMatchObject({ pending: 0, attention: ["rejected"] });
  expect(screen.queryByRole("button", { name: "Download local drafts" })).toBeNull();
  expect(screen.getByText("Saved")).toBeTruthy();

  cleanup();
  render(<TestWriter collection={collection} />);
  await screen.findByRole("heading", { name: "First manuscript" });
  expect(screen.queryByRole("button", { name: "Download local drafts" })).toBeNull();
  expect(screen.getByText("Saved")).toBeTruthy();
});

it("offers the local draft while the SDK cannot confirm a receipt and clears the notice when it settles", async () => {
  const { collection } = await openWriter();
  const { fixture } = collection;
  const client = fixture.client();
  const ledger = client.ledger;
  const original = ledger.getSnapshot();
  const snapshot = vi.spyOn(client, "ledger", "get").mockReturnValue({
    ...ledger,
    getSnapshot: () => ({
      ...original,
      saveState: "rejected",
      rejected: [{
        mutationId: "11111111-1111-4111-8111-111111111111", records: [], createdAt: 0, state: "rejected",
        problem: { code: "outcome_unknown", recovery: "resolve_outcome", message: "Missing receipt" },
      }],
    }),
  });
  act(() => fixture.controls.publishSnapshot(fixture.mdbase.getSnapshot()));
  expect(screen.getByText("Can't confirm this change was saved yet. Keep your copy.").classList.contains("is-attention")).toBe(true);
  expect(screen.getByRole("button", { name: "Download local drafts" })).toBeTruthy();

  snapshot.mockRestore();
  act(() => fixture.controls.publishSnapshot(fixture.mdbase.getSnapshot()));
  expect(screen.queryByRole("button", { name: "Download local drafts" })).toBeNull();
  expect(screen.getByText("Saved")).toBeTruthy();
});

it.each([17, 1301])("announces offline recovery and preserves both versions across dialog dismissal (seed %i)", async seed => {
  const { workspace, collection } = await openWriter();
  act(() => collection.fixture.controls.publishSnapshot({ ...collection.fixture.mdbase.getSnapshot(), transport: { kind: "offline" } }));
  expect(screen.getByText("Offline").getAttribute("aria-live")).toBe("polite");
  const offlineDraft = originalChapter + "\nOffline draft.\n";
  act(() => workspace.setBody(chapter, offlineDraft));
  expect(screen.getByText("Offline · waiting to sync")).toBeTruthy();
  act(() => collection.fixture.controls.publishSnapshot({ ...collection.fixture.mdbase.getSnapshot(), transport: null }));
  await act(async () => { expect((await workspace.retrySave()).ok).toBe(true); });
  expect(screen.queryByText(/^Offline(?: · waiting to sync)?$/)).toBeNull();
  expect(screen.getByText("Saved")).toBeTruthy();

  const local = offlineDraft + "\nLocal edit.\n";
  const remote = offlineDraft + "\nRemote edit.\n";
  act(() => {
    workspace.setBody(chapter, local);
    collection.replica.editElsewhere(chapter, { body: remote });
  });
  await act(async () => { expect((await workspace.retrySave(chapter)).ok).toBe(false); });
  press(await screen.findByRole("button", { name: /Opening chapter/ }));
  const compare = await screen.findByRole("button", { name: "Compare versions" });

  for (const dismissal of seededOrder(seed, ["keyboard", "button"] as const)) {
    press(compare);
    const dialog = screen.getByRole("dialog", { name: "Compare conflicting versions" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(within(dialog).getByRole("region", { name: "Your local text" }).textContent).toContain("Local edit.");
    expect(within(dialog).getByRole("region", { name: "Collection version" }).textContent).toContain("Remote edit.");
    const merge = within(dialog).getByRole("textbox", { name: /^Merged Markdown/ });
    expect(merge).toHaveProperty("value", local);
    fireEvent.change(merge, { target: { value: "Unapplied merge" } });
    if (dismissal === "keyboard") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    else press(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(compare);
    expect(workspace.getSnapshot().records.get(chapter)?.snapshot).toMatchObject({ state: "conflict", body: local });
  }

  const manuscripts = screen.getByRole("button", { name: "Manuscripts" });
  press(manuscripts);
  const guard = await screen.findByRole("dialog", { name: "Review local drafts" });
  press(within(guard).getByRole("button", { name: "Keep writing" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(manuscripts);
  expect(screen.getByRole("button", { name: "Compare versions" })).toBe(compare);
  press(compare);
  press(within(screen.getByRole("dialog")).getByRole("button", { name: "Use collection version" }));
  await waitFor(() => expect(workspace.getSnapshot().records.get(chapter)?.snapshot).toMatchObject({ state: "saved", body: remote }));
  expect(screen.queryByRole("button", { name: "Compare versions" })).toBeNull();
});

it.each([
  [ok("cancelled" as const), "File access was cancelled. Try adding the image again."],
  [fail<never>("Approve this Private collection again to allow Writer to add images, then try again."), "Approve this Private collection again to allow Writer to add images, then try again."],
] as const)("explains a stopped file access request for a chosen image", async (access, message) => {
  const {collection, workspace} = await openWriter();
  vi.spyOn(workspace, "allowFileWrites").mockResolvedValue(access);
  const write = vi.spyOn(collection, "writeFile");
  const input = document.querySelector<HTMLInputElement>('input[type=file][accept^="image/png"]')!;
  fireEvent.change(input, {target: {files: [new File(["image"], "sketch.png", {type: "image/png"})]}});
  expect(await screen.findByText(message)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

it("inserts consecutive figures outside the selected caption", async () => {
  const { workspace } = await openWriter();
  const sidebar = within(screen.getByRole("complementary", { name: "Manuscript sidebar" }));
  press(await sidebar.findByRole("button", { name: /Opening chapter/ }));
  const view = EditorView.findFromDOM(await screen.findByRole("textbox", { name: `Markdown for ${chapter}` }))!;
  act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
  const picker = document.querySelector<HTMLInputElement>('input[type=file][accept^="image/png"]')!;
  for (const names of [["reef"], ["map", "island"]]) {
    const name = names.at(-1)!;
    fireEvent.change(picker, { target: { files: names.map(n => new File([n], `${n}.png`, { type: "image/png" })) } });
    await waitFor(() => expect(view.state.doc.toString()).toContain(`{#fig-${name}}`));
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("Caption");
  }
  expect(workspace.getSnapshot().records.get(chapter)!.snapshot.body).toContain(
    "![Caption](figures/reef.png){#fig-reef}\n\n![Caption](figures/map.png){#fig-map}\n\n![Caption](figures/island.png){#fig-island}");
});

it.each(["figure first", "export first"])("keeps both progress notices and cancels only the Word export (%s)", async order => {
  const { collection, workspace } = await openWriter();
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  vi.spyOn(collection, "writeFile").mockImplementation(async path => { await gate; return ok(path); });
  const exportWord = vi.spyOn(workspace, "exportDocx").mockImplementation(signal =>
    new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true })));
  const startFigure = async () => {
    const input = document.querySelector<HTMLInputElement>('input[type=file][accept^="image/png"]')!;
    fireEvent.change(input, { target: { files: [new File(["image"], "reef.png", { type: "image/png" })] } });
    await screen.findByText("Storing reef.png…");
  };
  const startExport = async () => {
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    press(await screen.findByText("Export Word (DOCX)", { exact: true }));
    await waitFor(() => expect(exportWord).toHaveBeenCalledOnce());
  };
  if (order === "figure first") { await startFigure(); await startExport(); }
  else { await startExport(); await startFigure(); }
  expect(screen.getByText("Storing reef.png…")).toBeTruthy();
  press(screen.getByRole("button", { name: "Cancel export" }));
  expect(exportWord.mock.calls[0]![0]?.aborted).toBe(true);
  expect(screen.queryByRole("button", { name: "Cancel export" })).toBeNull();
  expect(screen.getByText("Storing reef.png…")).toBeTruthy();
  await act(async () => finish());
  expect(await screen.findByText("Stored chapters/figures/reef.png. Write the caption.")).toBeTruthy();
});

it.each(["stay", "switch"] as const)("keeps a delayed figure upload with its originating chapter (%s)", async navigation => {
  const { collection, workspace } = await openWriter();
  const sidebar = within(screen.getByRole("complementary", { name: "Manuscript sidebar" }));
  press(await sidebar.findByRole("button", { name: /Opening chapter/ }));
  const content = await screen.findByRole("textbox", { name: `Markdown for ${chapter}` });
  const view = EditorView.findFromDOM(content)!;
  act(() => view.dispatch({ selection: { anchor: originalChapter.indexOf("Original") } }));
  const before = workspace.getSnapshot().records.get(main)!.snapshot.body;
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const write = vi.spyOn(collection, "writeFile").mockImplementation(async path => {
    await gate;
    return ok(path);
  });
  const input = document.querySelector<HTMLInputElement>('input[type=file][accept^="image/png"]')!;
  const file = new File([new Uint8Array([1])], "sketch.png", { type: "image/png" });
  const files = navigation === "stay" ? [file] : [file, new File([file], "map.png", { type: file.type })];
  fireEvent.change(input, { target: { files } });
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  const storing = await screen.findByText("Storing sketch.png…");
  expect(within(storing.closest('[role="status"]') as HTMLElement).queryByRole("button", { name: "Cancel export" })).toBeNull();
  if (navigation === "stay") {
    act(() => view.dispatch({ changes: { from: 0, insert: "Preface\n\n" }, selection: { anchor: 0 } }));
  } else {
    press(sidebar.getByRole("button", { name: /^First manuscript/ }));
    await screen.findByRole("textbox", { name: `Markdown for ${main}` });
  }
  await act(async () => { finish(); });
  expect(workspace.getSnapshot().records.get(main)!.snapshot.body).toBe(before);
  const body = workspace.getSnapshot().records.get(chapter)!.snapshot.body;
  if (navigation === "switch") {
    expect(body).toBe(originalChapter);
    const notice = screen.getByRole("alert").textContent;
    expect(notice).toContain("figures/sketch.png");
    expect(notice).toContain("figures/map.png");
    expect(notice).toContain(chapter);
  } else {
    expect(body).toBe("Preface\n\n# Opening chapter\n\n![Caption](figures/sketch.png){#fig-sketch}\n\nOriginal text.\n");
  }
});

it("saves unchecked and cleared manuscript settings to the collection", async () => {
  const { collection, workspace } = await openWriter();
  await act(async () => {
    workspace.patchFrontmatter(main, { toc: true, subtitle: "Subtitle", abstract: "Abstract", date: "2026", lang: "fr", authors: ["Writer"], bibliography: "refs.bib" });
    expect((await workspace.retrySave(main)).ok).toBe(true);
  });
  press(screen.getByRole("button", { name: "Settings" }));
  const sheet = within(await screen.findByRole("dialog", { name: "Manuscript settings" }));
  const toc = sheet.getByRole("checkbox", { name: "Table of contents" }) as HTMLInputElement;
  expect(toc.checked).toBe(true);
  fireEvent.click(toc);
  for (const name of [/^Subtitle/, /^Abstract/, /^Date/, /^Language/, /^Bibliography files/]) {
    const input = sheet.getByLabelText(name, { selector: "input,textarea" });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
  }
  press(sheet.getByRole("button", { name: "Remove author 1" }));
  press(sheet.getByRole("button", { name: "Close settings" }));
  await act(async () => { expect((await workspace.retrySave(main)).ok).toBe(true); });
  const saved = await collection.fixture.client().get({ path: main });
  expect(saved.frontmatter).toEqual({ type: "writer-manuscript", title: "First manuscript", toc: false });
});

it("opens Manuscript settings from a field validation error and keeps the draft", async () => {
  const { collection, workspace } = await openWriter();
  press(within(screen.getByRole("complementary", { name: "Manuscript sidebar" })).getByRole("button", { name: /^First manuscript/ }));
  await screen.findByRole("textbox", { name: `Markdown for ${main}` });
  collection.replica.failNextWrite({
    code: "invalid_record", recovery: "fix_request", message: "record invalid",
    issues: [{ code: "schema_type", severity: "error", message: "expected boolean", details: { location: "/toc" } }],
  });
  act(() => workspace.setBody(main, "Draft with invalid frontmatter."));
  await act(async () => { expect((await workspace.retrySave(main)).ok).toBe(false); });
  expect(workspace.getSnapshot().records.get(main)?.snapshot).toMatchObject({ state: "error", problem: { code: "invalid_record", issues: [{ details: { location: "/toc" } }] } });
  const alert = screen.getByRole("button", { name: "Manuscript settings" }).closest('[role="alert"]') as HTMLElement;
  expect(alert.textContent).toContain("Check the value of “Table of contents”");
  expect(within(alert).queryByRole("button", { name: "Retry save" })).toBeNull();
  expect(within(alert).getByRole("button", { name: "Download local drafts" })).toBeTruthy();
  press(within(alert).getByRole("button", { name: "Manuscript settings" }));
  expect(await screen.findByRole("dialog", { name: "Manuscript settings" })).toBeTruthy();
  expect(workspace.getSnapshot().records.get(main)?.snapshot.body).toBe("Draft with invalid frontmatter.");
});

it.each(["present", "arrives during sync"])("opens the exact linked manuscript without a manual retry or exposing its path (%s)", async mode => {
  const contracts = manifest.requirements.contracts.map((contract, index) => ({id: contract.id, version: contract.version, contractDigest: contract.digest, type: ["essay", "source", "comment"][index] ?? "unknown", fields: {title: "title"}}));
  const h = await createTestApp({collections: [{name: "Writing", contracts,
    records: [{path: "writing/main.md", types: ["essay"], frontmatter: {title: "Linked manuscript"}, body: "Original text"}]}]});
  const record = await h.client().get({path: "writing/main.md"});
  const id = mode === "present" ? record.id : crypto.randomUUID();
  const lookup = vi.spyOn(h.client(), "find");
  history.replaceState(null, "", `/?collection=${h.client().collection}#record=${h.client().collection}/${id}`);
  try {
    render(<App sdk={h.mdbase} />);
    if (mode === "arrives during sync") {
      await waitFor(() => expect(lookup).toHaveBeenCalledWith(id, expect.anything()));
      expect(await lookup.mock.results[0]!.value).toBeNull();
      expect(screen.queryByRole("heading", {name: "Couldn’t open this manuscript"})).toBeNull();
      act(() => {
        h.replica().deleteElsewhere(record.path);
        h.replica().seed({id, path: record.path, types: ["essay"], frontmatter: {title: "New manuscript"}, body: "New body"});
      });
    }
    await screen.findByRole("heading", {name: mode === "present" ? "Linked manuscript" : "New manuscript"});
    await waitFor(() => {
      const workspace = (window as unknown as {writer?: {workspace?: ManuscriptWorkspace}}).writer?.workspace;
      expect(workspace?.getSnapshot().records.get(record.path)?.snapshot.record.id).toBe(id);
      expect(workspace?.getSnapshot().records.get(record.path)?.snapshot.body).toBe(mode === "present" ? "Original text" : "New body");
    }, {timeout: 5000});
    expect(location.search).toBe(`?collection=${h.client().collection}`);
    expect(h.controls.observedActions().some(call => call.action === "approve")).toBe(false);
  } finally { cleanup(); await h.close(); }
});

it("refuses a replacement manuscript at the resolved path before attaching the editor", async () => {
  const app = await createDemoApp({ name: "Writing", records: [
    demoRecord(main, { type: "writer-manuscript", title: "Replacement" }, "Wrong body"),
  ] });
  backend = new DemoWriterBackend(app, "workspace-transitions");
  render(<WriterShell><Manuscripts backend={backend} linked={{path: main, id: crypto.randomUUID()}} /></WriterShell>);
  await waitFor(() => {
    const snapshot = (window as unknown as {writer?: {workspace?: ManuscriptWorkspace}}).writer?.workspace?.getSnapshot();
    expect(snapshot?.phase).toBe("failed");
    expect(snapshot?.problem).toBe("Couldn’t open this manuscript");
    expect(snapshot?.records.has(main)).toBe(false);
  });
});
