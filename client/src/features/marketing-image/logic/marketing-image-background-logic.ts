import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { arrayBufferToBase64 } from "@app/common/features/core/utils/blob-utils";
import { runCacheRead } from "@/features/core/utils/cache-read";
import type { MarketingImageServiceInterface } from "../types";

interface MarketingImageBackgroundLogicDeps {
  images: MarketingImageServiceInterface;
}

const isWebsitePublicImagePath = (pathname: string): boolean =>
  pathname.startsWith("/public/files/images/") ||
  pathname.startsWith("/files/images/") ||
  pathname.startsWith("/images/");

function getWebsiteImageUrl(params: { url: string; websiteUrl: string }) {
  const websiteUrl = new URL(params.websiteUrl);
  const url = new URL(params.url, websiteUrl);
  if (
    url.origin !== websiteUrl.origin ||
    !isWebsitePublicImagePath(url.pathname)
  ) {
    throw new Error("Unsupported marketing image URL");
  }
  return url.href;
}

export class MarketingImageBackgroundLogic extends Logic<
  MarketingImageBackgroundLogicDeps,
  Record<string, never>
> {
  constructor(deps: MarketingImageBackgroundLogicDeps) {
    super({ deps, initialState: {} });
  }

  fetchImage(
    params: { url: string; websiteUrl: string },
    options?: { signal?: AbortSignal },
  ): Promise<{ bytesBase64: string; mimeType: string }> {
    const { images } = this.deps;
    return runCacheRead(
      Effect.try({
        try: () => images.fetchImage(getWebsiteImageUrl(params)),
        catch: (error) => error,
      }).pipe(
        Effect.flatten,
        Effect.map(({ bytes, mimeType }) => ({
          bytesBase64: arrayBufferToBase64(bytes),
          mimeType,
        })),
      ),
      options?.signal,
    );
  }
}
