// Hit the visible glyph runs once, independently of the compiler's source marks.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { expect } from "playwright/test";

const base = process.env.BASE ?? "http://127.0.0.1:5320/";
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 1042, height: 662 } });
  await page.addInitScript(() => {
    localStorage.setItem("mdbase-writer:layout", JSON.stringify({ zoom: 0.67 }));
  });
  await page.goto(`${base}?demo`);
  await page.locator(".manuscript-title").filter({ hasText: "Patient Observation" }).click();
  await expect(page.locator(".zoom-value")).toHaveText("67%");
  await page.waitForFunction(() => window.writer?.workspace?.getSnapshot().result?.marks.some(m => m.kind === "entry"));
  const pageNumber = await page.evaluate(() => window.writer.workspace.getSnapshot().result.marks.find(m => m.kind === "entry").page);
  const sheet = page.locator(".preview-page").nth(pageNumber - 1);
  await sheet.scrollIntoViewIfNeeded();
  for (const [title, key] of [
    ["The Structure and Distribution of Coral Reefs", "darwinStructure42"],
    ["Their Habits", "darwinFormation81"], // last line of the preceding entry
  ]) {
    const text = sheet.getByText(title, { exact: true }).and(sheet.locator(".typst-content-text"));
    // The preview can typeset again here and replace the element mid-scroll, so find it again and retry.
    let point;
    await expect(async () => {
      await text.scrollIntoViewIfNeeded({ timeout: 2_000 });
      point = await text.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const x = Math.floor(rect.x + rect.width / 2), y = Math.floor(rect.y + rect.height / 2);
        return { x, y, onTitle: document.elementFromPoint(x, y) === el };
      }, undefined, { timeout: 2_000 });
      assert.ok(point.onTitle, title);
    }).toPass({ timeout: 15_000 });
    await page.mouse.move(point.x, point.y);
    const tooltip = await text.evaluate(el => el.closest("[title]")?.title);
    await page.mouse.click(point.x, point.y);
    await expect(page.locator(`.sources li.is-open .source-row[data-key="${key}"]`)).toBeVisible();
    assert.equal(tooltip, "Show in Sources", title);
    await page.getByRole("tab", { name: "Outline" }).click();
    console.log(`PASS 67% hover and click on ${title}`);
  }
} finally {
  await browser.close();
}
