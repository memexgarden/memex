import { detectContentType } from "@app/common/features/core/utils/url-utils/detect-content-type";

export function getSaveContentUrls(payload: unknown) {
  const record = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const items = Array.isArray(record(payload).items)
    ? (record(payload).items as unknown[])
    : [payload];
  let hasLocalItems = false;
  const urls = items.flatMap((item) => {
    const entry = record(item);
    const url = record(entry.data).url;
    if (typeof url !== "string" || !url.trim()) {
      // Sync items can carry just an external ID and the prefetched post.
      hasLocalItems = true;
      return [];
    }
    if (
      entry.prefetchedXPost ||
      entry.prefetchedXProfile ||
      entry.provider === "rapidapi"
    ) {
      const type = detectContentType(url.trim());
      if (type === "twitter" || type === "twitterProfile") {
        hasLocalItems = true;
        return [];
      }
    }
    return [url.trim()];
  });
  return { urls, hasLocalItems };
}
