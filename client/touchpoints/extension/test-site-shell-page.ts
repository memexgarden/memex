import { expect, onTestFinished, vi } from "vitest";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { InPageStandbyHandoff } from "@/features/in-page-ui/types";
import type {
  FullUiModule,
  SiteShellAttachment,
} from "@/features/in-page-ui/ui/site-shell/types";
import { setupStandbyPage } from "@/features/in-page-ui/ui/standby/test-standby-page";
import { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import { createRpcServer } from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { loadSiteButtonsStage } from "./content-script-site-buttons";
import { startSiteShell } from "./content-script-site-shell";
import { startInPageStandby } from "./content-script-standby";

export const SHELL_HOST = "#memex-in-page-ui-host";

/** What the code of the app reads as a global of the page. */
export function stubPageGlobals(): void {
  for (const name of [
    "Document",
    "DocumentFragment",
    "Element",
    "HTMLButtonElement",
    "HTMLIFrameElement",
    "ShadowRoot",
    "SVGElement",
    "customElements",
    "getComputedStyle",
    "navigator",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "ResizeObserver",
    "PointerEvent",
    "FocusEvent",
  ] as const) {
    const value = (window as unknown as Record<string, unknown>)[name];
    vi.stubGlobal(
      name,
      typeof value === "function" && !/^[A-Z]/.test(name)
        ? value.bind(window)
        : value,
    );
  }
}

/** The background answers the calls of the page. */
export function serveBackground(
  app: Awaited<ReturnType<typeof setupStandbyPage>>,
): void {
  // Reddit waits for its own elements, in a tab that the fake Chrome has not.
  vi.spyOn(
    app.modules.webExtension.remoteInterface,
    "notifyWhenCustomElementDefined",
  ).mockResolvedValue(undefined);
  const background = new WebExtensionRpcTransport({});
  const stopServer = createRpcServer(background, {
    ...app.modules,
    inPageStandby: app.inPageStandby,
  });
  onTestFinished(() => {
    stopServer();
    background.destroy();
  });
}

/** The entry on a page, with the real background behind a fake Chrome. */
export async function setupShellPage({
  replay,
  whileLoading,
  url = "https://arxiv.org/list/cs/new",
  html = "",
  prepare,
  attachInPageUi,
}: {
  /** Brings what waited in the standby to the shell. */
  replay?: (events: EventEmitter<ExtUIEvent>) => void;
  /** Starts the shell from the real standby, and runs while its code loads. */
  whileLoading?: () => void;
  url?: string;
  /** What the site shows. */
  html?: string;
  /** Runs before the shell starts. */
  prepare?: (
    app: Awaited<ReturnType<typeof setupStandbyPage>>,
  ) => Promise<void>;
  /** Without it, the full UI waits for the test. */
  attachInPageUi?: FullUiModule["attachInPageUi"];
} = {}) {
  const app = await setupStandbyPage();
  app.remove();
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);
  stubPageGlobals();
  document.body.insertAdjacentHTML("beforeend", html);
  await prepare?.(app);
  serveBackground(app);

  const attachments: {
    attachment: SiteShellAttachment;
    finish(): void;
    fail(error: Error): void;
  }[] = [];
  const pendingAttachments: Promise<unknown>[] = [];
  const pendingCleanups = new Set<Promise<void>>();
  const wrapAttachment = (
    attachment: SiteShellAttachment,
  ): SiteShellAttachment => ({
    ...attachment,
    addCleanup: (cleanup) => {
      const done = Promise.withResolvers<void>();
      pendingCleanups.add(done.promise);
      attachment.addCleanup(async () => {
        try {
          await cleanup();
        } finally {
          done.resolve();
        }
      });
    },
  });
  const loadFullUi = vi.fn(async () => ({
    attachInPageUi: attachInPageUi
      ? (attachment: SiteShellAttachment) => {
          const result = attachInPageUi(wrapAttachment(attachment));
          pendingAttachments.push(result);
          return result;
        }
      : (attachment: SiteShellAttachment) =>
          new Promise<void>((finish, fail) => {
            attachments.push({
              attachment: wrapAttachment(attachment),
              finish,
              fail,
            });
          }),
  }));
  const onBlockedAddress = vi.fn();
  // The fake Chrome is that of the background too, so it would give the page
  // its own calls. Chrome gives a page only the calls of the background.
  const pageCalls = { addListener: vi.fn(), removeListener: vi.fn() };
  const handleToolbarReady = vi.fn();
  const handleUiReady = vi.fn(replay);
  const standby = {
    runtimeEvents: { onConnect: pageCalls, onMessage: app.runtime.onMessage },
    takePageStatus: async () => undefined,
    handleToolbarReady,
    handleUiReady,
  } as unknown as InPageStandbyHandoff;
  const start = (handoff: InPageStandbyHandoff) =>
    startSiteShell({
      standby: handoff,
      takeEarlyKeys: handoff.takeEarlyKeys,
      loadFullUi,
      onBlockedAddress,
    });
  const startFromStandby = (loadCode: () => void) =>
    new Promise<Awaited<ReturnType<typeof start>>>((resolve, reject) => {
      const log = vi.fn();
      const remove = startInPageStandby({
        logger: { debug: log, info: log, warn: log, error: log },
        startUi: async () => reject(new Error("The full UI started first")),
        startSiteShell: async (handoff) => {
          loadCode();
          const { runtimeEvents } = standby;
          resolve(await start({ ...handoff, runtimeEvents }));
        },
        importToolbar: () => import("./content-script-toolbar"),
        loadSiteButtons: (loadApp) =>
          loadSiteButtonsStage({ loadApp, reportError: log }),
        onBlockedAddress: log,
        onResumed: log,
        onRemoved: log,
      });
      onTestFinished(remove);
    });
  const handle = whileLoading
    ? await startFromStandby(whileLoading)
    : await start(standby);
  onTestFinished(async () => {
    handle.dispose();
    await Promise.allSettled(pendingAttachments);
    while (pendingCleanups.size > 0) {
      const batch = [...pendingCleanups];
      pendingCleanups.clear();
      await Promise.all(batch);
    }
    // React flushes passive unmount effects in scheduler setImmediate turns and
    // reads window.event there, so drain those turns before window is removed.
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    // A call that still runs would fail when the background goes.
    await vi.waitFor(() =>
      expect(app.connections.every((each) => each.isClosed())).toBe(true),
    );
  });
  await vi.waitFor(() =>
    expect(document.querySelector(SHELL_HOST)?.shadowRoot).toBeTruthy(),
  );
  return {
    ...app,
    handle,
    handleUiReady,
    loadFullUi,
    attachments,
    onBlockedAddress,
    countHosts: () => document.querySelectorAll(SHELL_HOST).length,
    findTrigger: () =>
      vi.waitFor(
        () => {
          const trigger = document
            .querySelector(SHELL_HOST)
            ?.shadowRoot?.querySelector("[data-memex-shell-trigger] button");
          if (!trigger) throw new Error("The shell shows no corner button");
          return trigger as HTMLElement;
        },
        { timeout: 10_000 },
      ),
  };
}
