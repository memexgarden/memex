import type { SearchResultProjection } from "./search-result-projection";
import type { ContentEntity } from "../../../page-interactions/types";

function needsStatus(entity: ContentEntity): boolean {
  return (
    entity.type === "pdf" &&
    !("status" in entity && typeof entity.status === "string")
  );
}

/** The recent-content query omits lifecycle_status. Only fetch it for results that show it. */
export function missingPdfStatusIds(
  results: ContentEntity[],
  projection?: SearchResultProjection,
): string[] {
  if (
    projection?.excludeFields?.includes("status") ||
    (projection?.includeFields?.length &&
      !projection.includeFields.includes("status"))
  )
    return [];
  return [...new Set(results.filter(needsStatus).map((entity) => entity.id))];
}

export function mergePdfStatuses(
  results: ContentEntity[],
  statuses: ReadonlyMap<string, string>,
): ContentEntity[] {
  if (statuses.size === 0) return results;
  return results.map((entity) => {
    const status = needsStatus(entity) && statuses.get(entity.id);
    return status ? { ...entity, status } : entity;
  });
}
