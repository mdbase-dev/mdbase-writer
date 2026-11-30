# Offline app shell

The production build uses `@mdbase-dev/sdk/offline-shell/build` to precache the
public app shell, scripts, lazy chunks, fonts and packaged WASM as one release.
A previously opened app can reload its shell without connectivity. This does
not grant collection access or make uncached files and remote services available
offline; collection recovery and sync remain the SDK's responsibility.

Updates do not reload open tabs. An incomplete deployment does not replace the
last successfully cached release. Shell caching never stores authentication or
collection API responses.

## Telling an open tab about a new release

The shell worker moves a page to a newer release only when the page starts, and
a browser looks for a newer worker only when a page loads. A tab left open would
never hear of one, so `src/app-update.ts` asks for it: an hour after the last
check while the tab is visible, and when the tab is returned to after a quarter
of an hour or more. When a newer release has finished installing, or another tab
has already moved the origin onto it, a small notice offers **Reload**. It never
reloads by itself. Reloading is all it does: the SDK's registration script then
moves the fresh page onto the new release, so the first load after the click
reloads once more. **Not now** puts the notice away until a still newer release
arrives. The consent popup, which closes itself, is the one page that does not
watch.

`pnpm --filter @mdbase-writer/app test:browser:update` runs this in Chromium
against a production build (`pnpm build:production` first) and a second release
made from it. The lab and staging SDK originals may carry an older shell worker,
so only the production build is tested.
