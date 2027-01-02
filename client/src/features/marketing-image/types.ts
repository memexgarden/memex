import type { Effect } from "effect";

export interface MarketingImage {
  bytes: ArrayBuffer;
  mimeType: string;
}

export interface MarketingImageServiceInterface {
  fetchImage(url: string): Effect.Effect<MarketingImage, unknown>;
}
