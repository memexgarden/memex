import { Effect } from "effect";
import type { PdfContentEntity } from "@app/common/features/page-interactions/types";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { mapPdfContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import type { PageInteractionsBackgroundRemoteInterface } from "@/features/page-interactions/logic/types";
import { cacheRead } from "@/features/core/utils/cache-read";

type Library = Pick<
  PageInteractionsBackgroundRemoteInterface,
  "getContentEntities" | "getContentInfoByExternalId"
>;

/** A URL identifies a remote PDF when a plain HTTP viewer cannot hash its bytes. */
export function findSavedPdfInLibrary(
  library: Library,
  { fingerprint, sourceUrl }: { fingerprint: string; sourceUrl: string },
): Effect.Effect<PdfContentEntity | undefined, unknown> {
  if (fingerprint) {
    return Effect.try({
      try: () => mapPdfContentIdDeterministicSync({ fingerprint }),
      catch: (error) => error,
    }).pipe(
      Effect.flatMap((contentId) =>
        cacheRead((signal) =>
          library.getContentEntities({ contentIds: [contentId] }, { signal }),
        ),
      ),
      Effect.map((entities) =>
        entities.find(
          (entity): entity is PdfContentEntity => entity.type === "pdf",
        ),
      ),
    );
  }
  if (sourceUrl.startsWith("file://")) return Effect.succeed(undefined);
  return cacheRead((signal) =>
    library.getContentInfoByExternalId(
      {
        externalId: getContentIdForUrl(sourceUrl),
        normalizedUrl: normalizeUrl(sourceUrl),
        url: sourceUrl,
      },
      { signal },
    ),
  ).pipe(Effect.map(({ page }) => (page?.type === "pdf" ? page : undefined)));
}
