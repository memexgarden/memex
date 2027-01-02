import { Effect } from "effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import type { MarketingImage, MarketingImageServiceInterface } from "../types";

export class FetchMarketingImageService implements MarketingImageServiceInterface {
  constructor(private readonly deps: { fetch: typeof globalThis.fetch }) {}

  fetchImage(url: string): Effect.Effect<MarketingImage, unknown> {
    return Effect.gen({ self: this }, function* () {
      const signal = yield* Effect.abortSignal;
      const response = yield* cacheRead(() => this.deps.fetch(url, { signal }));
      if (!response.ok) {
        return yield* Effect.fail(
          new Error(`Unable to fetch marketing image: ${response.status}`),
        );
      }

      const mimeType =
        response.headers.get("content-type")?.split(";")[0] ??
        "application/octet-stream";
      if (!mimeType.startsWith("image/")) {
        return yield* Effect.fail(
          new Error(`Unsupported marketing image MIME type: ${mimeType}`),
        );
      }

      const bytes = yield* cacheRead(() => response.arrayBuffer());
      return { bytes, mimeType };
    }).pipe(Effect.scoped);
  }
}
