// Failure-path regression tests against the isolated in-memory demo, not a user's collection.
// Run with the development server: node scripts/browser-reliability-test.mjs [base URL]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";

const base = process.argv[2] ?? process.env.BASE ?? "http://127.0.0.1:5320/";
const browser = await chromium.launch({ executablePath: process.env.CHROME });
mkdirSync("out", { recursive: true });
let failures = 0;
const main = "manuscripts/patient-observation.md";
async function scenario(name, run) {
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  const page = await context.newPage();
  if (process.env.COLD_CACHE) {
    await context.route("**/*", (route) => route.continue());
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.setBypassServiceWorker", { bypass: true });
  }
  try { await run(page); console.log(`ok    ${name}`); }
  catch (error) {
    failures++;
    console.error(`FAIL  ${name}: ${error.message}`);
    await page.screenshot({ path: `out/reliability-${name.replace(/\W+/g, "-")}.png` });
  } finally { await context.close(); }
}
const open = async (page) => {
  await page.goto(`${base}?demo&manuscript=${encodeURIComponent(main)}`);
  await page.waitForFunction(() => window.writer?.workspace?.getSnapshot().phase === "ready");
  await page.locator(".outline-manuscript").click();
  await page.getByRole("textbox", { name: `Markdown for ${main}`, exact: true }).waitFor();
};
const painted = (page) => page.waitForFunction(() => {
  const snap = window.writer?.workspace?.getSnapshot();
  return snap?.artifact && !snap.compiling && Number(document.querySelector(".preview-pages")?.dataset.renderedRevision) === snap.artifactRevision;
});
const body = (page, path) => page.evaluate((path) => window.writer.workspace.getSnapshot().records.get(path).snapshot.body, path);
const format = async (page, name) => {
  await page.getByRole("button", { name: "Export formats" }).click();
  await page.getByRole("menuitem").filter({ has: page.getByText(name, { exact: true }) }).click();
};
try {
  await scenario("large lists page and keyboard navigation reveals logical rows; Sources survives tab switches", async (page) => {
    await page.goto(`${base}?demo=large`);
    await page.locator(".home [data-path]").first().waitFor();
    assert.equal(await page.locator(".home [data-path]").count(), 50);
    await page.getByRole("button", { name: /^Show 50 more manuscripts/ }).click();
    assert.equal(await page.locator(".home [data-path]").count(), 100);
    await page.locator('.home [data-path][data-path="manuscripts/main.md"]').click();
    await painted(page);
    await page.getByRole("tab", { name: /Sources/ }).click();
    const cited = page.getByRole("list", { name: "In this manuscript" });
    assert.equal(await cited.locator(".source-row").count(), 50);
    await cited.locator(".source-row").last().focus(); await page.keyboard.press("ArrowDown");
    await page.waitForFunction(() => document.activeElement?.getAttribute("data-key") === "source00050");
    assert.equal(await cited.locator(".source-row").count(), 50);
    await page.locator(".sources input[type=search]").fill("source00000");
    await page.locator('.source-row[data-key="source00000"]').click();
    await page.locator(".annotations > li").first().waitFor();
    assert.equal(await page.locator(".annotations > li").count(), 50);
    await page.getByRole("button", { name: /^Show 50 more highlights/ }).click();
    assert.equal(await page.locator(".annotations > li").count(), 100);
    await page.locator(".sidebar-panel").evaluate((el) => { el.scrollTop = 200; });
    const scroll = await page.locator(".sidebar-panel").evaluate((el) => el.scrollTop);
    await page.getByRole("tab", { name: /Comments/ }).click();
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().commentsLoad.phase === "ready");
    assert.equal(await page.locator(".mdbase-threads > .mdbase-thread").count(), 50);
    assert.equal(await page.locator(".mdbase-comment.is-reply").count(), 50);
    await page.getByRole("button", { name: /^Show 50 more replies/ }).click();
    assert.equal(await page.locator(".mdbase-comment.is-reply").count(), 100);
    await page.locator(".mdbase-threads > .mdbase-thread").first().getByRole("button", { name: "Reply", exact: true }).click();
    await page.getByRole("textbox", { name: "Reply", exact: true }).fill("A draft to keep while paging");
    const nextThread = await page.evaluate(async () => {
      const { placeThreads } = await import("/src/ui/comments.ts");
      const w = window.writer.workspace, snap = w.getSnapshot();
      return placeThreads(snap.comments, w.readingOrder(), (p) => snap.records.get(p)?.snapshot.body, { answers: snap.links, record: (from, occurrence) => w.linkedRecord(from, occurrence) }).filter((p) => p.thread.root.status === "open")[50].thread.root.path;
    });
    await page.locator(".mdbase-threads > .mdbase-thread .mdbase-thread-anchor").last().focus(); await page.keyboard.press("j");
    await page.waitForFunction((path) => document.activeElement?.closest("[data-thread]")?.getAttribute("data-thread") === path, nextThread);
    await page.getByRole("tab", { name: /Sources/ }).click();
    assert.equal(await page.locator(".sources input[type=search]").inputValue(), "source00000");
    assert.equal(await page.locator('.source-row[data-key="source00000"]').getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator(".annotations > li").count(), 100);
    assert.ok(Math.abs(await page.locator(".sidebar-panel").evaluate((el) => el.scrollTop) - scroll) < 3);
    await page.getByRole("tab", { name: /Comments/ }).click();
    assert.equal(await page.getByRole("textbox", { name: "Reply", exact: true }).inputValue(), "A draft to keep while paging");
    await page.getByRole("tab", { name: "Outline", exact: true }).click();
    await page.locator(".heading-row").first().waitFor();
    assert.equal(await page.locator(".heading-row").count(), 50);
    await page.locator(".heading-row").last().focus(); await page.keyboard.press("ArrowDown");
    await page.waitForFunction(() => document.activeElement?.textContent.includes("Section 49"));
  });

  await scenario("editing opens before slow collection enumeration and export waits", async (page) => {
    await page.goto(`${base}?demo`);
    await page.locator(".home [data-path]").first().waitFor();
    await page.evaluate(async () => {
      const backend = window.writer.backend;
      const [index, library] = await Promise.all([backend.index(), backend.library()]);
      backend.index = () => new Promise((resolve) => { window.finishIndex = () => resolve(index); });
      backend.library = () => new Promise((resolve) => { window.finishLibrary = () => resolve(library); });
    });
    await page.locator(".manuscripts > li", { hasText: "Patient Observation" }).locator("[data-path]").click();
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().phase === "ready");
    await page.locator(".cm-content").waitFor();
    assert.equal(await page.getByText("Dependencies not checked").count(), 0);
    assert.equal(await page.locator(".metadata-notice").count(), 0);
    const loading = await page.evaluate(() => {
      const w = window.writer.workspace, snap = w.getSnapshot();
      w.setBody(w.main, snap.records.get(w.main).snapshot.body + "\n\nWriting while discovery waits.");
      window.exportSettled = false;
      window.exportJob = w.exportBundle().then(() => { window.exportSettled = true; });
      return [snap.indexLoad.phase, snap.libraryLoad.phase, w.dependencyDiagnostics()];
    });
    assert.deepEqual(loading, ["loading", "loading", []]);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.exportSettled), false);
    assert.match(await body(page, main), /Writing while discovery waits/);
    await page.evaluate(() => { window.finishIndex(); window.finishLibrary(); });
    await page.evaluate(() => window.exportJob);
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().records.has("chapters/worms.md"));
  });

  await scenario("self-contained preview does not wait for the collection index; exports do", async (page) => {
    await page.goto(`${base}?demo`);
    await page.locator(".home [data-path]").first().waitFor();
    await page.evaluate(async (path) => {
      const backend = window.writer.backend;
      const index = await backend.index();
      backend.replica.editElsewhere(path, { body: "# Self-contained\n\nA plain paragraph.\n" });
      backend.index = () => new Promise((resolve) => { window.finishIndex = () => resolve(index); });
    }, main);
    await page.locator(".manuscripts > li", { hasText: "Patient Observation" }).locator("[data-path]").click();
    await painted(page);
    assert.equal(await page.evaluate(() => window.writer.workspace.getSnapshot().indexLoad.phase), "loading");
    assert.equal(await page.getByText("Dependencies not checked").count(), 0);
    assert.equal(await page.locator(".metadata-notice").count(), 0);
    await page.evaluate(() => {
      window.exportFinished = false;
      window.pendingBundle = window.writer.workspace.exportBundle().then(() => { window.exportFinished = true; });
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.exportFinished), false);
    await page.evaluate(async () => { window.finishIndex(); await window.pendingBundle; });
    assert.equal(await page.evaluate(() => window.writer.workspace.getSnapshot().indexLoad.phase), "ready");
  });

  await scenario("preview starts while annotation discovery is held", async (page) => {
    await page.goto(`${base}?demo`);
    await page.locator(".home [data-path]").first().waitFor();
    await page.evaluate(() => {
      const backend = window.writer.backend, original = backend.annotationPaths.bind(backend);
      backend.annotationPaths = () => new Promise((resolve) => { window.finishAnnotations = () => original().then(resolve); });
    });
    await page.locator(".manuscripts > li", { hasText: "Patient Observation" }).locator("[data-path]").click();
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().phase === "ready");
    await painted(page);
    assert.equal(await page.evaluate(() => window.writer.workspace.getSnapshot().annotationsLoad.phase), "loading");
    await page.evaluate(() => window.finishAnnotations());
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().annotationsLoad.phase === "ready");
  });

  await scenario("annotation discovery failures leave preview and warned exports available", async (page) => {
    await page.goto(`${base}?demo`);
    await page.locator(".home [data-path]").first().waitFor();
    await page.evaluate(() => {
      const backend = window.writer.backend, original = backend.annotationPaths.bind(backend);
      let attempts = 0;
      backend.annotationPaths = () => attempts++ === 0 ? Promise.reject(new Error("Temporary annotation discovery failure")) : original();
    });
    await page.locator(".manuscripts > li", { hasText: "Patient Observation" }).locator("[data-path]").click();
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().phase === "ready");
    await painted(page);
    assert.equal(await page.evaluate(() => window.writer.workspace.getSnapshot().annotationsLoad.phase), "failed");
    const banner = page.getByRole("alert").filter({ hasText: "Some collection data could not be loaded. Writer could not load the library. Try again." });
    await banner.waitFor();
    const problems = await page.evaluate(async () => (await window.writer.workspace.exportBundle()).problems);
    assert.ok(problems.includes("Annotation discovery unavailable: Writer could not load the library. Try again. Quotation metadata may be incomplete."));
    assert.ok(problems.every(problem => !problem.includes("Temporary annotation discovery failure")));
    await banner.getByRole("button", { name: "Retry loading" }).click();
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().annotationsLoad.phase === "ready");
  });

  await scenario("one workspace notice handles a shared failure across all three indexes", async (page) => {
    await open(page); await painted(page);
    await page.evaluate(async () => {
      const { backend, workspace } = window.writer;
      const domains = ["index", "library", "annotationPaths"];
      const original = domains.map(key => backend[key]);
      for (const key of domains) backend[key] = async () => ({
        ok: false,
        message: "The library changed while loading. Try again.",
        details: "invalid_request: cursor_stale",
      });
      try { await workspace.retryMetadata(); }
      catch (error) {
        if (error.message !== "The library changed while loading. Try again.") throw error;
      } finally { domains.forEach((key, index) => { backend[key] = original[index]; }); }
      const { indexLoad, libraryLoad, annotationsLoad } = workspace.getSnapshot();
      if (![indexLoad, libraryLoad, annotationsLoad].every(state => state.phase === "failed")) throw new Error("Expected all three reads to fail");
    });
    const notice = page.getByRole("alert").filter({ hasText: "Some collection data could not be loaded." });
    await notice.waitFor();
    assert.equal(await notice.count(), 1);
    assert.equal(await page.getByRole("button", { name: "Retry loading", exact: true }).count(), 1);
    assert.equal(await notice.getByText("The library changed while loading. Try again.", { exact: true }).count(), 1);
    assert.equal(await notice.locator("code").isVisible(), false);
    await notice.getByText("Technical details").click();
    assert.equal(await notice.locator("code").innerText(), "invalid_request: cursor_stale");
    await notice.getByRole("button", { name: "Retry loading" }).click();
    await notice.waitFor({ state: "detached" });
    await page.waitForFunction(() => {
      const { indexLoad, libraryLoad, annotationsLoad } = window.writer.workspace.getSnapshot();
      return [indexLoad, libraryLoad, annotationsLoad].every(state => state.phase === "ready");
    });
  });

  await scenario("source annotations reject visibly, retry and invalidate while expanded", async (page) => {
    await open(page); await painted(page);
    await page.evaluate(() => {
      const backend = window.writer.backend, original = backend.annotationsForSource.bind(backend), all = backend.allAnnotations.bind(backend);
      let attempts = 0;
      backend.annotationsForSource = async (path) => {
        if (attempts++ === 0) throw new Error("Temporary highlight read failure");
        return original(path);
      };
      // The panel reads every source's highlights when it shows; while that fails, a source reads its own.
      backend.allAnnotations = async () => {
        if (attempts < 2) throw new Error("Temporary highlight read failure");
        return all();
      };
    });
    await page.getByRole("tab", { name: /Sources/ }).click();
    await page.locator(".sources input[type=search]").fill("vegetable mould");
    await page.locator('.source-row[data-key="darwinFormation81"]').click();
    await page.getByRole("button", { name: "Retry annotations" }).waitFor();
    await page.getByRole("button", { name: "Retry annotations" }).click();
    await page.locator(".annotations blockquote", { hasText: "It may be doubted" }).waitFor();
    await page.evaluate(() => window.writer.backend.replica.editElsewhere("annotations/darwin-worms-history.md", { body: "> Changed Reader quotation\n" }));
    await page.locator(".annotations blockquote", { hasText: "Changed Reader quotation" }).waitFor();
    assert.equal(await page.locator(".annotations blockquote", { hasText: "It may be doubted" }).count(), 0);
  });

  await scenario("Home keeps manuscript errors separate from background sources and retries", async (page) => {
    await page.goto(`${base}?demo`);
    await page.locator(".home [data-path]").first().waitFor();
    await page.evaluate(() => {
      const backend = window.writer.backend;
      window.originalLibrary = backend.library.bind(backend);
      backend.library = async () => ({ ok: false, message: "Temporary background source failure" });
      window.dispatchEvent(new Event("focus"));
    });
    await page.getByRole("alert").filter({ hasText: "Temporary background source failure" }).waitFor();
    assert.ok(await page.locator(".home [data-path]").count() > 0);
    await page.evaluate(() => { window.writer.backend.library = window.originalLibrary; });
    await page.getByRole("button", { name: "Retry background data" }).click();
    await page.waitForFunction(() => !document.body.textContent.includes("Temporary background source failure"));
  });

  await scenario("source deltas update cited preview output without a manuscript edit", async (page) => {
    await open(page); await painted(page);
    const before = await body(page, main);
    await page.evaluate(() => {
      const backend = window.writer.backend;
      const source = window.writer.workspace.getSnapshot().library.find((entry) => entry.key === "darwinFormation81");
      backend.replica.editElsewhere(source.path, { frontmatter: { csl: { ...source.item, title: "Revised cited source title" } } });
    });
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().result?.references.some((ref) => ref.key === "darwinFormation81" && ref.text.toLowerCase().includes("revised cited source title")));
    await painted(page);
    assert.equal(await body(page, main), before);
  });

  for (const list of [false, true]) await scenario(`${list ? "list" : "paragraph"} Enter stays visible while typing and undo redo retain exact source`, async (page) => {
    await open(page);
    await page.evaluate((main) => window.writer.workspace.setBody(main, "# [test] typing\n\n"), main);
    await page.locator(".cm-content").click(); await page.keyboard.press("ControlOrMeta+End");
    for (const text of [list ? "- One" : "One", "Two", "Three"]) {
      await page.keyboard.type(text); await page.keyboard.press("Enter");
    }
    if (list) await page.keyboard.press("Enter");
    await page.keyboard.type("After"); await page.keyboard.press("Enter");
    const expected = `# [test] typing\n\n${list ? "- One\n- Two\n- Three\n" : "One\nTwo\nThree"}\nAfter\n`;
    assert.equal(await body(page, main), expected);
    const lines = await page.locator(".cm-line").allTextContents();
    assert.ok(lines.includes(list ? "- Three" : "Three"), "the third line must not merge with After");
    assert.ok(lines.includes("After"), "the new line is visible, not an atomic hidden range");
    await page.waitForTimeout(600); // Start a separate typing history group.
    await page.keyboard.type("Undo marker.");
    assert.equal(await body(page, main), `${expected}Undo marker.`, "typing after Enter keeps the newline");
    await page.keyboard.press("ControlOrMeta+z"); assert.equal(await body(page, main), expected, "Undo restores the exact prior body");
    // A real shifted letter reports key="Z". Playwright's lowercase +Shift+z
    // reports key="z", which CodeMirror correctly handles as the Undo binding.
    await page.keyboard.press("ControlOrMeta+Shift+Z"); assert.equal(await body(page, main), `${expected}Undo marker.`, "Redo restores the exact typed body");
    assert.ok((await page.locator(".cm-line").allTextContents()).includes("Undo marker."));
    if (!await page.evaluate(() => /Mac/.test(navigator.platform))) {
      await page.keyboard.press("Control+z"); assert.equal(await body(page, main), expected);
      await page.keyboard.press("Control+y"); assert.equal(await body(page, main), `${expected}Undo marker.`);
    }
    // Reload starts with the caret elsewhere. Moving it away must never make
    // a stored Enter vanish from the displayed lines (the old folding bug).
    await page.keyboard.press("ControlOrMeta+Home");
    assert.ok((await page.locator(".cm-line").allTextContents()).includes("After"));
    assert.ok((await page.locator(".cm-line").allTextContents()).includes(list ? "- Three" : "Three"));
    assert.equal(await body(page, main), `${expected}Undo marker.`);
  });

  await scenario("explicit bullet after automatic continuation is not doubled", async (page) => {
    await open(page);
    await page.evaluate((path) => window.writer.workspace.setBody(path, "# [test] manual markers\n\n"), main);
    await page.locator(".cm-content").click(); await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("- Staghorn corals"); await page.keyboard.press("Enter");
    await page.keyboard.type("- Brain corals");
    assert.equal(await body(page, main), "# [test] manual markers\n\n- Staghorn corals\n- Brain corals");
  });

  await scenario("chapter switching retains undo redo selection and scroll", async (page) => {
    await open(page); await painted(page);
    const chapter = "chapters/worms.md";
    await page.locator(`.record-row[data-path="${chapter}"]`).click();
    await page.evaluate((chapter) => { const workspace = window.writer.workspace; workspace.setBody(chapter, workspace.getSnapshot().records.get(chapter).snapshot.body + Array.from({ length: 100 }, (_, i) => `\n\nParagraph ${i + 1} for scroll continuity.`).join("")); }, chapter);
    const before = await body(page, chapter);
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" Retained history marker.");
    await page.waitForTimeout(100);
    const scroll = await page.locator(".cm-scroller").evaluate((el) => el.scrollTop);
    assert.ok(scroll > 0);
    const visibleAnchor = () => page.locator(".cm-scroller").evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const line = [...el.querySelectorAll(".cm-line")].find((line) => line.textContent && line.getBoundingClientRect().bottom > top);
      return { text: line.textContent, y: line.getBoundingClientRect().top - top };
    });
    const anchor = await visibleAnchor();
    await page.locator('.record-row[data-path="chapters/reefs.md"]').click();
    await page.locator(`.record-row[data-path="${chapter}"]`).click();
    await page.waitForTimeout(100);
    const restored = await visibleAnchor();
    // Absolute scrollTop changes when a virtualised document is remeasured.
    // The user's visible text and its viewport position must stay the same.
    assert.equal(restored.text, anchor.text);
    assert.ok(Math.abs(restored.y - anchor.y) < 2, `Visible text moved from ${anchor.y} to ${restored.y}`);
    await page.locator(".cm-content").evaluate((el) => el.focus({ preventScroll: true }));
    await page.keyboard.press("ControlOrMeta+z");
    assert.equal(await body(page, chapter), before);
    await page.keyboard.press("ControlOrMeta+Shift+Z");
    assert.match(await body(page, chapter), /Retained history marker/);
    await page.keyboard.type(" Cursor kept.");
    assert.equal((await body(page, chapter)).endsWith("Retained history marker. Cursor kept."), true);
  });

  await scenario("switching views, jumping away and writing a footnote all return to the same place", async (page) => {
    const chapter = "chapters/reefs.md";
    await open(page);
    const sections = Array.from({ length: 12 }, (_, s) => `## Part ${s + 1}\n\n${Array.from({ length: 5 }, (_, p) => `Line ${s + 1}.${p + 1}. ${"A long draft wraps at every width it is given. ".repeat(6)}`).join("\n\n")}`).join("\n\n");
    await page.locator(".outline .record-row", { hasText: "Coral reefs" }).first().click();
    await page.getByRole("textbox", { name: `Markdown for ${chapter}`, exact: true }).waitFor();
    await page.locator(".write .cm-content").focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.evaluate((text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, `# Coral reefs\n\n${sections}\n`);
    await page.locator(".outline").getByText("Part 12", { exact: true }).waitFor();
    await painted(page);
    /** The wrapped text at the top of the editor, and how far down its viewport it starts. */
    const top = () => page.evaluate(() => {
      const scroller = document.querySelector(".write .cm-scroller"), edge = scroller.getBoundingClientRect().top;
      const line = [...scroller.querySelectorAll(".cm-line")].find((el) => el.textContent.startsWith("Line") && el.getBoundingClientRect().bottom > edge + 4);
      return { text: line?.textContent.slice(0, 10), offset: line ? line.getBoundingClientRect().top - edge : NaN };
    });
    const returnsTo = async (place) => {
      await page.waitForFunction(({ text, offset }) => {
        const scroller = document.querySelector(".write .cm-scroller"), edge = scroller.getBoundingClientRect().top;
        const line = [...scroller.querySelectorAll(".cm-line")].find((el) => el.textContent.startsWith("Line") && el.getBoundingClientRect().bottom > edge + 4);
        return line?.textContent.startsWith(text) && Math.abs(line.getBoundingClientRect().top - edge - offset) < 3;
      }, place, { timeout: 5000 }).catch(async () => assert.deepEqual(await top(), place));
    };
    const layout = (name) => page.getByRole("group", { name: "Layout", exact: true }).getByRole("button", { name, exact: true }).click();
    const outline = (name) => page.locator(".outline").getByText(name, { exact: true }).click();
    const back = page.getByRole("button", { name: /Back to Part/ });

    // Reading away from the cursor, then looking at each pane on its own.
    await page.locator(".write .cm-scroller").evaluate((el) => { el.scrollTop = el.scrollHeight * 0.4; });
    await page.waitForTimeout(300);
    const reading = await top();
    await page.locator(".preview").evaluate((el) => { el.scrollTop = el.scrollHeight * 0.5; });
    const typeset = await page.locator(".preview").evaluate((el) => el.scrollTop);
    assert.ok(typeset > 500);
    for (const view of ["Preview only", "Editor and preview", "Editor only", "Editor and preview"]) { await layout(view); await page.waitForTimeout(300); }
    await returnsTo(reading);
    assert.ok(Math.abs(await page.locator(".preview").evaluate((el) => el.scrollTop) - typeset) < 3, "The preview returns to the page it was showing");

    // Several jumps are one excursion: Back returns to where it began.
    const box = await page.locator(".write .cm-scroller").boundingBox();
    await page.mouse.click(box.x + 200, box.y + box.height / 2);
    const writing = await top();
    await outline("Part 2"); await outline("Part 11");
    await page.getByRole("button", { name: /Back to Part/ }).click();
    await returnsTo(writing);
    assert.equal(await back.count(), 0);

    // Writing at the new place puts the button away; the shortcut still returns.
    await outline("Part 2"); await back.waitFor();
    await page.keyboard.press("End"); await page.keyboard.type("!");
    await back.waitFor({ state: "detached" });
    await page.keyboard.press("ControlOrMeta+Alt+b");
    await returnsTo(writing);

    // From another chapter, by the keyboard.
    await outline("Part 11"); await outline("Earthworms");
    await page.getByRole("textbox", { name: "Markdown for chapters/worms.md", exact: true }).waitFor();
    await page.keyboard.press("ControlOrMeta+Alt+b");
    await page.getByRole("textbox", { name: `Markdown for ${chapter}`, exact: true }).waitFor();
    await returnsTo(writing);

    // A footnote's text is written at the end; Back returns to its marker.
    await page.keyboard.press("ControlOrMeta+Alt+f");
    await page.keyboard.type("Its text.");
    await back.waitFor();
    const [text, button] = await Promise.all([page.locator(".write .cm-activeLine"), page.locator(".back-to-place")].map((part) => part.boundingBox()));
    assert.ok(text.y + text.height <= button.y, `The button does not cover the footnote: ${JSON.stringify({ text, button })}`);
    await back.click();
    await returnsTo(writing);
    assert.equal(await back.count(), 0);
    await page.keyboard.type("HERE");
    assert.match(await body(page, chapter), /\[\^1\]HERE[^]*\[\^1\]: Its text\.$/);
  });
  await scenario("citing from the preview shows the editor, and the same source is not cited twice there", async (page) => {
    await open(page);
    await page.locator(".outline .record-row", { hasText: "Coral reefs" }).first().click();
    await page.getByRole("textbox", { name: "Markdown for chapters/reefs.md", exact: true }).waitFor();
    await page.keyboard.press("ControlOrMeta+End");
    await page.getByRole("button", { name: "Preview only", exact: true }).click();
    await page.getByRole("tab", { name: /Sources/ }).click();
    const cite = async () => { await page.locator('.source-row[data-key="browneCharles95"]').focus(); await page.keyboard.press("Enter"); };
    await cite();
    await page.waitForFunction(() => document.activeElement?.matches(".write .cm-content"));
    assert.equal(await page.locator(".workspace.view-both").count(), 1);
    const once = await body(page, "chapters/reefs.md");
    assert.equal(once.match(/@browneCharles95/g)?.length, 1);
    await cite();
    await page.getByText("Already cited here.", { exact: true }).waitFor();
    assert.equal(await body(page, "chapters/reefs.md"), once);
  });
  await scenario("the More menu opens, walks and closes from the keyboard in wide and narrow windows", async (page) => {
    for (const [width, first] of [[1042, /^Commands/], [780, /^Settings$/]]) {
      // Loaded at each width: a resize closes the menu, and could arrive after it opens.
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${base}?demo&manuscript=${encodeURIComponent(main)}`);
      await page.waitForFunction(() => document.activeElement?.matches(".cm-content"));
      const more = page.getByRole("button", { name: "More", exact: true });
      await more.focus(); await page.keyboard.press("Enter");
      const menu = page.getByRole("menu", { name: "More", exact: true });
      await menu.waitFor();
      const focused = () => page.evaluate(() => document.activeElement?.closest('[role="menu"]') ? document.activeElement.innerText.trim() : `outside the menu: ${document.activeElement?.ariaLabel}`);
      const items = (await menu.locator('[role^="menuitem"]:enabled').filter({ visible: true }).allInnerTexts()).map((text) => text.trim());
      assert.match(items[0], first);
      assert.equal(await focused(), items[0], `At ${width}px the first item takes focus`);
      const walked = [];
      for (let i = 0; i < items.length; i++) { await page.keyboard.press("ArrowDown"); walked.push(await focused()); }
      assert.deepEqual(walked, [...items.slice(1), items[0]], `At ${width}px the arrow keys reach every item`);
      await page.keyboard.press("End"); assert.equal(await focused(), items.at(-1));
      await page.keyboard.press("Home"); assert.equal(await focused(), items[0]);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      assert.equal(await more.getAttribute("aria-expanded"), "false");
      assert.ok(await more.evaluate((button) => button === document.activeElement), `At ${width}px Escape returns focus to More`);
    }
  });
  await scenario("preview has positioned selectable accessible text and sanitizes active markup", async (page) => {
    await open(page); await painted(page);
    await page.waitForFunction(() => document.querySelector(".typst-content-text")?.textContent?.includes("Patient"));
    const result = await page.evaluate(async () => {
      const span = document.querySelector(".typst-content-text");
      const canvas = span.closest(".preview-page").querySelector("canvas");
      const a = span.getBoundingClientRect(), b = canvas.getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(span);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      const { semanticLayer } = await import("/src/preview/semantics.ts");
      const safe = semanticLayer('<span onclick="alert(1)">safe</span><script>alert(1)</script><a href="javascript:alert(1)">link</a>');
      return { selected: selection.toString(), positioned: a.left > b.left && a.top > b.top && a.bottom <= b.bottom, safe: !safe.querySelector("script,[onclick],[href]") };
    });
    assert.equal(result.selected, "Patient Observation");
    assert.equal(result.positioned, true);
    assert.equal(result.safe, true);
    await page.getByRole("region", { name: "Page 1", exact: true }).focus();
  });

  for (const [name, pattern, retryName] of [
    ["compiler font failure leaves writing available and retries", "**/fonts/LibertinusSerif-Regular.otf", "Retry preview"],
    ["stylesheet HTTP failure is retryable without reopening the editor", "**/chicago-notes-bibliography.csl*", "Retry preview"],
    ["renderer HTTP failure is visible and retryable", "**/*typst_ts_renderer_bg.wasm*", "Retry rendering"],
  ]) await scenario(name, async (page) => {
    let failureCount = 0;
    let assetAvailable = false;
    await page.route(pattern, async (route) => {
      // Vite also imports URL modules as scripts. Fail the asset download,
      // not the app's module graph (which would prevent React from starting).
      if (route.request().resourceType() !== "fetch") return route.continue();
      if (assetAvailable) return route.continue();
      failureCount++;
      await route.fulfill({ status: 503, body: "Temporary failure" });
    });
    await open(page);
    await page.getByRole("button", { name: retryName, exact: true }).waitFor();
    assert.equal(failureCount, 2, "The error appears after the automatic retry is exhausted");
    assert.equal(await page.getByRole("alert").filter({ hasText: "The preview could not be loaded. You can keep writing." }).count(), 1);
    assert.equal((await page.locator(".preview-pane").innerText()).match(/You can keep writing\./g)?.length, 1);
    assert.doesNotMatch(await page.locator(".preview-pane").innerText(), /\.\. You can keep writing/);
    assert.equal(await page.locator("button.bar-problems").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.writer.workspace.getSnapshot().result?.diagnostics ?? []), []);
    const chapter = "chapters/worms.md";
    await page.waitForFunction((chapter) => window.writer.workspace.getSnapshot().records.has(chapter), chapter);
    await page.locator(`.record-row[data-path="${chapter}"]`).click();
    await page.locator(".cm-content").focus();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" Chapter writing survives failed preview.");
    assert.match(await body(page, chapter), /Chapter writing survives failed preview/);
    await page.evaluate(() => { const workspace = window.writer.workspace; workspace.setBody(workspace.main, workspace.getSnapshot().records.get(workspace.main).snapshot.body + "\nWriting survives failed preview.\n"); });
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().records.get(window.writer.workspace.main).snapshot.state === "saved");
    assetAvailable = true;
    await page.getByRole("button", { name: retryName, exact: true }).click();
    await painted(page);
    assert.match(await body(page, main), /Writing survives failed preview/);
  });

  await scenario("early bundle export waits for nested records without a preview result", async (page) => {
    await open(page); await painted(page);
    const result = await page.evaluate(async () => {
      const { backend, workspace } = window.writer;
      const one = await backend.createRecord("chapters/preflight-one.md", "# One\n\n![[preflight-two]]\n");
      const two = await backend.createRecord("chapters/preflight-two.md", "# Two\n\nNested preflight text.\n");
      const original = backend.records.open.bind(backend.records);
      backend.records.open = async (...args) => { if (args[0] === one.value || args[0] === two.value) await new Promise((resolve) => setTimeout(resolve, 300)); return original(...args); };
      await workspace.refreshCollection();
      workspace.setBody(workspace.main, "# Early export\n\n![[chapters/preflight-one]]\n");
      const out = await workspace.exportBundle();
      return { complete: new TextDecoder().decode(out.bytes).includes("Nested preflight text."), problems: out.problems };
    });
    assert.equal(result.complete, true);
    assert.deepEqual(result.problems, []);
  });

  await scenario("a missing chapter stops export until it is repaired", async (page) => {
    await open(page); await painted(page);
    let downloads = 0; page.on("download", () => downloads++);
    const original = await body(page, main);
    await page.evaluate(() => window.writer.workspace.setBody(window.writer.workspace.main, "# Incomplete\n\n![[missing-chapter]]\n"));
    await format(page, "Quarto project (zip)");
    await page.getByText("Export stopped because a chapter could not be loaded: missing-chapter", { exact: true }).waitFor();
    assert.equal(downloads, 0);
    assert.equal(await page.getByRole("button", { name: "Export anyway" }).count(), 0);
    await page.evaluate(text => window.writer.workspace.setBody(window.writer.workspace.main, text), original);
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: "Retry export" }).click();
    assert.match((await downloaded).suggestedFilename(), /\.zip$/);
  });

  await scenario("a missing image needs consent before download", async (page) => {
    await open(page); await painted(page);
    let downloads = 0; page.on("download", () => downloads++);
    await page.evaluate(() => window.writer.workspace.setBody(window.writer.workspace.main, "# Incomplete\n\n![Missing figure](missing-image.png)\n"));
    await format(page, "Quarto project (zip)");
    await page.getByRole("dialog", { name: "Review export problems" }).waitFor();
    assert.equal(downloads, 0);
    await page.getByRole("button", { name: "Cancel and fix problems" }).click();
    assert.equal(downloads, 0);
    await format(page, "Quarto project (zip)");
    await page.getByRole("dialog", { name: "Review export problems" }).waitFor();
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export anyway" }).click();
    assert.match((await downloaded).suggestedFilename(), /\.zip$/);
  });

  await scenario("an online edit shows Saving after its local checkpoint", async (page) => {
    await open(page);
    await page.evaluate(() => {
      const { workspace } = window.writer;
      const record = workspace.getSnapshot().records.get(workspace.main);
      workspace.setBody(workspace.main, record.snapshot.body + "\n\nOnline edit.\n");
    });
    await page.waitForFunction(() => {
      const { workspace } = window.writer;
      const record = workspace.getSnapshot().records.get(workspace.main);
      return record.localSaved && document.querySelector(".bar .mdbase-save-notice")?.textContent === "Saving…";
    });
    await page.waitForFunction(() => {
      const { workspace } = window.writer;
      const record = workspace.getSnapshot().records.get(workspace.main);
      return record.snapshot.state === "saved" && document.querySelector(".bar .mdbase-save-notice")?.textContent === "Saved";
    });
  });

  await scenario("failed save retains a local draft and Retry save repairs it", async (page) => {
    await open(page); await painted(page);
    const result = await page.evaluate(async () => {
      const { workspace, backend } = window.writer;
      workspace.setBody(workspace.main, "# Unsent local draft\n");
      backend.replica.failNextRead("get", { code: "unavailable", recovery: "retry", message: "raw_save_error" });
      const saved = await workspace.retrySave();
      const { DraftStore } = await import("/src/workspace/drafts.ts");
      return { failed: !saved.ok, backedUp: new DraftStore("demo").read(workspace.main)?.body === "# Unsent local draft\n" };
    });
    assert.deepEqual(result, { failed: true, backedUp: true });
    const banner = page.getByRole("alert").filter({ has: page.getByRole("button", { name: "Retry save", exact: true }) });
    assert.match(await banner.innerText(), /could not reach the collection/i);
    assert.doesNotMatch(await banner.innerText(), /raw_save_error|unavailable/);
    const details = banner.locator("details");
    assert.equal(await details.evaluate(el => el.open), false);
    await details.locator("summary").click();
    assert.equal(await details.locator("code").innerText(), "unavailable");
    await banner.getByRole("button", { name: "Retry save", exact: true }).click();
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().records.get(window.writer.workspace.main).snapshot.state === "saved");
  });

  await scenario("reloading offers review rather than overwriting with a local draft", async (page) => {
    await open(page); await painted(page);
    await page.evaluate(async () => {
      const { workspace } = window.writer;
      await workspace.retrySave();
      const snap = workspace.getSnapshot().records.get(workspace.main).snapshot;
      const { DraftStore } = await import("/src/workspace/drafts.ts");
      new DraftStore("demo").write(workspace.main, { version: 1, body: "# Recovered draft\n", frontmatter: snap.frontmatter, baseBody: snap.body, baseFrontmatter: snap.record.frontmatter, revision: snap.record.revision, updated: new Date().toISOString() });
    });
    await page.reload();
    await page.getByRole("button", { name: "Review Patient Observation", exact: true }).click();
    assert.notEqual(await body(page, main), "# Recovered draft\n");
    await page.getByRole("button", { name: "Restore local draft" }).click();
    assert.equal(await body(page, main), "# Recovered draft\n");
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().records.get(window.writer.workspace.main).snapshot.state === "saved");
  });

  await scenario("focused setting drafts are backed up before the commit delay", async (page) => {
    await open(page); await painted(page);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("[test] Unsent setting title");
    const backedUp = await page.evaluate(async () => { const { DraftStore } = await import("/src/workspace/drafts.ts"); return new DraftStore("demo").read(window.writer.workspace.main)?.frontmatter.title; });
    assert.equal(backedUp, "[test] Unsent setting title");
    page.on("dialog", (dialog) => dialog.accept());
    await page.reload();
    await page.getByRole("button", { name: "Review Patient Observation", exact: true }).click();
    await page.getByRole("button", { name: "Restore local draft" }).click();
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().records.get(window.writer.workspace.main).snapshot.frontmatter.title === "[test] Unsent setting title");
  });

  await scenario("leaving a conflict is guarded and merged text is saved", async (page) => {
    await page.goto(`${base}?demo`);
    await page.locator(".manuscripts > li", { hasText: "Patient Observation" }).locator("[data-path]").click();
    await painted(page);
    await page.locator(".outline-manuscript").click();
    await page.evaluate(() => {
      const { workspace, backend } = window.writer;
      const snapshot = workspace.getSnapshot().records.get(workspace.main).snapshot;
      workspace.setBody(workspace.main, snapshot.body + "\nLocal conflict text.\n");
      backend.replica.editElsewhere(workspace.main, { body: snapshot.body + "\nRemote conflict text.\n" });
    });
    await page.getByRole("button", { name: "Compare versions" }).waitFor();
    await page.getByRole("button", { name: "Manuscripts", exact: true }).click();
    const activeGuard = page.getByRole("dialog", { name: "Review local drafts" }).and(page.locator('[data-open="true"]'));
    await activeGuard.waitFor();
    await activeGuard.getByRole("button", { name: "Keep writing" }).click();
    await page.goBack();
    await activeGuard.waitFor();
    assert.equal(await activeGuard.count(), 1, "Only the current guard is interactive during the previous dialog's visual exit");
    await activeGuard.getByRole("button", { name: "Keep writing" }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("manuscript") === "manuscripts/patient-observation.md");
    await page.getByRole("button", { name: "Compare versions" }).click();
    await page.getByLabel("Merged Markdown").fill("# Merged\n\nLocal and remote changes preserved.\n");
    await page.getByRole("button", { name: "Save merged version" }).click();
    await page.waitForFunction(() => window.writer.workspace.getSnapshot().records.get(window.writer.workspace.main).snapshot.state === "saved");
    assert.match(await body(page, main), /Local and remote changes preserved/);
  });

  await scenario("unexpected export failure keeps the retry action and hides internal text", async (page) => {
    await open(page); await painted(page);
    await page.evaluate(() => {
      const workspace = window.writer.workspace;
      const original = workspace.exportBundle.bind(workspace);
      workspace.exportBundle = async () => {
        workspace.exportBundle = original;
        throw new Error("raw_export_error");
      };
    });
    await format(page, "Quarto project (zip)");
    const failure = page.getByRole("alert").filter({ has: page.getByRole("button", { name: "Retry export" }) });
    await failure.waitFor();
    assert.match(await failure.innerText(), /Export failed/);
    assert.doesNotMatch(await failure.innerText(), /raw_export_error/);
    const download = page.waitForEvent("download");
    await failure.getByRole("button", { name: "Retry export" }).click();
    assert.match((await download).suggestedFilename(), /\.zip$/);
  });

  await scenario("cancelling a slow Word export produces no download", async (page) => {
    await open(page); await painted(page);
    let downloads = 0; page.on("download", () => downloads++);
    await page.route("**/docx/thesis.docx", async (route) => { await new Promise((resolve) => setTimeout(resolve, 1000)); await route.continue().catch(() => {}); });
    await format(page, "Word (DOCX)");
    await page.getByRole("button", { name: "Cancel export" }).click();
    await page.waitForTimeout(1500);
    assert.equal(downloads, 0);
    assert.equal(await page.locator(".toast.tone-busy").count(), 0);
  });

  await scenario("the worked example exports its collection image and cited footnote to Word", async (page) => {
    await page.goto(`${base}?demo`);
    await page.getByRole("button", { name: "New manuscript" }).click();
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("[test] Worked example");
    await page.getByRole("checkbox", { name: /Include a worked example/ }).check();
    await page.getByRole("button", { name: "Create manuscript", exact: true }).click();
    await page.waitForFunction(() => window.writer?.workspace?.getSnapshot().phase === "ready");
    const text = await page.evaluate(() => { const workspace = window.writer.workspace; return workspace.getSnapshot().records.get(workspace.main).snapshot.body; });
    assert.match(text, /fig-example/); assert.match(text, /Add chapter/); assert.match(text, /A cited claim \[@/);

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await page.evaluate(async bytes => {
      const { backend, workspace } = window.writer;
      // A collection client models the peer that adds the file. Export reads
      // it through Writer's native descriptor and download checks.
      const uploaded = await backend.fixture.client().files.upload("figures/example.png", new Uint8Array(bytes));
      await uploaded.confirmed;
      const snapshot = workspace.getSnapshot().records.get(workspace.main).snapshot;
      const citekey = /A cited claim \[@([^,]+),/.exec(snapshot.body)[1];
      workspace.setBody(workspace.main, `${snapshot.body}\nA worked note.[^example]\n\n[^example]: Footnote evidence [@${citekey}, p. 21].\n`);
    }, [...png]);

    const [outcome] = await Promise.all([
      Promise.race([
        page.waitForEvent("download", { timeout: 120_000 }).then(download => ({ download })),
        page.getByRole("dialog", { name: "Review export problems", exact: true }).waitFor({ timeout: 120_000 })
          .then(async () => ({ problems: await page.getByRole("dialog", { name: "Review export problems", exact: true }).innerText() })),
      ]),
      format(page, "Word (DOCX)"),
    ]);
    assert.ok(outcome.download, outcome.problems);
    const path = "out/worked-example.docx";
    await outcome.download.saveAs(path);
    const part = name => execFileSync("unzip", ["-p", path, name]);
    const relationships = part("word/_rels/document.xml.rels").toString();
    const image = /relationships\/image" Id="([^"]+)" Target="(media\/[^"]+\.png)"/.exec(relationships);
    assert.ok(image, "document contains an image relationship");
    const doc = part("word/document.xml").toString();
    assert.ok(doc.includes(`r:embed="${image[1]}"`));
    assert.deepEqual(part(`word/${image[2]}`), png);
    assert.match(doc, /w:footnoteReference/);
    assert.match(doc, /Bibliography/);
    const footnotes = part("word/footnotes.xml").toString();
    assert.match(footnotes, /Footnote evidence/);
    assert.match(footnotes, /21/);
    assert.match(footnotes, /<w:hyperlink\b/);
    assert.doesNotMatch(footnotes, /\[@|citation-not-found/);

  });
} finally { await browser.close(); }
process.exitCode = failures ? 1 : 0;
