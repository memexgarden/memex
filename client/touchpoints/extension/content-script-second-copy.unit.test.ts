// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from "vitest";
import type { SiteShellStartOptions } from "./content-script-site-shell";

const SHELL_FILE = "content-script-chunks/site-shell.js";

/** The code of an extension file, which passes its call to this test. */
const moduleThatCalls = (name: string) =>
  `data:text/javascript,${encodeURIComponent(
    `export const ${name} = (options) => globalThis.testStarts.${name}(options);`,
  )}`;

it("keeps an early key, and leaves the app alone when Chrome adds the script again", async () => {
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL("https://www.youtube.com/watch?v=memex");
  const cleanUp = vi.fn();
  let earlyKeys: string[] = [];
  const startSiteShell = vi.fn(async (options: SiteShellStartOptions) => {
    const keys = options.takeEarlyKeys?.() ?? [];
    earlyKeys = keys.map(({ event }) => event.code);
    Object.assign(globalThis, {
      __memex_cleanup: cleanUp,
      __memex_content_script_running: true,
    });
  });
  const attachInPageUi = vi.fn(async () => {});
  vi.stubGlobal("testStarts", { startSiteShell, attachInPageUi });
  vi.stubGlobal("chrome", {
    runtime: {
      id: "memex",
      getURL: (file: string) =>
        moduleThatCalls(
          file === SHELL_FILE ? "startSiteShell" : "attachInPageUi",
        ),
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, "__memex_cleanup");
    Reflect.deleteProperty(globalThis, "__memex_content_script_running");
  });

  await import("./content-script");
  // The code of the shell still loads.
  expect(startSiteShell).not.toHaveBeenCalled();
  const press = new KeyboardEvent("keydown", { altKey: true, code: "KeyN" });
  // A script cannot send a trusted key.
  Object.defineProperty(press, "isTrusted", { value: true });
  window.dispatchEvent(press);
  await vi.waitFor(() => expect(startSiteShell).toHaveBeenCalledTimes(1));
  const [{ loadFullUi }] = startSiteShell.mock.calls[0];
  expect(earlyKeys).toEqual(["KeyN"]);
  // The code of the full UI loads, and nothing of it starts.
  await expect(loadFullUi()).resolves.toHaveProperty("attachInPageUi");
  expect(attachInPageUi).not.toHaveBeenCalled();

  vi.resetModules();
  await import("./content-script");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(cleanUp).not.toHaveBeenCalled();
  expect(startSiteShell).toHaveBeenCalledTimes(1);
});
