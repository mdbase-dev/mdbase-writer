/// <reference lib="webworker" />
// Runs Pandoc (the official WebAssembly build) for the Word export. It lives
// in its own worker, started on the first export, so its 58 MB module never
// touches the editing path. Deployed builds fetch the module from
// functions/wasm (R2), like the Typst compiler; development serves it from
// node_modules.
import { createPandocInstance, type PandocInstance } from "pandoc-wasm/core";

import type { FromPandoc, ToPandoc } from "./pandoc-protocol.js";
import { fetchChecked } from "../async.js";

declare const self: DedicatedWorkerGlobalScope;
declare const __PANDOC_WASM_VERSION__: string;

async function wasmUrl(baseUrl: string): Promise<string> {
  if (import.meta.env.DEV) return (await import("pandoc-wasm/pandoc.wasm?url")).default;
  return `${baseUrl}wasm/pandoc-${__PANDOC_WASM_VERSION__}.wasm`;
}

let pandoc: Promise<PandocInstance> | undefined;
function instance(baseUrl: string): Promise<PandocInstance> {
  if (pandoc) return pandoc;
  const pending = (async () => {
    const response = await fetchChecked(await wasmUrl(baseUrl));
    return createPandocInstance(response);
  })();
  pandoc = pending;
  void pending.catch(() => { if (pandoc === pending) pandoc = undefined; });
  return pending;
}

self.onmessage = async (event: MessageEvent<ToPandoc>) => {
  if ("prepare" in event.data) {
    void instance(event.data.baseUrl).catch(() => {}); // The conversion reports a failure.
    return;
  }
  const { id, baseUrl, markdown, files } = event.data;
  const post = (m: FromPandoc, transfer: Transferable[] = []) => self.postMessage(m, transfer);
  try {
    const p = await instance(baseUrl);
    const inputs: Record<string, string | Blob> = {};
    for (const [name, data] of files) inputs[name] = typeof data === "string" ? data : new Blob([data as BlobPart]);
    const result = await p.convert(
      {
        from: "markdown",
        to: "docx",
        "output-file": "manuscript.docx",
        standalone: true,
        citeproc: true,
        "reference-doc": "reference.docx",
        "resource-path": ["."],
      },
      markdown,
      inputs,
    );
    const docx = result.files["manuscript.docx"];
    if (!docx) {
      post({ id, error: result.stderr.trim() || "Pandoc produced no document.", ...(result.stderr.trim() ? {} : { reason: "no-document" as const }) });
      return;
    }
    const bytes = new Uint8Array(await docx.arrayBuffer());
    // The main thread formats UI warnings with its active locale. No translator
    // or interface locale is loaded into a manuscript-processing worker.
    post({ id, bytes, warnings: result.warnings }, [bytes.buffer]);
  } catch (e) {
    post({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
