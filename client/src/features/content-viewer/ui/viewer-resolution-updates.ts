import type { ContentEntity } from "@app/common/features/page-interactions/types";
import {
  getCanonicalViewerContentEntityId,
  isUnsavedViewerEntity,
  shouldApplyViewerContentEntityUpdate,
  shouldReplaceViewerUrlWithContentId,
} from "./page-document-helpers";
import type { ContentViewerPageInputs, ViewerResolution } from "./page-model";

function withEntity(
  resolution: ViewerResolution,
  entity: ContentEntity,
): ViewerResolution {
  return {
    ...resolution,
    resolvedDocument: { ...resolution.resolvedDocument, entity },
  };
}

/** Shows the saved entity, unless another document replaced the unsaved one. */
export function replaceSavedViewerEntity({
  resolution,
  savedEntity,
  sourceUrl,
  unsavedEntityId,
}: {
  resolution: ViewerResolution | null;
  savedEntity: ContentEntity;
  sourceUrl: string;
  unsavedEntityId: string;
}): ViewerResolution | null {
  if (
    !resolution ||
    resolution.resolvedDocument.sourceUrl !== sourceUrl ||
    resolution.resolvedDocument.entity.id !== unsavedEntityId
  ) {
    return resolution;
  }
  return withEntity(resolution, savedEntity);
}

/** Shows an updated entity when it belongs to the shown document. */
export function applyViewerEntityUpdate(
  resolution: ViewerResolution | null,
  entity: ContentEntity,
): ViewerResolution | null {
  if (
    !resolution ||
    !shouldApplyViewerContentEntityUpdate({
      currentEntity: resolution.resolvedDocument.entity,
      currentSourceUrl: resolution.resolvedDocument.sourceUrl.trim(),
      updatedEntity: entity,
    })
  ) {
    return resolution;
  }
  return withEntity(resolution, entity);
}

/** Keeps the viewer route and loaded-document key aligned after an on-request PDF save. */
export function syncSavedPdfViewerRoute({
  entity,
  inputs,
  rememberLoadedDocument,
  resolution,
}: {
  entity: ContentEntity;
  inputs: Pick<
    ContentViewerPageInputs,
    | "contentId"
    | "onSavedContentEntityId"
    | "searchParams"
    | "setSearchParams"
    | "url"
    | "viewerPublicToken"
  >;
  rememberLoadedDocument: (doc: {
    entityId: string;
    sourceUrl: string;
  }) => void;
  resolution: ViewerResolution | null;
}): void {
  if (
    !resolution ||
    entity.type !== "pdf" ||
    isUnsavedViewerEntity(entity) ||
    resolution.resolvedDocument.entity.id !== entity.id
  ) {
    return;
  }
  const nextContentId = getCanonicalViewerContentEntityId(entity);
  rememberLoadedDocument({
    entityId: nextContentId,
    sourceUrl: resolution.resolvedDocument.sourceUrl,
  });
  if (
    inputs.viewerPublicToken ||
    !shouldReplaceViewerUrlWithContentId({
      contentId: inputs.contentId,
      url: inputs.url,
      entity,
    })
  ) {
    return;
  }
  if (inputs.onSavedContentEntityId) {
    inputs.onSavedContentEntityId(nextContentId);
    return;
  }
  const nextParams = new URLSearchParams(inputs.searchParams);
  nextParams.set("contentId", nextContentId);
  nextParams.delete("url");
  inputs.setSearchParams(nextParams, { replace: true });
}
