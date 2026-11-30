// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ok, type LibraryEntry, type SourceAnnotation } from "../backend/types.js";
import { render } from "../test/render.js";
import { SourcesPanel } from "./SourcesPanel.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const source = (key: string, family: string, year: number, title: string, extra: Record<string, unknown> = {}): LibraryEntry => ({
  key, path: `sources/${key}.md`, title,
  item: { id: key, type: "book", title, author: [{ family, given: "A." }], issued: { "date-parts": [[year]] }, ...extra },
});
const worms = source("worms", "Darwin", 1881, "The formation of vegetable mould", { publisher: "John Murray", "publisher-place": "London" });
const reefs = source("reefs", "Darwin", 1842, "Coral reefs");
const earth = source("earth", "Stewart", 2004, "The earth moved");
const notes: Record<string, SourceAnnotation[]> = {
  [worms.path]: [
    { path: "annotations/1.md", source: worms.path, quote: "Worms have played a part in history.", note: "The closing claim.", locator: "p. 313" },
    { path: "annotations/2.md", source: worms.path, quote: "The plough is ancient.", note: "", locator: "p. 4" },
  ],
  [reefs.path]: [{ path: "annotations/3.md", source: reefs.path, quote: null, note: "Compare the worms of the mould.", locator: "chap. 5" }],
};
const loadAnnotations = async (path: string) => ok(notes[path] ?? []);
const loadAllAnnotations = async () => ok(new Map(Object.entries(notes)));
const loadCounts = async () => ok(new Map([[worms.path, 2], [reefs.path, 1]]));

function show(props: Partial<Parameters<typeof SourcesPanel>[0]> = {}) {
  const onInsert = vi.fn();
  render(<SourcesPanel library={[worms, reefs, earth]} cited={new Map([["reefs", 2]])} loadAnnotations={loadAnnotations} loadAllAnnotations={loadAllAnnotations} loadCounts={loadCounts} canInsert onInsert={onInsert} onStepCitation={vi.fn()} {...props} />);
  return onInsert;
}

it("leads each source with who wrote it and when, and says what it holds", async () => {
  show();
  const row = await screen.findByRole("button", { name: /^Darwin, 1881/ });
  expect(row.querySelector(".source-who")?.textContent).toBe("Darwin, 1881");
  expect(row.querySelector(".source-title")?.textContent).toBe("Darwin, 1881 The formation of vegetable mould");
  expect((await within(row).findByText("2 highlights")).className).toBe("source-fact");
  expect(row.querySelector(".source-imprint")?.textContent).toBe("John Murray, London");
  const cited = screen.getByRole("button", { name: /^Darwin, 1842/ });
  expect(within(cited).getByText("1 highlight")).toBeTruthy();
  expect(within(cited).getByText("cited 2×")).toBeTruthy();
  // A source with nothing else to say shows its key.
  expect(screen.getByRole("button", { name: /^Stewart, 2004/ }).querySelector(".source-imprint")?.textContent).toBe("@earth");
});

it("narrows the library to the sources with highlights", async () => {
  show();
  const library = () => within(screen.getByRole("list", { name: /Library/ })).getAllByRole("button", { expanded: false }).map((row) => row.dataset["key"]);
  fireEvent.click(await screen.findByRole("button", { name: "With highlights", pressed: false }));
  expect(library()).toEqual(["worms"]);
  fireEvent.click(screen.getByRole("button", { name: "All", pressed: false }));
  expect(library().sort()).toEqual(["earth", "worms"]);
});

it("offers no filter until some uncited source has highlights, and none when counts fail", async () => {
  show({ loadCounts: async () => ({ ok: false, message: "offline" }) });
  await screen.findByRole("button", { name: /^Darwin, 1881/ });
  expect(screen.queryByRole("button", { name: "With highlights" })).toBeNull();
  expect(screen.queryByText(/highlight/)).toBeNull();
});

it("inserts a highlight's quotation or its note, links it to Reader, and says where it is already quoted", async () => {
  const onJump = vi.fn();
  const onInsert = show({
    onJump,
    quotedAt: (annotation) => (annotation.path === "annotations/2.md" ? { record: "chapters/one.md", offset: 40, name: "The plough" } : null),
    annotationHref: (entry, annotation) => `https://reader.example/?source=${entry.path}&annotation=${annotation.path}`,
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Darwin, 1881/ }));
  const list = await screen.findByRole("list", { name: "Highlights from Reader" });
  const [first, second] = within(list).getAllByRole("listitem");
  expect(screen.getByText("A. Darwin · John Murray, London")).toBeTruthy();
  fireEvent.click(within(first!).getByRole("button", { name: "Insert quotation" }));
  expect(onInsert).toHaveBeenLastCalledWith("“Worms have played a part in history.” [@worms, p. 313]");
  fireEvent.click(within(first!).getByRole("button", { name: "Insert note" }));
  expect(onInsert).toHaveBeenLastCalledWith("The closing claim.");
  expect(within(first!).getByRole("link", { name: /p\. 313/ }).getAttribute("href")).toBe("https://reader.example/?source=sources/worms.md&annotation=annotations/1.md");
  expect(within(first!).queryByText(/Quoted in/)).toBeNull();
  expect(within(second!).queryByRole("button", { name: "Insert note" })).toBeNull();
  fireEvent.click(within(second!).getByRole("button", { name: "The plough" }));
  expect(onJump).toHaveBeenCalledWith("chapters/one.md", 40);
});

it("finds every matching highlight, inserts one from the results, and opens its source at it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const onInsert = show();
  fireEvent.change(screen.getByRole("searchbox", { name: "Find a source" }), { target: { value: "worms" } });
  await vi.advanceTimersByTimeAsync(800);
  const hits = await within(await screen.findByRole("list", { name: /In highlights/ })).findAllByRole("listitem");
  // The cited source's note first, then the other source's highlight; only the query's words are marked.
  expect(hits.map((hit) => hit.querySelector("mark")?.textContent)).toEqual(["worms", "Worms"]);
  expect(hits[0]!.textContent).toContain("Darwin, 1842 · chap. 5");
  fireEvent.click(within(hits[1]!).getByRole("button", { name: "Quote" }));
  expect(onInsert).toHaveBeenLastCalledWith("“Worms have played a part in history.” [@worms, p. 313]");
  fireEvent.click(within(hits[0]!).getByRole("button", { name: "Cite" }));
  expect(onInsert).toHaveBeenLastCalledWith("[@reefs, chap. 5]");
  fireEvent.click(hits[1]!.querySelector(".hit-row")!);
  const opened = await screen.findByRole("list", { name: "Highlights from Reader" });
  expect((screen.getByRole("searchbox", { name: "Find a source" }) as HTMLInputElement).value).toBe("");
  expect(within(opened).getAllByRole("listitem").map((item) => item.className)).toEqual(["is-found", ""]);
});

it("says when the highlights are in a newer format than it reads, and points to Reader when nothing matches", async () => {
  show({ annotationsUnread: true, annotationsNotSetUp: true, loadAnnotations: async () => ok([]) });
  fireEvent.click(await screen.findByRole("button", { name: /^Darwin, 1881/ }));
  expect(await screen.findByText(/saved by a newer mdbase Reader/)).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Find a source" }), { target: { value: "nothing like this" } });
  expect(screen.getByText(/Nothing matches “nothing like this”/)).toBeTruthy();
});

it("reads a library's highlights once the panel shows, and opens its sources from them", async () => {
  const one = vi.fn(loadAnnotations), all = vi.fn(loadAllAnnotations);
  show({ loadAnnotations: one, loadAllAnnotations: all });
  await vi.waitFor(() => expect(all).toHaveBeenCalledTimes(1));
  fireEvent.click(await screen.findByRole("button", { name: /^Darwin, 1881/ }));
  expect(within(await screen.findByRole("list", { name: "Highlights from Reader" })).getAllByRole("listitem")).toHaveLength(2);
  // A source with no highlights says so without a read of its own.
  fireEvent.click(screen.getByRole("button", { name: /^Stewart, 2004/ }));
  expect(await screen.findByText("No annotations on this source.")).toBeTruthy();
  expect(one).not.toHaveBeenCalled();
  expect(all).toHaveBeenCalledTimes(1);
});

it("reads a source's own highlights when the library's cannot be read together", async () => {
  const one = vi.fn(loadAnnotations);
  show({ loadAnnotations: one, loadAllAnnotations: async () => ({ ok: false, message: "offline" }) });
  fireEvent.click(await screen.findByRole("button", { name: /^Darwin, 1881/ }));
  expect(within(await screen.findByRole("list", { name: "Highlights from Reader" })).getAllByRole("listitem")).toHaveLength(2);
  expect(one).toHaveBeenCalledWith(worms.path);
});

it("reads ahead only the manuscript's sources in a very large library, and the rest for a search", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const one = vi.fn(loadAnnotations), all = vi.fn(loadAllAnnotations);
  show({ loadAnnotations: one, loadAllAnnotations: all, loadCounts: async () => ok(new Map([[worms.path, 6_000], [reefs.path, 1]])) });
  await vi.waitFor(() => expect(one).toHaveBeenCalledWith(reefs.path));
  expect(one).toHaveBeenCalledTimes(1);
  expect(all).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("searchbox", { name: "Find a source" }), { target: { value: "plough" } });
  await vi.advanceTimersByTimeAsync(800);
  expect(await within(await screen.findByRole("list", { name: /In highlights/ })).findAllByRole("listitem")).toHaveLength(1);
  expect(all).toHaveBeenCalledTimes(1);
  expect(one).toHaveBeenCalledTimes(1);
});

it("keeps an open source's list as it is when the library's highlights arrive after its own", async () => {
  const many = Array.from({ length: 60 }, (_, i): SourceAnnotation => ({ path: `annotations/m${i}.md`, source: worms.path, quote: `Passage ${i}`, note: "" }));
  let arrive!: () => void;
  const all = new Promise<void>((resolve) => { arrive = resolve; });
  show({
    loadCounts: async () => ok(new Map([[worms.path, 60]])),
    loadAnnotations: async () => ok(many),
    loadAllAnnotations: async () => { await all; return ok(new Map([[worms.path, [...many]]])); },
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Darwin, 1881/ }));
  const list = await screen.findByRole("list", { name: "Highlights from Reader" });
  fireEvent.click(screen.getByRole("button", { name: /more highlights/ }));
  expect(within(list).getAllByRole("listitem")).toHaveLength(60);
  arrive();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(within(screen.getByRole("list", { name: "Highlights from Reader" })).getAllByRole("listitem")).toHaveLength(60);
});
