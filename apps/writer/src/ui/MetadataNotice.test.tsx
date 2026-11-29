// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "../test/render.js";
import { MetadataNotice } from "./MetadataNotice.js";

afterEach(cleanup);

it("keeps transient discovery quiet and groups persistent failures under one retry", () => {
  const retry = vi.fn();
  const pending = { phase: "loading" } as const;
  const failure = { phase: "failed", problem: "The library changed while loading. Try again.", details: "invalid_request: cursor_stale" } as const;
  const { rerender } = render(<MetadataNotice states={[pending, pending, pending]} onRetry={retry} />);
  expect(screen.queryByRole("alert")).toBeNull();

  rerender(<MetadataNotice states={[failure, failure, failure]} onRetry={retry} />);
  const alert = screen.getByRole("alert");
  expect(within(alert).getAllByText(failure.problem)).toHaveLength(1);
  const details = alert.querySelector("details")!;
  expect(details.open).toBe(false);
  fireEvent.click(within(alert).getByText("Technical details"));
  expect(details.open).toBe(true);
  expect(details.querySelector("code")?.textContent).toBe(failure.details);
  fireEvent.click(within(alert).getByRole("button", { name: "Retry loading" }));
  expect(retry).toHaveBeenCalledOnce();

  rerender(<MetadataNotice states={[pending, pending, pending]} onRetry={retry} />);
  expect(screen.queryByRole("alert")).toBeNull();
});
