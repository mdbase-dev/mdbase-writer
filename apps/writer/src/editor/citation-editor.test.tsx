// @vitest-environment jsdom
import { act, fireEvent } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LibraryEntry } from "../backend/types.js";
import { citationDetail, citationEditor, citationItems, citationNear, editCitationAtCursor, editingCitation } from "./citation-editor.js";
import { writerLanguage } from "./language.js";

const entry = (key: string, family: string, year: number, title: string): LibraryEntry =>
  ({ key, path: `sources/${key}.md`, title, item: { id: key, type: "book", title, author: [{ family }], issued: { "date-parts": [[year]] } } }) as LibraryEntry;
const library = [entry("darwin42", "Darwin", 1842, "The structure and distribution of coral reefs"), entry("lyell30", "Lyell", 1830, "Principles of geology"), entry("white89", "White", 1789, "The natural history of Selborne")];
const sources = { library, entries: new Map(library.map((e) => [e.key, e])), cited: new Set(["darwin42"]) };

let view: EditorView;
const show = vi.fn();
function open(doc: string, cursor = doc.indexOf("@") + 1, readOnly = false): void {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, selection: { anchor: cursor }, extensions: [writerLanguage(), citationEditor(() => sources, show), EditorState.readOnly.of(readOnly)] }),
  });
}
const form = () => document.querySelector<HTMLElement>(".cite-form");
const pages = () => [...document.querySelectorAll<HTMLInputElement>(".cite-form-page")];
const type = (input: HTMLInputElement, value: string) => act(async () => { fireEvent.change(input, { target: { value } }); });
async function edit(): Promise<void> {
  await act(async () => { expect(editCitationAtCursor(view)).toBe(true); });
}

afterEach(() => { view.destroy(); document.body.replaceChildren(); vi.clearAllMocks(); });

describe("finding a citation", () => {
  it("finds the bracketed citation the position is in or against, and nothing else", () => {
    const doc = "Reefs grow [see @darwin42, p. 12; @lyell30]. So @white89 says, as in [a link](x).";
    open(doc);
    const from = doc.indexOf("["), to = doc.indexOf("]") + 1;
    for (const pos of [from, from + 6, to]) expect(citationNear(view.state, pos)).toEqual({ from, to });
    expect(citationNear(view.state, 3)).toBeNull();
    expect(citationNear(view.state, doc.indexOf("@white89") + 2)).toBeNull();
    expect(citationNear(view.state, doc.indexOf("a link") + 2)).toBeNull();
    expect(citationItems(view.state, { from, to })?.map((item) => item.key)).toEqual(["darwin42", "lyell30"]);
    expect(citationItems(view.state, { from: 0, to: 5 })).toBeNull();
  });
  it("keeps what is typed after a key from ending the item or the citation", () => {
    expect(citationDetail("12; @b]\n[")).toBe("12 @b");
  });
});

describe("a citation's form", () => {
  it("does not open off a citation, or where the text cannot be changed", () => {
    open("No citation here.", 3);
    expect(editCitationAtCursor(view)).toBe(false);
    view.destroy();
    open("Reefs [@darwin42].", 9, true);
    expect(editCitationAtCursor(view)).toBe(false);
    expect(editingCitation(view.state)).toBe(false);
  });

  it("writes a page for each source straight into the text", async () => {
    open("Reefs grow [see @darwin42; -@lyell30, emphasis added] slowly.");
    await edit();
    expect(pages().map((input) => input.value)).toEqual(["", "emphasis added"]);
    expect(pages()[0]!.getAttribute("aria-label")).toBe("Page or locator for Darwin, 1842");
    await type(pages()[0]!, "12-14");
    expect(view.state.doc.toString()).toBe("Reefs grow [see @darwin42, p. 12-14; -@lyell30, emphasis added] slowly.");
    expect(pages()[0]!.value).toBe("12-14");
    await type(pages()[1]!, "ch. 3; ");
    expect(view.state.doc.toString()).toBe("Reefs grow [see @darwin42, p. 12-14; -@lyell30, ch. 3] slowly.");
    await type(pages()[0]!, "");
    expect(view.state.doc.toString()).toBe("Reefs grow [see @darwin42; -@lyell30, ch. 3] slowly.");
    expect(form()).not.toBeNull();
  });

  it("shows what the text says after it changes some other way", async () => {
    open("Reefs [@darwin42, p. 3].");
    await edit();
    expect(pages()[0]!.value).toBe("3");
    await act(async () => { view.dispatch({ changes: { from: 21, to: 22, insert: "9" } }); });
    expect(view.state.doc.toString()).toBe("Reefs [@darwin42, p. 9].");
    expect(pages()[0]!.value).toBe("9");
    await act(async () => { view.dispatch({ changes: { from: 6, to: 7, insert: "(" } }); });
    expect(form()).toBeNull();
  });

  it("takes one source out, and the citation with its last", async () => {
    open("Reefs grow [@darwin42, p. 12; @lyell30]. Then more.");
    await edit();
    const remove = () => [...document.querySelectorAll<HTMLButtonElement>(".cite-form-remove")];
    expect(remove().map((b) => b.getAttribute("aria-label"))).toEqual(["Take Darwin, 1842 out of this citation", "Take Lyell, 1830 out of this citation"]);
    await act(async () => { remove()[0]!.click(); });
    expect(view.state.doc.toString()).toBe("Reefs grow [@lyell30]. Then more.");
    expect(remove().map((b) => b.getAttribute("aria-label"))).toEqual(["Remove this citation"]);
    await act(async () => { remove()[0]!.click(); });
    expect(view.state.doc.toString()).toBe("Reefs grow. Then more.");
    expect(form()).toBeNull();
    expect(view.state.selection.main.head).toBe("Reefs grow".length);
  });

  it("offers the manuscript's sources to add, finds others, and moves to the new source's page", async () => {
    open("Reefs grow [@lyell30].");
    await edit();
    const add = document.querySelector<HTMLInputElement>(".cite-form-add input")!;
    await act(async () => { add.focus(); });
    const options = () => [...document.querySelectorAll("[role=option]")].map((o) => o.textContent);
    // Already cited in the manuscript first; never the source the citation already has.
    expect(options()).toEqual(["Darwin, 1842The structure and distribution of coral…", "White, 1789The natural history of Selborne"]);
    await type(add, "selborne");
    expect(options()).toEqual(["White, 1789The natural history of Selborne"]);
    await act(async () => { fireEvent.keyDown(add, { key: "Enter" }); });
    expect(view.state.doc.toString()).toBe("Reefs grow [@lyell30; @white89].");
    expect(document.activeElement).toBe(pages()[1]);
    await type(pages()[1]!, "40");
    expect(view.state.doc.toString()).toBe("Reefs grow [@lyell30; @white89, p. 40].");
  });

  it("closes on Enter or Escape in a page, when the writer moves on, and to show a source", async () => {
    open("Reefs grow [@darwin42]. More.");
    await edit();
    await act(async () => { fireEvent.keyDown(pages()[0]!, { key: "Enter" }); });
    expect(form()).toBeNull();
    await edit();
    await act(async () => { fireEvent.keyDown(pages()[0]!, { key: "Escape" }); });
    expect(form()).toBeNull();
    await edit();
    await act(async () => { view.dispatch({ selection: { anchor: 2 } }); });
    expect(form()).toBeNull();
    await act(async () => { view.dispatch({ selection: { anchor: 14 } }); });
    await edit();
    await act(async () => { document.querySelector<HTMLButtonElement>("button.cite-form-source")!.click(); });
    expect(show).toHaveBeenCalledExactlyOnceWith("darwin42");
    expect(form()).toBeNull();
  });

  it("names a key that is not among the sources", async () => {
    open("Reefs grow [@nobody99, p. 2].");
    await edit();
    expect(form()!.textContent).toContain("@nobody99");
    expect(form()!.textContent).toContain("Not in your sources");
    expect(pages()[0]!.value).toBe("2");
  });
});
