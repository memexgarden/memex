import { entityMayNeedSaving } from "@/features/core/utils/content-entity-cache";
import type { CachedContentEntity } from "@/features/global-ui-state/types";
import type { ContentEntity } from "@app/common/features/page-interactions/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object";
}
export function isPersistedContentEntity(
  entity: CachedContentEntity | undefined,
): entity is ContentEntity {
  if (entity == null || entityMayNeedSaving(entity)) {
    return false;
  }
  return entity.type !== "annotation" || typeof entity.text === "string";
}
