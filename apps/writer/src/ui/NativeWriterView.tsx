import { Trans } from "@lingui/react/macro";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { useEffect, useState } from "react";
import { ConnectLayout } from "@mdbase-dev/ui/screens";
import type { NativeWriterBackend } from "../backend/native.js";
import { CollectionAccessActions } from "./writer-collections.js";
import type { WriterNativeScope } from "./SdkWriterRoot.js";

type LinkedManuscript = {id: string; path: string};
type ManuscriptList = typeof import("./Manuscripts.js").Manuscripts;

/** Existing Writer UI behind the domain interface, not a legacy client facade. */
export function NativeWriterView({scope}: {scope: WriterNativeScope}) {
  useLingui();
  const [view, setView] = useState<{scope: WriterNativeScope; backend: NativeWriterBackend; Manuscripts: ManuscriptList; linked?: LinkedManuscript} | null>(null);
  const [hash] = useState(location.hash);
  const [failure, setFailure] = useState<"record" | "collection">();
  useEffect(() => {
    let active = true;
    let backend: NativeWriterBackend | undefined;
    void Promise.all([import("../backend/native.js"), import("./Manuscripts.js")]).then(async ([{ NativeWriterBackend }, { Manuscripts }]) => {
      if (!active) return;
      backend = new NativeWriterBackend(scope.connection, {
        collectionName: scope.connection.displayName, signal: scope.signal, records: scope.records,
        authorize: () => scope.mdbase.reauthorize({signal: scope.signal}),
        requestAccess: (request, options) => scope.mdbase.requestAccess(request, options),
      });
      if (!new URLSearchParams(hash.slice(1)).has("record")) {
        setView({scope, backend, Manuscripts});
        return;
      }
      const linked = await resolveManuscript(scope, backend, hash).catch(() => null);
      if (!active || !scope.connection.isCurrent()) return;
      if (!linked) { setFailure("record"); return; }
      setView({scope, backend, Manuscripts, linked});
    }).catch(() => {if (active) setFailure("collection");});
    return () => {active = false; backend?.dispose();};
  }, [scope, hash]);
  if (failure === "record") return <ConnectLayout app="writer" title={t`Couldn’t open this manuscript`}>
    <p role="alert"><Trans>Check your connection and access. The record may have been deleted or may no longer be a manuscript.</Trans></p>
    <button className="mdbase-button" onClick={() => location.reload()}><Trans>Try again</Trans></button>
  </ConnectLayout>;
  if (failure === "collection") return <ConnectLayout app="writer" title={t`Writer could not open this collection`}><p role="alert"><Trans>This collection view could not be opened. Choose another collection from the bar above, or reload to retry.</Trans></p></ConnectLayout>;
  if (!view || view.scope !== scope) return <ConnectLayout app="writer" title={t`Opening Writer`}><p role="status"><Trans>Opening Writer…</Trans></p></ConnectLayout>;
  const { Manuscripts } = view;
  return <Manuscripts backend={view.backend} {...(view.linked ? {linked: view.linked} : {})} accessActions={<CollectionAccessActions mdbase={scope.mdbase} collectionId={scope.connection.id} />} />;
}

/** Connect keeps the collection and record together in the fragment. Selection
 * may change during sign-in. Verify both the identity and the live binding. */
async function resolveManuscript(scope: WriterNativeScope, backend: NativeWriterBackend, hash: string): Promise<LinkedManuscript | null> {
  const refs = new URLSearchParams(hash.slice(1)).getAll("record");
  const parts = refs[0]?.split("/");
  if (refs.length !== 1 || parts?.length !== 2 || parts[0] !== scope.connection.id) return null;
  const id = parts[1]!;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) return null;
  const [record, bindings] = await Promise.all([
    scope.connection.records.find(id, {signal: scope.signal}), backend.manuscriptBindings()
  ]);
  if (record?.id !== id || !bindings.ok || !bindings.value.some(binding => record.types.includes(binding.name))) return null;
  return {id, path: record.path};
}
