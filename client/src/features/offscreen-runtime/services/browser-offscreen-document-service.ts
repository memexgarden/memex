import { Effect } from "effect";
import type { OffscreenDocumentServiceInterface } from "../types";

export class BrowserOffscreenDocumentService implements OffscreenDocumentServiceInterface {
  constructor(
    private readonly deps: {
      browser: Pick<typeof chrome, "runtime" | "offscreen">;
    },
  ) {}

  isSupported(): boolean {
    return Boolean(this.deps.browser.offscreen);
  }

  getRuntimeUrl(path: string): string {
    return this.deps.browser.runtime.getURL(path);
  }

  async getOffscreenDocumentUrls(): Promise<string[]> {
    const clientsApi = (globalThis as typeof globalThis & { clients?: Clients })
      .clients;
    if (!clientsApi) {
      return [];
    }
    const extensionOrigin = this.getRuntimeUrl("").replace(/\/$/, "");
    return (await clientsApi.matchAll())
      .filter((client) =>
        client.url.startsWith(`${extensionOrigin}/offscreen-`),
      )
      .map((client) => client.url);
  }

  createDocument(path: string): Effect.Effect<void, unknown> {
    return Effect.tryPromise({
      try: () =>
        this.deps.browser.offscreen.createDocument({
          url: path,
          reasons: ["DOM_PARSER", "DOM_SCRAPING"],
          justification: "Render formulas in the DOM",
        }),
      catch: (error) => error,
    });
  }
}
