// @vitest-environment jsdom
import { expect, it } from "vitest";
import { markdownFromClipboard } from "./html-paste.js";

it("retains styled and nested emphasis, paragraph boundaries and link destinations", () => {
  expect(markdownFromClipboard('<p><b style="font-weight:normal"><span style="font-weight:700;font-style:italic">word</span></b></p><p><a href="../A (B).md"><em>see</em> here</a></p>'))
    .toBe("***word***\n\n[*see* here](../A%20\\(B\\).md)");
});

it("leaves unformatted clipboard text to CodeMirror", () => {
  expect(markdownFromClipboard("<p>Plain <span>text</span>.</p>")).toBeNull();
  expect(markdownFromClipboard("")).toBeNull();
  expect(markdownFromClipboard("<pre>  <b>source</b></pre>")).toBeNull();
});

it("converts visible text only and keeps literal Markdown characters", () => {
  expect(markdownFromClipboard('<b> a*b </b><style>hidden</style><a href="data:text/plain,sample">label</a>'))
    .toBe(" **a\\*b** label");
});
