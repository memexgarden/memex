import {
  extractPrimaryTiktokVideoEntry,
  type TiktokContentEntity,
} from "./save-content-entity-shared";

export function updateTiktokPrimaryVideoOriginalUrl(
  entity: Partial<TiktokContentEntity>,
  originalUrl: string,
): Partial<TiktokContentEntity> {
  const media = entity.media ?? [];
  // The lookup returns a normalized copy, so find the entry that it came from.
  const primaryIndex = media.findIndex(
    (entry) => extractPrimaryTiktokVideoEntry({ media: [entry] }) != null,
  );
  if (primaryIndex === -1) {
    return entity;
  }

  return {
    ...entity,
    media: media.map((entry, index) =>
      index === primaryIndex
        ? {
            ...entry,
            original_url: originalUrl,
          }
        : entry,
    ),
  };
}
