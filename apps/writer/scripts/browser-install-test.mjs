// Loopback demo with real Writer actions and controlled browser/SDK responses.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { expect } from "playwright/test";

const base = process.argv[2] ?? process.env.BASE ?? "http://127.0.0.1:5320/";
const origin = new URL(base).origin;
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname));
const sizes = [[390, 575], [390, 844], [360, 780], [768, 1024], [1042, 662], [1280, 800]];
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const context = await browser.newContext({ viewport: { width: 390, height: 575 }, hasTouch: true });
await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
const page = await context.newPage();

// Locator.click() can scroll a covered target into view and mask a missed tap.
async function hitPoints(target) {
  return target.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [[.5, .5], [.12, .25], [.88, .25], [.12, .75], [.88, .75]].map(([u, v]) => {
      const x = r.left + u * r.width, y = r.top + v * r.height;
      const hit = document.elementFromPoint(x, y);
      return { x, y, owns: el.contains(hit), hit: hit?.className };
    });
  });
}

async function checkPaneTabs(width, height) {
  // CSS shows the tabs as soon as the viewport narrows, but the desktop inline grid stays until
  // React handles the matchMedia change. Hit-test the phone layout, not that intermediate frame.
  await page.waitForFunction(() => document.querySelector(".workspace")?.style.gridTemplateAreas === "");
  const navigation = page.getByRole("navigation", { name: "View", exact: true });
  for (const name of ["Sidebar", "Preview", "Write"]) {
    const tab = navigation.getByRole("button", { name: new RegExp("^" + name) });
    const points = await hitPoints(tab);
    assert.ok(points.every(p => p.owns), `${name} at ${width}x${height}: ${JSON.stringify(points)}`);
    await tab.click();
  }
}

try {
  await page.goto(`${base}?demo`);
  await page.locator(".manuscript-title").filter({ hasText: "Patient Observation" }).click();
  await page.locator(".cm-content").waitFor();
  await page.evaluate(() => {
    const { backend, workspace } = window.writer;
    // Wrapped collection and manuscript names reproduce the production Home card.
    backend.collectionName = "Natural History Field Notes and Correspondence";
    workspace.patchFrontmatter(workspace.main, { title: "Patient Observation and its Applications in the Long-Term Study of Coral Reefs and Earthworms" });
    backend.allowFileWrites = async () => ({ ok: true, value: "cancelled" });
    window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: async () => {}, userChoice: Promise.resolve({ outcome: "dismissed" }),
    }));
  });
  const invite = page.locator(".pwa-install");
  await invite.waitFor({ timeout: 35_000 });
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.getByRole("button", { name: "Manuscripts", exact: true }).click();
    const resume = page.getByRole("button", { name: "Continue", exact: true });
    await expect(resume).toContainText("Continue");
    await page.locator(".home").evaluate(home => home.scrollTop = 0);
    await expect(page.locator(".home")).toHaveJSProperty("scrollTop", 0);
    await expect(invite).toBeVisible();
    const points = await hitPoints(resume);
    assert.ok(points.every(p => p.owns), `Continue at ${width}x${height}: ${JSON.stringify(points)}`);
    await page.touchscreen.tap(points[0].x, points[0].y);
    await page.locator(".workspace").waitFor();

    if (width <= 900) {
      await checkPaneTabs(width, height);
    }
    await expect(invite).toBeVisible();
    await page.getByRole("button", { name: "Insert", exact: true }).click();
    await page.getByRole("menuitem", { name: /Figure from an image/ }).click();
    const message = page.locator(".toast > span").filter({ hasText: "File access was cancelled. Try adding the image again." });
    await expect(message).toBeVisible();
    const dismiss = page.locator(".toast").getByRole("button", { name: "Dismiss" });
    for (const target of [message, dismiss]) {
      await expect.poll(async () => (await hitPoints(target)).every(p => p.owns), { message: `Image notice at ${width}x${height}` }).toBe(true);
    }
    await dismiss.click();
    await expect(invite).toBeVisible();
    console.log(`PASS unscrolled Continue and image cancellation at ${width}x${height}`);
  }
  for (const [width, height] of [[320, 568], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await checkPaneTabs(width, height);
    const bounds = await invite.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width, `Invitation at ${width}x${height}`);
  }
  await page.setViewportSize({ width: 390, height: 440 });
  await page.getByRole("button", { name: "Manuscripts", exact: true }).click();
  const resume = page.getByRole("button", { name: "Continue", exact: true });
  await resume.scrollIntoViewIfNeeded();
  assert.ok((await hitPoints(resume)).every(p => p.owns), "Scrolled Continue at 390x440");
  await resume.click();
  await page.locator(".workspace").waitFor();
  await invite.getByRole("button", { name: "Not now" }).click();
  await expect(invite).toHaveCount(0);
} finally {
  await browser.close();
}
