import type { Mdbase } from "@mdbase-dev/sdk";
import { connectionNotice, type ConnectionNotice } from "@mdbase-dev/ui/connection-notice";
import { createContext, useSyncExternalStore } from "react";

export const ConnectionNoticeContext = createContext<ConnectionNotice | "retained_rejection" | null>(null);

/** A definitive refusal stays in the collection ledger across sessions. Distinguish
 * that history from a current delivery problem for a confirmed manuscript. */
export function useWriterConnectionNotice(sdk: Mdbase) {
  const read = () => {
    const sync = sdk.getSnapshot().sync;
    const notice = connectionNotice(sync);
    if (notice === "sync_delayed" && sync?.connection === "online" && sync.live !== false
      && sync.writes?.restored && sync.pending === 0 && sync.attention.length === 1 && sync.attention[0] === "rejected") {
      return "retained_rejection" as const;
    }
    return notice;
  };
  return useSyncExternalStore(sdk.subscribe, read, read);
}

export function connectionNoticeTone(notice: ConnectionNotice) {
  return notice === "outcome_unknown" || notice === "attention" || notice === "sync_delayed" ? "attention" : "pending";
}
