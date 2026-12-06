// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { LAYOUT_ORDER } from "@mdbase-writer/core/layouts";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { wordStyles } from "../export/word-styles.js";
import { render } from "../test/render.js";
import { ExportMenu } from "./WorkspaceView.js";

const originalShow = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "showPopover");
const originalHide = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "hidePopover");
beforeAll(() => {
  Object.defineProperties(HTMLElement.prototype, {
    showPopover: { configurable: true, value() {} },
    hidePopover: { configurable: true, value() {} },
  });
});
afterAll(() => {
  for (const [name, descriptor] of [["showPopover", originalShow], ["hidePopover", originalHide]] as const) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, name);
  }
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function wordRow(template: string, customTemplate = false) {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  render(<ExportMenu open setOpen={() => {}} busy={false} format="docx" can={{ pdf: true, docx: true, bundle: true }}
    wordStyles={wordStyles({ template, customTemplate })} onExport={() => {}} />);
  return {
    // jsdom has no popover top layer, so the open menu counts as hidden.
    row: screen.getByRole("menuitem", { name: /Word \(DOCX\)/, hidden: true }).textContent ?? "",
    title: screen.getByRole("button", { name: "Export Word" }).getAttribute("title"),
  };
}

it.each(LAYOUT_ORDER)("describes the Word styles the %s layout exports with, as the review does", (layout) => {
  const { row, title } = wordRow(layout);
  expect(row).toContain("First use downloads about 16 MB.");
  if (layout === "article" || layout === "thesis") {
    expect(row).toContain("Uses the layout’s Word styles, but pagination can differ from PDF.");
    expect(title).toBe("Export Word");
  } else {
    expect(row).toContain("This layout is PDF-only. Word uses article styles and different pagination.");
    expect(row).not.toContain("layout’s Word styles");
    expect(title).toBe("Export Word using article styles; this layout applies only to PDF");
  }
});

it("describes a custom Typst layout as PDF-only", () => {
  const { row } = wordRow("custom.typ", true);
  expect(row).toContain("Your custom Typst layout is PDF-only. Word uses article styles and different pagination.");
});
