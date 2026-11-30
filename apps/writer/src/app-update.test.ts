// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setupAppUpdate } from "./app-update.js";

class Worker extends EventTarget {
  state = "installing";
  become(state: string): void { this.state = state; this.dispatchEvent(new Event("statechange")); }
}
class Registration extends EventTarget {
  installing: Worker | null = null;
  waiting: Worker | null = null;
  update = vi.fn(async () => {});
  /** A newer release starts installing, as a check that finds one does. */
  publish(): Worker {
    const worker = this.installing = new Worker();
    this.dispatchEvent(new Event("updatefound"));
    return worker;
  }
  installed(worker: Worker): void { this.installing = null; this.waiting = worker; worker.become("installed"); }
}
class Shell extends EventTarget {
  controller: Worker | null = null;
  readonly registration = new Registration();
  ready = Promise.resolve(this.registration);
  control(worker: Worker): void { this.controller = worker; this.dispatchEvent(new Event("controllerchange")); }
}

let shell: Shell;
let stop: () => void;
const reload = vi.fn();
const notice = () => document.querySelector(".app-update");
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>(".app-update button")].find((b) => b.textContent === name)!;
/** A page that loaded under `controller`; undefined is a first visit. */
async function start(controller?: Worker, before?: (shell: Shell) => void): Promise<void> {
  shell = new Shell();
  shell.controller = controller ?? null;
  before?.(shell);
  vi.stubGlobal("navigator", { serviceWorker: shell });
  stop = setupAppUpdate("Writer", reload);
  await vi.advanceTimersByTimeAsync(0);
}
const hide = (hidden: boolean) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: hidden ? "hidden" : "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  stop();
  expect(vi.getTimerCount()).toBe(0);
  expect(notice()).toBeNull();
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); document.body.replaceChildren();
  Reflect.deleteProperty(document, "visibilityState");
});

it("says a newer release is ready once it has installed, and reloads when asked", async () => {
  await start(new Worker());
  const release = shell.registration.publish();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(notice()).toBeNull();
  shell.registration.installed(release);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(notice()!.querySelector("[role=status]")!.textContent).toBe("A new version of Writer is ready.");
  expect(notice()!.getAttribute("aria-labelledby")).toBe(notice()!.querySelector("p")!.id);
  button("Reload").click();
  expect(reload).toHaveBeenCalledOnce();
  // Writer may ask about unsaved work, and the reader may stay.
  expect(notice()).not.toBeNull();
});

it("stays quiet while the first release installs and takes over", async () => {
  await start();
  const first = shell.registration.publish();
  shell.registration.installed(first);
  shell.registration.waiting = null;
  first.become("activated");
  shell.control(first);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(notice()).toBeNull();
});

it("says so when another tab has moved to a newer release", async () => {
  await start(new Worker());
  shell.control(new Worker());
  await vi.advanceTimersByTimeAsync(2_000);
  expect(notice()).not.toBeNull();
});

it("leaves a release that was waiting at page start to the shell's own reload", async () => {
  const waiting = new Worker();
  waiting.state = "installed";
  await start(new Worker(), (shell) => { shell.registration.waiting = waiting; });
  expect(notice()).toBeNull();
  // The registration script reloads here; a page that somehow stays is told.
  await vi.advanceTimersByTimeAsync(2_000);
  expect(notice()).not.toBeNull();
});

it("can be put off until a still newer release arrives", async () => {
  await start(new Worker());
  const release = shell.registration.publish();
  shell.registration.installed(release);
  await vi.advanceTimersByTimeAsync(2_000);
  button("Not now").click();
  expect(notice()).toBeNull();
  // Another tab moving onto the release already put off is not news.
  shell.control(release);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(notice()).toBeNull();
  shell.registration.installed(shell.registration.publish());
  await vi.advanceTimersByTimeAsync(2_000);
  expect(notice()).not.toBeNull();
});

it("asks for a newer release hourly while visible, and on return after a quarter of an hour", async () => {
  await start(new Worker());
  const { update } = shell.registration;
  window.dispatchEvent(new Event("focus"));
  expect(update).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(update).toHaveBeenCalledTimes(1);
  hide(true);
  await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
  expect(update).toHaveBeenCalledTimes(1);
  hide(false);
  expect(update).toHaveBeenCalledTimes(2);
  hide(true); hide(false);
  window.dispatchEvent(new Event("focus"));
  expect(update).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
  window.dispatchEvent(new Event("focus"));
  expect(update).toHaveBeenCalledTimes(3);
});

it("asks again as soon as the connection returns after a check that failed", async () => {
  await start(new Worker());
  const { update } = shell.registration;
  update.mockRejectedValueOnce(new TypeError("offline"));
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(update).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("online"));
  expect(update).toHaveBeenCalledTimes(2);
});

it("does nothing where there is no shell worker", () => {
  shell = new Shell();
  vi.stubGlobal("navigator", {});
  stop = setupAppUpdate("Writer", reload);
  expect(vi.getTimerCount()).toBe(0);
});
