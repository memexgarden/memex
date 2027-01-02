import { Effect } from "effect";
import type { WebExtensionNavigationServiceInterface } from "../types";

export class WebExtensionNavigationService implements WebExtensionNavigationServiceInterface {
  constructor(
    private readonly deps: {
      runtime: Pick<typeof chrome.runtime, "getURL">;
      tabs: Pick<typeof chrome.tabs, "create">;
      windows: Pick<typeof chrome.windows, "create">;
    },
  ) {}

  getRuntimeUrl(path: string): string {
    return this.deps.runtime.getURL(path);
  }

  async openTab(url: string): Promise<void> {
    await this.deps.tabs.create({ url });
  }

  openPopup(
    url: string,
    options: { width: number; height: number },
  ): Effect.Effect<void, unknown> {
    return Effect.tryPromise({
      try: () =>
        this.deps.windows.create({
          url,
          type: "popup",
          width: options.width,
          height: options.height,
          focused: true,
        }),
      catch: (error) => error,
    }).pipe(Effect.asVoid);
  }
}
