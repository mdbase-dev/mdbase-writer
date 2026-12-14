import { Trans } from "@lingui/react/macro";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
// Manuscript navigation/workspace shared by real and sample SDK collections. This reads only the app's manuscript route; SDK owns collection URL.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Dialog } from "@mdbase-dev/ui/dialog";
import type { WriterBackend } from "../backend/types.js";
import { useWriterFeedbackContext } from "../FeedbackRoot.js";
import { downloadLocalDrafts } from "./download-local-drafts.js";
import { ManuscriptWorkspace } from "../workspace/workspace.js";
import { Home } from "./Home.js";
import { WorkspaceView } from "./WorkspaceView.js";
import { localNamespace, recentManuscripts, recordOpened } from "./recent.js";

const noSubscription = () => () => {};
const noSnapshot = () => null;

type ManuscriptRoute = {path: string | null; id?: string};
function useManuscriptParam(linked: ManuscriptRoute | undefined, mayLeave: () => Promise<boolean>): [ManuscriptRoute, (path: string | null, force?: boolean) => void] {
  const [value, setValue] = useState<ManuscriptRoute>(() => linked ?? {path: new URL(location.href).searchParams.get("manuscript")});
  const guard = useRef(mayLeave);
  useLayoutEffect(() => {guard.current = mayLeave;}, [mayLeave]);
  const index = useRef(Number(history.state?.writerIndex ?? 0));
  const restoring = useRef(false); const navigating = useRef(false);
  const caller = useRef<AbortController | null>(null);
  useEffect(() => {
    const scope = new AbortController(); caller.current = scope;
    history.replaceState({...history.state, writerIndex: index.current}, "");
    const onPop = () => {
      const nextIndex = Number(history.state?.writerIndex ?? 0);
      if (restoring.current) {restoring.current = false; return;}
      const nextPath = new URL(location.href).searchParams.get("manuscript");
      void guard.current().then(allowed => {
        if (scope.signal.aborted) return;
        if (allowed) {index.current = nextIndex; setValue({path: nextPath});}
        else {const delta = index.current - nextIndex; if (delta) {restoring.current = true; history.go(delta);}}
      });
    };
    window.addEventListener("popstate", onPop);
    return () => {scope.abort(); window.removeEventListener("popstate", onPop);};
  }, []);
  const set = (path: string | null, force = false) => {
    const scope = caller.current;
    if (!scope || scope.signal.aborted || navigating.current) return;
    navigating.current = true;
    void (force ? Promise.resolve(true) : guard.current()).then(allowed => {
      if (!allowed || scope.signal.aborted) return;
      const url = new URL(location.href);
      if (path) url.searchParams.set("manuscript", path); else url.searchParams.delete("manuscript");
      // Closing a linked manuscript consumes the fragment. Never put the
      // resolved path in a query string or reopen it in another collection.
      if (value.id) {
        url.hash = "";
        history.replaceState(history.state, "", url);
      } else history.pushState({...history.state, writerIndex: ++index.current}, "", url);
      setValue({path});
    }).finally(() => {navigating.current = false;});
  };
  return [value, set];
}
export function Manuscripts({backend, collectionPicker, accessActions, linked}: {backend: WriterBackend; linked?: {id: string; path: string}; collectionPicker?: ReactNode; accessActions?: ReactNode}) {
  useLingui();
  const currentWorkspace = useRef<ManuscriptWorkspace | null>(null);
  const [navigation, setNavigation] = useState<{message: string; finish(allowed: boolean): void} | null>(null);
  const [{path, id}, setPath] = useManuscriptParam(linked, async () => {
    const workspace = currentWorkspace.current;
    if (!workspace || !workspace.hasUnsavedChanges()) return true;
    const saved = await workspace.retrySave(); if (saved.ok) return true;
    return new Promise<boolean>(finish => setNavigation({message: saved.message, finish}));
  });
  const [view, setView] = useState<{backend: WriterBackend; workspace: ManuscriptWorkspace | null} | null>(null);
  const lastPath = useRef<string | null>(path);
  const [createOnHome, setCreateOnHome] = useState(false);
  useEffect(() => { if (path) lastPath.current = path; }, [path]);
  useEffect(() => {
    const owned = path ? new ManuscriptWorkspace(backend, path, id) : null;
    let active = true;
    queueMicrotask(() => {if (active) setView({backend, workspace: owned});});
    return () => {active = false; if (owned) void owned.dispose();};
  }, [backend, path, id]);
  const current = view?.backend === backend && view.workspace?.main === path ? view.workspace : null;
  const [presented, setPresented] = useState<ManuscriptWorkspace | null>(null);
  // Home only needs snapshots while it hands this manuscript to the editor.
  const opening = presented === current ? null : current;
  const snapshot = useSyncExternalStore(opening?.subscribe ?? noSubscription, opening?.getSnapshot ?? noSnapshot);
  useEffect(() => {
    if (!current) return;
    const deadline = setTimeout(() => setPresented(current), 400);
    return () => clearTimeout(deadline);
  }, [current]);
  const preparing = snapshot?.phase === "loading" || snapshot?.phase === "ready" && snapshot.indexLoad.phase === "ready" && current?.readingOrder().some(record => !snapshot.records.has(record) && !snapshot.recordProblems.has(record));
  if (current && presented !== current && !preparing) setPresented(current);
  useWriterFeedbackContext(path ? "manuscript" : "manuscripts", backend.collectionName);
  useLayoutEffect(() => {currentWorkspace.current = current;}, [current]);
  useEffect(() => {
    const target = window as unknown as {writer?: unknown};
    const owner = {backend, workspace: current}; target.writer = owner;
    return () => {if (target.writer === owner) delete target.writer;};
  }, [backend, current]);
  const since = useMemo(() => path ? recentManuscripts(localNamespace(backend)).find(entry => entry.path === path)?.at : undefined, [backend, path]);
  useEffect(() => {if (path) recordOpened(localNamespace(backend), path);}, [backend, path]);
  if (!path || !current || presented !== current) return <Home backend={backend} onOpen={path => { setCreateOnHome(false); setPath(path); }} collectionPicker={collectionPicker} accessActions={accessActions} returnPath={lastPath.current} opening={Boolean(path)} initialCreate={createOnHome} />;
  return <>
    <div className="pwa-install-slot" />
    <WorkspaceView key={current.main} workspace={current} since={since} onClose={(force, create = false) => { setCreateOnHome(create); setPath(null, force); }} />
    <Dialog open={Boolean(navigation)} onClose={() => {navigation?.finish(false); setNavigation(null);}} title={t`Review local drafts`}>
      <p className="problem">{navigation?.message}</p><p><Trans>Download a local copy before leaving if saving cannot be completed.</Trans></p>
      <div className="compare-actions">
        <button type="button" className="mdbase-button" onClick={() => downloadLocalDrafts(current)}><Trans>Download local drafts</Trans></button>
        <button type="button" className="mdbase-button is-primary" onClick={() => {navigation?.finish(false); setNavigation(null);}}><Trans>Keep writing</Trans></button>
        <button type="button" className="mdbase-button" onClick={() => {navigation?.finish(true); setNavigation(null);}}><Trans>Leave without saving</Trans></button>
      </div>
    </Dialog>
  </>;
}
