import {
  type CachedContentEntity,
  entityMayNeedSaving,
  pdfMayNeedSaving,
} from "@/features/core/utils/content-entity-cache";

/** What the corner button tells about the page: its tags and whether it is saved. */
export function resolveSidebarPageSummary({
  page,
  isOptimisticallySaved,
  personalNoteCount,
}: {
  page: CachedContentEntity | undefined;
  isOptimisticallySaved: boolean;
  personalNoteCount: number;
}) {
  const tagCount = page?.tag_ids?.length ?? 0;
  return {
    tagCount,
    tagsCountLabel: tagCount > 99 ? "99+" : `${tagCount}`,
    isPageSaved:
      !pdfMayNeedSaving(page) &&
      (isOptimisticallySaved ||
        (page != null && !entityMayNeedSaving(page)) ||
        tagCount > 0 ||
        personalNoteCount > 0),
  };
}

/** Whether the settings hide the corner button on this address. */
export const isTriggerBlockedForUrl = (
  config: { enabled?: boolean; blocklist?: string[] } | undefined,
  url: string,
): boolean =>
  !config?.enabled ||
  (config.blocklist ?? []).some((blocked) => url.includes(blocked));
