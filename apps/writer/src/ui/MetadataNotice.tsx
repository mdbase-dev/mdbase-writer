import { Trans } from "@lingui/react/macro";
import type { LoadState } from "../workspace/workspace.js";
import { TechnicalDetails } from "./TechnicalDetails.js";

export function MetadataNotice({ states, onRetry }: { states: readonly LoadState[]; onRetry(): void }) {
  const failures = states.filter(state => state.phase === "failed");
  if (!failures.length) return null;
  const messages = [...new Set(failures.map(state => state.problem).filter(Boolean))];
  const details = [...new Set(failures.map(state => state.details).filter(Boolean))].join("\n");
  return <div className="banner metadata-notice" role="alert">
    <span><Trans>Some collection data could not be loaded.</Trans>{messages.map(message => <span key={message}> {message}</span>)}</span>
    {details && <TechnicalDetails details={details} />}
    <button type="button" className="mdbase-button" onClick={onRetry}><Trans>Retry loading</Trans></button>
  </div>;
}
