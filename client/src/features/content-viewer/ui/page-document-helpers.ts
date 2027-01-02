import { Effect } from "effect";
import type {
  ContentEntity,
  PdfContentEntity,
  YoutubeVideoLikeContentEntity,
} from "@app/common/features/page-interactions/types";
import { extractYoutubeIdFromUrl } from "@app/common/features/social-media/utils/youtube-url";
import type { OptionsContextType } from "@/features/core/live/options-script/types";
import {
  entityMayNeedSaving,
  pdfMayNeedSaving,
} from "@/features/core/utils/content-entity-cache";
import type { ViewerResolvedDocument } from "../types";
import type { PdfViewerDocument } from "../utils/pdf-resolve";
import { buildPdfUnsavedReference } from "../utils/unsaved-reference";

/** Helpers shared by the viewer page and its Logic. */

export function getContentViewerStorage(
  context: OptionsContextType,
): NonNullable<OptionsContextType["storage"]> {
  if (!context.storage) {
    throw new Error("Content viewer storage is not configured");
  }
  return context.storage;
}

export async function ensureViewerAuthSession(
  bgModules: OptionsContextType["bgModules"],
): Promise<{ id: string } | null> {
  return (await bgModules.auth?.ensureAnonymousUser()) ?? null;
}

export function isUnsavedYoutubeViewerEntity(
  entity: ContentEntity | null | undefined,
): entity is YoutubeVideoLikeContentEntity & { unsaved: true } {
  return (
    (entity?.type === "youtube" || entity?.type === "youtubeShorts") &&
    entity.unsaved === true
  );
}

export function isUnsavedViewerEntity(
  entity: ContentEntity | null | undefined,
): entity is ContentEntity & { unsaved: true } {
  return entity?.unsaved === true;
}

export function buildViewerSaveData(params: {
  entity: ContentEntity & { unsaved: true };
  sourceUrl: string;
}): Partial<ContentEntity> & Pick<ContentEntity, "type"> {
  const { unsaved: _unsaved, ...entity } = params.entity;
  const entityWithUrl = entity as Partial<ContentEntity> & {
    type: ContentEntity["type"];
    url?: string;
  };

  return {
    ...entityWithUrl,
    url: entityWithUrl.url ?? params.sourceUrl,
    updated_at: Date.now(),
    created_at: entityWithUrl.created_at ?? Date.now(),
  } as Partial<ContentEntity> & Pick<ContentEntity, "type">;
}

function getYoutubeEntityVideoId(
  entity: YoutubeVideoLikeContentEntity,
  sourceUrl?: string | null,
): string | null {
  return (
    extractYoutubeIdFromUrl(sourceUrl ?? "") ??
    extractYoutubeIdFromUrl(entity.url ?? "") ??
    entity.external_id?.trim() ??
    null
  );
}

function isMatchingPdfEntityUpdate(params: {
  currentEntity: PdfContentEntity;
  currentSourceUrl: string;
  updatedEntity: PdfContentEntity;
}): boolean {
  if (params.currentEntity.id === params.updatedEntity.id) {
    return true;
  }

  const currentFingerprint =
    params.currentEntity.canonical_fingerprint?.trim() ||
    params.currentEntity.external_id?.trim();
  const updatedFingerprint =
    params.updatedEntity.canonical_fingerprint?.trim() ||
    params.updatedEntity.external_id?.trim();
  if (currentFingerprint && updatedFingerprint) {
    return currentFingerprint === updatedFingerprint;
  }

  const candidateUrls = new Set(
    [params.currentSourceUrl, params.currentEntity.url?.trim()].filter(
      (value): value is string => Boolean(value),
    ),
  );
  if (candidateUrls.size === 0) {
    return false;
  }

  const updatedUrls = [
    params.updatedEntity.url,
    ...(params.updatedEntity.source_urls ?? []),
  ];
  return updatedUrls.some(
    (value) => typeof value === "string" && candidateUrls.has(value.trim()),
  );
}

export function shouldApplyViewerContentEntityUpdate(params: {
  currentEntity: ContentEntity;
  currentSourceUrl: string;
  updatedEntity: ContentEntity;
}): boolean {
  if (
    params.currentEntity.type === "pdf" &&
    params.updatedEntity.type === "pdf"
  ) {
    return isMatchingPdfEntityUpdate({
      currentEntity: params.currentEntity,
      currentSourceUrl: params.currentSourceUrl,
      updatedEntity: params.updatedEntity,
    });
  }

  if (
    (params.currentEntity.type !== "youtube" &&
      params.currentEntity.type !== "youtubeShorts") ||
    (params.updatedEntity.type !== "youtube" &&
      params.updatedEntity.type !== "youtubeShorts")
  ) {
    return false;
  }

  const currentVideoId = getYoutubeEntityVideoId(
    params.currentEntity,
    params.currentSourceUrl,
  );
  const updatedVideoId = getYoutubeEntityVideoId(params.updatedEntity);

  if (currentVideoId && updatedVideoId) {
    return currentVideoId === updatedVideoId;
  }

  return (
    params.currentSourceUrl.length > 0 &&
    params.currentSourceUrl === params.updatedEntity.url
  );
}

export function shouldUseViewerEntityAsMetadataFallback(params: {
  contentId: string | null;
  sourceUrl: string | null;
  entity: ContentEntity;
}): boolean {
  if (params.contentId && params.entity.id === params.contentId) {
    return true;
  }

  const sourceUrl = params.sourceUrl?.trim();
  if (!sourceUrl) {
    return false;
  }

  if (
    params.entity.type === "youtube" ||
    params.entity.type === "youtubeShorts"
  ) {
    const sourceYoutubeId = extractYoutubeIdFromUrl(sourceUrl);
    const entityYoutubeId = getYoutubeEntityVideoId(params.entity);
    return (
      sourceYoutubeId != null &&
      entityYoutubeId != null &&
      sourceYoutubeId === entityYoutubeId
    );
  }

  if (
    "url" in params.entity &&
    typeof params.entity.url === "string" &&
    params.entity.url.trim() === sourceUrl
  ) {
    return true;
  }

  return false;
}

export function destroyDocumentIfPossible(document: unknown): void {
  if (document == null || typeof document !== "object") {
    return;
  }

  const destroy = (document as { destroy?: unknown }).destroy;
  if (typeof destroy === "function") {
    void destroy.call(document);
  }
}

export function getCanonicalViewerContentEntityId(
  entity: ContentEntity,
): string {
  return entity.id;
}

export function setCurrentPdfUnsavedReferenceForViewer(params: {
  globalLogic: OptionsContextType["globalLogic"];
  pageInteractions: OptionsContextType["bgModules"]["pageInteractions"];
  resolvedDocument?: ViewerResolvedDocument | null;
}): void {
  const { globalLogic } = params;
  if (typeof globalLogic.setCurrentPdfUnsavedReference !== "function") {
    return;
  }

  const resolvedDocument = params.resolvedDocument;
  const entity = resolvedDocument?.entity as
    | (PdfContentEntity & { unsaved?: boolean; libraryLookupFailed?: boolean })
    | undefined;
  if (!resolvedDocument || !pdfMayNeedSaving(entity)) {
    globalLogic.setCurrentPdfUnsavedReference(undefined);
    return;
  }

  globalLogic.setCurrentPdfUnsavedReference(
    // Each run belongs to the account that is signed in when it starts.
    Effect.suspend(() =>
      buildPdfUnsavedReference({
        entity: entity as PdfContentEntity,
        document: resolvedDocument.document as PdfViewerDocument,
        sourceUrl: resolvedDocument.sourceUrl,
        uploadPdfSourceForIngestion:
          params.pageInteractions.uploadPdfSourceForIngestion,
        expectedUserId: globalLogic.state.user?.id,
      }),
    ),
  );
}

export function shouldReplaceViewerUrlWithContentId(params: {
  contentId: string | null;
  url: string | null;
  entity: ContentEntity & { libraryLookupFailed?: boolean };
}): boolean {
  if (params.url != null && entityMayNeedSaving(params.entity)) {
    return false;
  }

  const canonicalContentId = getCanonicalViewerContentEntityId(params.entity);
  return params.contentId == null || params.contentId !== canonicalContentId;
}

export function canOpenOriginalSourceUrl(
  url: string | null | undefined,
): boolean {
  if (!url) {
    return false;
  }

  return !url.startsWith("file://");
}
