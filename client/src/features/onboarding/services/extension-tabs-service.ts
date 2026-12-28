import { Effect } from "effect";
import type { ExtensionTabsServiceInterface } from "./types";

export class ExtensionTabsService implements ExtensionTabsServiceInterface {
  constructor(
    private readonly deps: {
      webExtAPIs: { tabs: Pick<typeof chrome.tabs, "create" | "update"> };
    },
  ) {}

  navigate({
    tabId,
    url,
  }: Parameters<ExtensionTabsServiceInterface["navigate"]>[0]): Effect.Effect<
    void,
    unknown
  > {
    return Effect.tryPromise({
      try: () => this.deps.webExtAPIs.tabs.update(tabId, { url }),
      catch: (error) => error,
    }).pipe(Effect.asVoid);
  }

  open(url: string): Effect.Effect<void, unknown> {
    return Effect.tryPromise({
      try: () => this.deps.webExtAPIs.tabs.create({ url }),
      catch: (error) => error,
    }).pipe(Effect.asVoid);
  }
}
