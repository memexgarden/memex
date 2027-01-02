import { Effect } from "effect";
import { attempt } from "../utils/attempt";
import type { ExtensionConnectWindowServiceInterface } from "../utils/extension-pairing-helpers";

export class ExtensionConnectWindowService implements ExtensionConnectWindowServiceInterface {
  constructor(
    private readonly deps: {
      webExtAPIs: Pick<typeof chrome, "permissions" | "tabs" | "windows">;
    },
  ) {}

  showConnectPrompt(
    url: string,
    currentWindowId?: number,
  ): Effect.Effect<number | undefined, unknown> {
    const { tabs, windows } = this.deps.webExtAPIs;
    return Effect.gen(function* () {
      // The prompt stays open when Chrome restarts the worker.
      const windowId =
        currentWindowId ??
        (yield* attempt(() => tabs.query({ url })))[0]?.windowId;
      if (windowId === undefined) {
        const prompt = yield* attempt(() =>
          windows.create({
            url,
            type: "popup",
            width: 460,
            height: 560,
            focused: true,
          }),
        );
        return prompt?.id;
      }
      yield* attempt(() => windows.update(windowId, { focused: true }));
      return windowId;
    });
  }

  hasOriginPermissions(origins: string[]): Effect.Effect<boolean, unknown> {
    return attempt(() =>
      this.deps.webExtAPIs.permissions.contains({ origins }),
    );
  }

  openTab(url: string): Effect.Effect<void, unknown> {
    return attempt(() => this.deps.webExtAPIs.tabs.create({ url })).pipe(
      Effect.asVoid,
    );
  }
}
