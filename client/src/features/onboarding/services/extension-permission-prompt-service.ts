import { Effect } from "effect";
import type { ExtensionPermissionPromptServiceInterface } from "./types";

const call = <A>(work: () => Promise<A>): Effect.Effect<A, unknown> =>
  Effect.tryPromise({ try: work, catch: (error) => error });

export class ExtensionPermissionPromptService implements ExtensionPermissionPromptServiceInterface {
  constructor(
    private readonly deps: {
      webExtAPIs: Pick<
        typeof chrome,
        "permissions" | "scripting" | "tabs" | "windows"
      >;
      window: Pick<Window, "close">;
    },
  ) {}

  requestPermissions(origins: string[]): Effect.Effect<boolean, unknown> {
    return call(() =>
      this.deps.webExtAPIs.permissions.request({
        origins,
        permissions: ["scripting"],
      }),
    );
  }

  injectContentScript(
    requestedTabId: number | null,
  ): Effect.Effect<void, unknown> {
    const { scripting, tabs, windows } = this.deps.webExtAPIs;
    return Effect.gen(function* () {
      let tabId = requestedTabId ?? undefined;
      if (!tabId) {
        const activeTabs = yield* call(() => tabs.query({ active: true }));
        const promptWindow = yield* call(() => windows.getCurrent());
        tabId = activeTabs.find(
          ({ windowId }) => windowId !== promptWindow.id,
        )?.id;
      }
      if (!tabId) return;
      const target = { tabId };
      yield* call(() =>
        scripting.executeScript({ target, files: ["content-script.js"] }),
      );
    });
  }

  closeWindow(): void {
    this.deps.window.close();
  }
}
