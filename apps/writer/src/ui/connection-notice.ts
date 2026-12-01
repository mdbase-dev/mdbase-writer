import type { ConnectionNotice } from "@mdbase-dev/ui/connection-notice";
import { createContext } from "react";

export const ConnectionNoticeContext = createContext<ConnectionNotice | null>(null);

export function connectionNoticeTone(notice: ConnectionNotice) {
  return notice === "outcome_unknown" || notice === "attention" || notice === "sync_delayed" ? "attention" : "pending";
}
