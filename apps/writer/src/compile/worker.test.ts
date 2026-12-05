import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import type { ToWorker } from "./protocol.js";

const mock = vi.hoisted(() => ({
  init: vi.fn(async () => {}), addSource: vi.fn(), mapShadow: vi.fn(),
  runWithWorld: vi.fn(async (_options, run) => run({
    compile: async () => ({ hasError: false }),
    vector: async () => ({}),
    query: async () => [],
  })),
}));
vi.mock("@myriaddreamin/typst.ts/compiler", () => ({ createTypstCompiler: () => mock }));
vi.mock("@myriaddreamin/typst.ts/options.init", () => ({ disableDefaultFontAssets: () => {}, loadFonts: () => {}, withAccessModel: () => {}, withPackageRegistry: () => {} }));
vi.mock("../async.js", () => ({ fetchPreviewAsset: vi.fn(async () => new Response(new Uint8Array([1]))) }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.resetModules(); });
it("prepares once without compiling or announcing readiness before the input snapshot", async () => {
  const worker = { onmessage: undefined as ((event: { data: unknown }) => void) | undefined, postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  await import("./worker.js");
  worker.onmessage!({ data: { type: "prepare", baseUrl: "/" } });
  worker.onmessage!({ data: { type: "prepare", baseUrl: "/" } });
  await vi.waitFor(() => expect(mock.addSource).toHaveBeenCalled());
  expect(mock.init).toHaveBeenCalledTimes(1);
  expect(worker.postMessage).not.toHaveBeenCalled();
  worker.onmessage!({ data: { type: "init", baseUrl: "/", library: [] } });
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "ready" }), []));
  expect(mock.init).toHaveBeenCalledTimes(1);
});
it("reports preparation failures rather than leaving readiness pending", async () => {
  const worker = { onmessage: undefined as ((event: { data: unknown }) => void) | undefined, postMessage: vi.fn() };
  mock.init.mockRejectedValueOnce(new Error("compiler unavailable"));
  vi.stubGlobal("self", worker);
  await import("./worker.js");
  worker.onmessage!({ data: { type: "prepare", baseUrl: "/" } });
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ type: "failure", message: "compiler unavailable" }, []));
});

it("typesets the latest record after a burst of edits", async () => {
  const worker = { onmessage: undefined as ((event: { data: ToWorker }) => void) | undefined, postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  const style = readFileSync(new URL("../../../../packages/core/assets/csl/apa.csl", import.meta.url), "utf8");
  const locale = readFileSync(new URL("../../../../packages/core/assets/csl/locales-en-US.xml", import.meta.url), "utf8");
  vi.doMock("./styles.js", () => ({
    loadStyles: async () => ({
      styles: new Map([["apa", style]]), locales: new Map([["en-US", locale]]),
    }),
  }));
  try {
    await import("./worker.js");
    const send = (data: ToWorker) => worker.onmessage!({ data });
    const path = "manuscript.md";
    const edit = (body: string) => send({ type: "records", upsert: [{ path, body, frontmatter: { csl: "apa" } }] });
    send({ type: "init", baseUrl: "/", library: [] });
    send({ type: "main", path });
    edit("Initial text");
    await vi.waitFor(() => expect(mock.runWithWorld).toHaveBeenCalledTimes(1));
    mock.addSource.mockClear();

    edit("Intermediate text");
    edit("Latest text");
    expect(mock.runWithWorld).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(mock.runWithWorld).toHaveBeenCalledTimes(2));
    expect(mock.addSource).toHaveBeenCalledWith("/manuscript.typ", expect.stringContaining("Latest text"));
    expect(mock.addSource).not.toHaveBeenCalledWith("/manuscript.typ", expect.stringContaining("Intermediate text"));
  } finally {
    vi.doUnmock("./styles.js");
  }
});

it("typesets a bibliography file's entries once the file is loaded", async () => {
  // Production test of PR 323: a chapter-folder manuscript naming ../quarto-test.bib. The
  // workspace read the file, but the worker kept only .csl and .typ files as text.
  const worker = { onmessage: undefined as ((event: { data: ToWorker }) => void) | undefined, postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  const style = readFileSync(new URL("../../../../packages/core/assets/csl/apa.csl", import.meta.url), "utf8");
  const locale = readFileSync(new URL("../../../../packages/core/assets/csl/locales-en-US.xml", import.meta.url), "utf8");
  vi.doMock("./styles.js", () => ({ loadStyles: async () => ({ styles: new Map([["apa", style]]), locales: new Map([["en-US", locale]]) }) }));
  try {
    await import("./worker.js");
    const send = (data: ToWorker) => worker.onmessage!({ data });
    const results = () => worker.postMessage.mock.calls.map(([message]) => message as { type: string; neededAssets?: string[]; references?: { key: string }[] }).filter(message => message.type === "result");
    send({ type: "init", baseUrl: "/", library: [] });
    send({ type: "collection", recordPaths: ["chapters/manuscript.md"], filePaths: ["quarto-test.bib"] });
    send({ type: "main", path: "chapters/manuscript.md" });
    send({ type: "records", upsert: [{ path: "chapters/manuscript.md", body: "As shown [@quartoexternal].\n", frontmatter: { csl: "apa", bibliography: "../quarto-test.bib", nocite: "@quartonocite" } }] });
    await vi.waitFor(() => expect(results().at(-1)?.neededAssets).toContain("quarto-test.bib"));
    const bib = "@book{quartoexternal, title={External}, author={Doe, Jane}, year={2020}}\n@book{quartonocite, title={Uncited}, author={Roe, Rick}, year={2021}}\n";
    send({ type: "assets", files: [["quarto-test.bib", new TextEncoder().encode(bib)]] });
    await vi.waitFor(() => expect(results().at(-1)?.references?.map(reference => reference.key).sort()).toEqual(["quartoexternal", "quartonocite"]));
  } finally {
    vi.doUnmock("./styles.js");
  }
});
