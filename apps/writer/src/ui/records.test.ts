import { expect, it } from "vitest";
import { connectionNotice } from "./connection-notice.js";
import { workspaceSaveNotice } from "./records.js";

it("does not label an unreviewed recovered draft as Saved", () => {
  expect(workspaceSaveNotice("saved", true)).toEqual({ tone: "attention", label: "Review local drafts", shortLabel: "Review drafts" });
  expect(workspaceSaveNotice("saved_on_device", true).tone).toBe("attention");
});

it("returns to the real save state when recovery has been reviewed", () => {
  expect(workspaceSaveNotice("saved", false)).toEqual({ tone: "saved", label: "Saved", shortLabel: undefined });
  expect(workspaceSaveNotice("conflict", false)).toEqual({ tone: "attention", label: "Changed elsewhere", shortLabel: "Conflict" });
});

it("never calls delayed or refused sync saved, even when the local save settled", () => {
  for (const state of ["saved", "saved_on_device", "saving"] as const) {
    expect(workspaceSaveNotice(state, false, "sync_delayed", true)).toEqual({ tone: "attention", label: "Changes haven't reached the server", shortLabel: "Not on server" });
  }
});

it("keeps every unsettled save state visible on phones", () => {
  for (const state of ["unsaved", "saving", "conflict", "recovery", "error", "deleted", "saved_on_device"] as const) {
    const notice = workspaceSaveNotice(state, false);
    expect(notice.shortLabel).toBeTruthy();
    expect(notice.tone).not.toBe("saved");
  }
  expect(workspaceSaveNotice("saved_on_device", false).label).toBe("Saving…");
  expect(workspaceSaveNotice("saved_on_device", false, null, true).label).toBe("Waiting to sync");
});

it("never announces remote success while offline or holding local-only changes", () => {
  expect(workspaceSaveNotice("saved", false, "offline")).toEqual({ tone: "pending", label: "Offline", shortLabel: "Offline" });
  expect(workspaceSaveNotice("saved_on_device", false, "offline", true)).toEqual({ tone: "pending", label: "Offline · waiting to sync", shortLabel: "Offline · waiting to sync" });
  expect(workspaceSaveNotice("saved_on_device", false, "reconnecting", true).shortLabel).toBe("Reconnecting…");
  expect(workspaceSaveNotice("saved", false, "saved_on_device").tone).toBe("pending");
  expect(workspaceSaveNotice("error", false, "offline")).toEqual(workspaceSaveNotice("error", false));
  expect(workspaceSaveNotice("conflict", false, "offline")).toEqual(workspaceSaveNotice("conflict", false));
});

it("keeps connection trouble in the single notice while a local checkpoint settles", () => {
  for (const state of ["unsaved", "saving", "saved_on_device"] as const) {
    expect(workspaceSaveNotice(state, false, "offline", true).label).toMatch(/^Offline · waiting to sync$/);
    expect(workspaceSaveNotice(state, false, "reconnecting", true).label).toMatch(/^Reconnecting…$/);
  }
});

it("uses the SDK offline state for a locally checkpointed edit in an online browser", () => {
  const writes = { saveState: "saved_on_device", pending: [], rejected: [] };
  const offline = connectionNotice({ sync: { connection: "offline", health: null, live: false, writes } } as never, true);
  const unreachable = connectionNotice({ sync: { connection: "reconnecting", health: "unreachable", live: false, writes } } as never, true);
  expect(workspaceSaveNotice("saved_on_device", false, offline, true).label).toBe("Offline · waiting to sync");
  expect(workspaceSaveNotice("saved_on_device", false, unreachable, true).label).toBe("Waiting to sync");
});

it("does not infer a local checkpoint just because the workspace has no dirty records", () => {
  expect(workspaceSaveNotice("saved", false, "offline", true).label).toBe("Offline");
  expect(workspaceSaveNotice("saved", false, "reconnecting", true).label).toBe("Reconnecting…");
});

it("keeps normal online edits in Saving even after a local checkpoint", () => {
  for (const state of ["unsaved", "saving"] as const) {
    const notice = workspaceSaveNotice(state, false, null, true);
    expect(notice.label).toBe("Saving…");
    expect(notice.shortLabel).toBe("Saving…");
  }
  expect(workspaceSaveNotice("saved", false, null, true).label).toBe("Saved");
  expect(workspaceSaveNotice("saving", false, "saved_on_device", true).label).toBe("Waiting to sync");
  expect(workspaceSaveNotice("recovery", false, null, true).label).toBe("Recovering save…");
  expect(workspaceSaveNotice("saving", true, null, true).label).toBe("Review local drafts");
});
