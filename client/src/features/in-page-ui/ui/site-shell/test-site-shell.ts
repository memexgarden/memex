import { Effect } from "effect";
import { onTestFinished, vi } from "vitest";
import { createSettingsGlobalPlugin } from "@/features/app-runtime/ui/create-settings-global-plugin";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { ClientRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { setupStandbyBackground } from "../../utils/test-standby-background";
import { createSiteShellGlobalAdapter } from "./site-shell-global-adapter";
import { SiteShellLogic } from "./site-shell-logic";
import { createSiteShellServices } from "./site-shell-services";
import {
  connectSiteLogics,
  createSiteShellSiteLogics,
} from "./site-shell-site-logics";
import type { SiteShellBackground } from "./types";

export const POST_URL = "https://www.reddit.com/r/memex/comments/abc123/post/";

/**
 * The Logic of the shell on the real background modules, their Storage and the
 * test database, with the real logic of the open site. The site gets no answer.
 */
export async function setupSiteShell({
  url = POST_URL,
  prepare,
}: {
  url?: string;
  /** Runs before the shell starts. */
  prepare?: (
    app: Awaited<ReturnType<typeof setupStandbyBackground>>,
  ) => unknown;
} = {}) {
  const app = await setupStandbyBackground();
  const page = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  page.happyDOM.setURL(url);
  vi.stubGlobal("Element", window.Element);
  vi.stubGlobal("HTMLElement", window.HTMLElement);
  vi.stubGlobal("MutationObserver", window.MutationObserver);
  vi.stubGlobal("navigator", window.navigator);
  await prepare?.(app);

  const bgModules = {
    ...app.modules,
    inPageStandby: app.standby,
  } as unknown as SiteShellBackground;
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const services = createSiteShellServices({
    bgModules,
    keyboardShortcuts: undefined,
    logger: logger as never,
    runtimeConfig: {} as ClientRuntimeConfig,
  });
  const askedOfSite: string[] = [];
  vi.stubGlobal("fetch", (address: string) => {
    askedOfSite.push(address);
    return new Promise(() => {});
  });
  const reported: { context?: string; error: unknown }[] = [];
  app.modules.errorHandling.events.listen((event) => {
    if (event.type !== "captureError") return;
    reported.push({ context: event.options?.context, error: event.error });
  });
  const requests: ExtUIEvent[] = [];
  const carried: ExtUIEvent[] = [];
  const saveEvents: ExtUIEvent[] = [];
  const onPageNeedsFullRuntime = vi.fn();
  const onPageSettings = vi.fn();
  const removal = new AbortController();
  const logic = new SiteShellLogic({
    bgModules,
    services,
    ...createSiteShellSiteLogics({ bgModules, services }),
    connectSiteLogics: (shell) =>
      Effect.sync(() => {
        const { globalLogic } = createSiteShellGlobalAdapter(shell);
        connectSiteLogics({ globalLogic, services, signal: removal.signal });
      }),
    createSettingsPlugin: (getHost) =>
      createSettingsGlobalPlugin({ deps: { bgModules, services }, getHost }),
    themePreference: "light",
    getThemeTarget: () => null,
    onFullRuntimeEvent: (event) => void requests.push(event),
    onCarriedEvent: (event) => void carried.push(event),
    onSaveEvent: (event) => void saveEvents.push(event),
    onPageNeedsFullRuntime,
    onPageSettings,
  });
  onTestFinished(() => {
    removal.abort();
    return logic.cleanup();
  });
  await logic.initialize();
  return {
    ...app,
    carried,
    logic,
    onPageNeedsFullRuntime,
    onPageSettings,
    reported,
    requests,
    saveEvents,
    askedOfSite,
    /** The person saves a post with the button of Reddit. */
    bookmarkPost: () => {
      document.body.innerHTML = `
        <article data-testid="reddit-post">
          <a href="${POST_URL}">Post</a>
          <button data-testid="reddit-bookmark-button">Save</button>
        </article>`;
      document.querySelector("button")?.click();
    },
    /** The shell knows whether the open page is saved. */
    waitForPage: () =>
      vi.waitFor(() => {
        if (logic.state.csLoadState !== "success") {
          throw new Error(`The page is ${logic.state.csLoadState}`);
        }
      }),
  };
}
