import { Trans } from "@lingui/react/macro";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { preloadModule } from "react-dom";
import type { Mdbase, MdbaseApplicationConnection, MdbaseClient } from "@mdbase-dev/sdk";
import { ConnectLayout } from "@mdbase-dev/ui/screens";
import { NextWriterRecords } from "../backend/next-records.js";
import { ConnectionNoticeContext, useWriterConnectionNotice } from "./connection-notice.js";
import { NativeWriterView } from "./NativeWriterView.js";
import { WriterCollectionGate, WriterCollectionSwitcher } from "./writer-collections.js";

export type WriterSdk = Mdbase;
export interface WriterNativeScope {
  readonly mdbase: Mdbase;
  readonly connection: MdbaseApplicationConnection;
  readonly records: NextWriterRecords;
  readonly signal: AbortSignal;
}
export interface SdkWriterRootProps {
  sdk: WriterSdk;
  /** Real native domain UI only. Never supply a fake legacy backend/client. */
  renderNative?(scope: WriterNativeScope): ReactNode;
}

/** Writer over the SDK's mdbase entry. The shared collection gate starts it and
 * owns sign-in, choosing, approval, setup and problems; Writer opens only the connection the
 * gate hands over in phase `ready`, and never closes the entry. */
export function SdkWriterRoot({ sdk, renderNative }: SdkWriterRootProps) {
  useLingui();
  const notice = useWriterConnectionNotice(sdk);
  const lastCollection = useRef<string | null>(null);
  useEffect(() => {
    const hints = document.querySelectorAll<HTMLMetaElement>('meta[name="writer-workspace-module"]');
    if (!hints.length || renderNative) return;
    const warmWorkspace = () => {
      if (sdk.getSnapshot().phase.kind === "opening") {
        for (const hint of hints) preloadModule(hint.content);
      }
    };
    warmWorkspace();
    return sdk.subscribe(warmWorkspace);
  }, [sdk, renderNative]);
  return <ConnectionNoticeContext.Provider value={notice}>
    <WriterCollectionGate mdbase={sdk}>
      {connection => <>
        <WriterCollectionSwitcher mdbase={sdk} />
        <NativeScopeView key={`${connection.id}:${connection.generation}`} mdbase={sdk} connection={connection} lastCollection={lastCollection} renderNative={renderNative} />
      </>}
    </WriterCollectionGate>
  </ConnectionNoticeContext.Provider>;
}

/** The SDK keeps the fragment when the user switches collections, so a record link
 * to the previous one would block the next. Keep a link that names the new one. */
function dropOtherRecordLink(collectionId: string) {
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const links = fragment.getAll("record");
  if (!links.length || links.some(link => link.startsWith(`${collectionId}/`))) return;
  fragment.delete("record");
  url.hash = fragment.toString();
  history.replaceState(history.state, "", url);
}

function NativeScopeView({ mdbase, connection, lastCollection, renderNative }: { mdbase: Mdbase; connection: MdbaseApplicationConnection; lastCollection: RefObject<string | null>; renderNative?: SdkWriterRootProps["renderNative"] }) {
  useLingui();
  const [view, setView] = useState<{ client: MdbaseClient; scope: WriterNativeScope } | null>(null);
  // The parent keys by SDK collection ID and generation. A later snapshot may hand
  // back a new facade for the same scope; it must not retire these leases.
  const [original] = useState(connection);
  const client = original.records;
  useEffect(() => {
    // Runs before NativeWriterView mounts and reads the fragment.
    if (lastCollection.current && lastCollection.current !== original.id) dropOtherRecordLink(original.id);
    lastCollection.current = original.id;
    const lifetime = new AbortController();
    const records = new NextWriterRecords(client, lifetime.signal, () => original.isCurrent());
    let active = true;
    queueMicrotask(() => { if (active) setView({ client, scope: { mdbase, connection: original, records, signal: lifetime.signal } }); });
    return () => { active = false; lifetime.abort(); records.dispose(); };
  }, [mdbase, client, original, lastCollection]);
  if (!view || view.client !== client) return <ConnectLayout app="writer" title={t`Opening your collection`}><p role="status"><Trans>Opening Writer…</Trans></p></ConnectLayout>;
  return renderNative ? renderNative(view.scope) : <NativeWriterView scope={view.scope} />;
}
