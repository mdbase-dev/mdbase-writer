// The real production build under its real shell worker: a tab left open hears
// of a newer release and reloads into it. No account or service: off its own
// origin the production build stops at a page of its own, and the notice is
// the same on every page.
// Build first: pnpm build:production, then node scripts/browser-update-test.mjs.
import assert from "node:assert/strict";
import http from "node:http";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

import { verifiedWriterSdk } from "./writer-sdk.mjs";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const first = join(app, "dist");
const second = join(app, "out/update/release-2");
const marker = '<meta name="writer-update-test" content="2">';

// The second release is the first with one changed page, pinned by the same
// builder the real build uses, so its worker differs exactly as a deploy's does.
await rm(second, { recursive: true, force: true });
await mkdir(dirname(second), { recursive: true });
await cp(first, second, { recursive: true });
const index = await readFile(join(second, "index.html"), "utf8");
assert.ok(index.includes("mdbase-shell-register.js"), "The build must register the shell worker");
await writeFile(join(second, "index.html"), index.replace("</head>", `${marker}\n</head>`));
const { buildOfflineShell } = await import((await verifiedWriterSdk("production")).offlineShellUrl);
await buildOfflineShell({ directory: second, base: "/" });
assert.notEqual(await readFile(join(second, "mdbase-shell-sw.js"), "utf8"), await readFile(join(first, "mdbase-shell-sw.js"), "utf8"));

let root = first;
const mime = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".otf": "font/otf", ".ttf": "font/ttf", ".woff2": "font/woff2" };
const server = http.createServer(async (request, response) => {
  try {
    const requested = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = join(root, requested === "/" ? "index.html" : requested);
    if (!file.startsWith(`${root}/`)) throw new Error("Invalid test asset path");
    const bytes = await readFile(file);
    response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
    response.end(bytes);
  } catch { response.writeHead(404); response.end("Not found"); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
let page;
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROME });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.route("**/*", route => route.request().url().startsWith(`${base}/`) ? route.continue() : route.abort());
  // Time passes as usual until the test moves it on to the tab's hourly check.
  await context.clock.install();
  const errors = [];
  const watch = tab => tab.on("pageerror", error => errors.push(error.stack ?? error.message));
  const screen = "#root main";
  /** The release a tab is running, read across the reloads that move it. */
  const release = async tab => {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        return await tab.evaluate(screen => document.readyState === "complete" && document.querySelector(screen)
          ? document.querySelector('meta[name="writer-update-test"]')?.content ?? "1" : undefined, screen) ?? await pause();
      } catch { await pause(); }
    }
    throw new Error("The tab did not settle on a release");
  };
  const pause = () => new Promise(resolve => setTimeout(resolve, 200)).then(() => undefined);
  const reaches = async (tab, expected) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await release(tab) === expected) return;
      await pause();
    }
    assert.fail(`The tab did not reach release ${expected}`);
  };
  const controlled = tab => tab.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 120_000 });
  const notice = tab => tab.locator(".app-update");

  page = await context.newPage();
  watch(page);
  await page.goto(base);
  await page.locator(screen).waitFor();
  await controlled(page);
  const other = await context.newPage();
  watch(other);
  await other.goto(base);
  await other.locator(screen).waitFor();
  await page.waitForTimeout(3_000);
  assert.equal(await notice(page).count(), 0, "A first install is not a new version");
  assert.equal(await release(page), "1");
  console.log("PASS the first release installs and takes over without a notice");

  root = second;
  await page.bringToFront();
  await page.clock.fastForward("01:00:00");
  await notice(page).waitFor({ timeout: 120_000 });
  assert.equal(await notice(page).locator("p").innerText(), "A new version of mdbase writer is ready.");
  assert.deepEqual(await notice(page).getByRole("button").allInnerTexts(), ["Reload", "Not now"]);
  assert.equal(await release(page), "1", "The open tab keeps its release until it is reloaded");
  assert.equal(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting)), true);
  await mkdir(join(app, "out/update"), { recursive: true });
  await page.screenshot({ path: join(app, "out/update/notice-1280.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  const box = await notice(page).boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, "The notice fits a phone");
  await page.screenshot({ path: join(app, "out/update/notice-390.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
  console.log("PASS an open tab asks hourly and says when a newer release is ready");

  await notice(page).getByRole("button", { name: "Reload", exact: true }).click();
  await reaches(page, "2");
  await page.waitForTimeout(3_000);
  assert.equal(await notice(page).count(), 0, "The new release has nothing newer to announce");
  assert.equal(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting)), false);
  console.log("PASS Reload moves the tab onto the new release");

  // The other tab was told too, and is now the older page under the newer worker.
  await other.bringToFront();
  await notice(other).waitFor({ timeout: 30_000 });
  assert.equal(await release(other), "1");
  await notice(other).getByRole("button", { name: "Not now", exact: true }).click();
  assert.equal(await notice(other).count(), 0);
  await other.reload();
  await reaches(other, "2");
  await other.waitForTimeout(3_000);
  assert.equal(await notice(other).count(), 0);
  console.log("PASS another open tab is told, can put it off, and reloads into the new release");
  assert.deepEqual(errors, [], "Moving between releases must not raise page errors");
} catch (error) {
  await mkdir(join(app, "out/update"), { recursive: true });
  await page?.screenshot({ path: join(app, "out/update/failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(second, { recursive: true, force: true });
}
