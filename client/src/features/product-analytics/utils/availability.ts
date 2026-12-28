import {
  getMeasuredServer,
  type MeasuredServer,
} from "@app/common/features/product-analytics/types";

/**
 * The server whose use this copy of Memex may measure. Null in the Obsidian
 * plugin, because the rules of its directory forbid it, and for a Memex page
 * inside another page.
 */
export function getMeasuredServerHere({
  runtimeConfig,
  isObsidian,
  page,
}: {
  runtimeConfig: Parameters<typeof getMeasuredServer>[0];
  isObsidian: boolean;
  /** Null in the service worker of the extension. */
  page: Pick<Window, "location" | "self" | "top"> | null;
}): MeasuredServer | null {
  if (isObsidian) return null;
  const isOwnPage =
    !page ||
    (page.location.origin === runtimeConfig.publicOrigin &&
      page.top === page.self);
  return isOwnPage ? getMeasuredServer(runtimeConfig) : null;
}
