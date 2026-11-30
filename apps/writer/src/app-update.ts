import { t } from "@lingui/core/macro";

// The shared shell worker (@mdbase-dev/sdk/offline-shell) keeps a page on the
// release it loaded with and moves to a newer one only when a page starts. The
// browser in turn looks for a newer release only when a page loads, so a tab
// left open never hears of one. This asks while the tab is in use and says so
// when one is ready. Reloading is all the notice does: the shell's own
// registration script then moves the fresh page onto the new release.

/** How often an open, visible tab asks whether a newer release was published. */
const CHECK_EVERY = 60 * 60 * 1000;
/** The least time between two such questions, however often the tab is returned to. */
const CHECK_GAP = 15 * 60 * 1000;
/** A page that starts with a release waiting reloads itself straight away;
 * waiting this long keeps the notice from flashing up just before it does. */
const SETTLE = 2_000;

export function setupAppUpdate(appName: string, reload: () => void = () => location.reload()): () => void {
  const shell = "serviceWorker" in navigator ? navigator.serviceWorker : undefined;
  if (!shell) return () => {};
  const cleanups: (() => void)[] = [];
  const listen = (target: EventTarget, type: string, listener: () => void): void => {
    target.addEventListener(type, listener);
    cleanups.push(() => target.removeEventListener(type, listener));
  };
  let disposed = false;
  let notice: HTMLElement | null = null;
  let settling: number | undefined;
  /** The newest release this page is known to be behind, and the one the reader put off. */
  let newer: ServiceWorker | null = null;
  let putOff: ServiceWorker | null = null;

  const remove = (): void => {
    notice?.remove();
    notice = null;
  };
  const show = (): void => {
    settling = undefined;
    if (disposed || notice || !newer || newer === putOff) return;
    notice = document.createElement("section");
    notice.className = "app-update";
    const message = document.createElement("p");
    message.id = "app-update-message";
    message.setAttribute("role", "status");
    message.textContent = t`A new version of ${appName} is ready.`;
    notice.setAttribute("aria-labelledby", message.id);
    const now = document.createElement("button");
    now.type = "button";
    now.className = "text-button";
    now.textContent = t`Reload`;
    // Writer asks before unsaved work is left, and the notice stays if the reader then stays.
    now.addEventListener("click", () => reload());
    const later = document.createElement("button");
    later.type = "button";
    later.className = "text-button is-quiet";
    later.textContent = t`Not now`;
    later.addEventListener("click", () => {
      putOff = newer;
      remove();
    });
    notice.append(message, now, later);
    document.body.append(notice);
  };
  const found = (release: ServiceWorker | null): void => {
    if (!release) return;
    newer = release;
    if (settling === undefined) settling = window.setTimeout(show, SETTLE);
  };

  // Another tab moved this origin to a newer release: this page is still the older one.
  let controller = shell.controller;
  listen(shell, "controllerchange", () => {
    const first = controller === null;
    controller = shell.controller;
    if (!first) found(controller);
  });

  void shell.ready.then((registration) => {
    if (disposed) return;
    // A release that finishes installing while a page is controlled is a newer
    // one; with no controller it is the first install, which takes over quietly.
    const track = (worker: ServiceWorker | null): void => {
      if (!worker) return;
      listen(worker, "statechange", () => {
        if (worker.state === "installed" && shell.controller) found(worker);
      });
    };
    listen(registration, "updatefound", () => track(registration.installing));
    track(registration.installing);
    if (registration.waiting && shell.controller) found(registration.waiting);

    // The page load itself was a check.
    let checked = Date.now();
    const check = (): void => {
      if (document.visibilityState !== "visible" || Date.now() - checked < CHECK_GAP) return;
      checked = Date.now();
      // Offline, or the host is mid-deploy: ask again the next time there is a reason to.
      registration.update().catch(() => { checked = 0; });
    };
    listen(document, "visibilitychange", check);
    listen(window, "focus", check);
    listen(window, "online", check);
    const timer = window.setInterval(check, CHECK_EVERY);
    cleanups.push(() => window.clearInterval(timer));
  }).catch(() => { /* No shell worker: nothing to watch. */ });

  return () => {
    disposed = true;
    window.clearTimeout(settling);
    for (const cleanup of cleanups.splice(0)) cleanup();
    remove();
  };
}
