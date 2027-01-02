import { remapContentReferenceId } from "@/features/core/utils/remap-content-reference-id";
import { Effect } from "effect";
import type { JSONContent } from "@tiptap/core";
import type { ExtGlobalUIState } from "../types";
import type { GlobalUIPartDeps } from "./global-ui-host";
import {
  mergeContentEntityReferences,
  type ContentEntity,
} from "@app/common/features/page-interactions/types";
import { mapPdfContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import {
  entityMayNeedSaving,
  pdfMayNeedSaving,
  type CachedContentEntity,
} from "@/features/core/utils/content-entity-cache";
import type {
  SaveContentOutput,
  SaveContentUnsavedReference,
} from "@app/common/features/page-interactions/handlers/types";
import type { PageInteractionsBackgroundRemoteInterface } from "@/features/page-interactions/logic/types";
import { resolveCachedContentEntityByAnyId } from "../utils/content-reference-cache";
import type { UnsavedAnnotationSaveEntry } from "./annotation-save-types";

type SourceDeps = Pick<
  GlobalUIPartDeps,
  | "emitSharedEvent"
  | "getState"
  | "getSavedEntityForUnsavedReference"
  | "rememberSavedPdf"
  | "setSharedState"
>;

type RetryPageInteractions = Partial<
  Pick<PageInteractionsBackgroundRemoteInterface, "getContentEntities">
>;

export function notePage(entry: UnsavedAnnotationSaveEntry) {
  const externalId = entry.targetPage?.externalId;
  return externalId && !entry.publicToken && !entry.sharedResourceId
    ? { sourcePage: { contentId: entry.targetContentId, externalId } }
    : {};
}

function findStoredPdfForRetry(params: {
  state: ExtGlobalUIState;
  savedPdfId?: string;
  entry: UnsavedAnnotationSaveEntry;
  existingSourceRef: SaveContentUnsavedReference;
  pageInteractions?: RetryPageInteractions;
}): Effect.Effect<ContentEntity | undefined> {
  const { state, entry, existingSourceRef, pageInteractions } = params;
  // A path can point to another file by the time the user retries.
  const matches = (entity: ContentEntity) =>
    entity.type === "pdf" &&
    (entity.id === params.savedPdfId ||
      matchesSavedPdfSource(entity, existingSourceRef, false));
  const cached = Object.values(state.contentEntities).find(
    (entity) =>
      entity.type === "pdf" && !pdfMayNeedSaving(entity) && matches(entity),
  );
  if (cached) {
    return Effect.succeed(cached);
  }
  const getContentEntities = pageInteractions?.getContentEntities;
  if (typeof getContentEntities !== "function") {
    return Effect.succeed(undefined);
  }
  const fingerprints = pdfIdentityFingerprints(
    existingSourceRef.entity as PdfIdentityFields | undefined,
  );
  const candidateIds = Array.from(
    new Set([
      params.savedPdfId ?? entry.targetContentId,
      ...fingerprints.flatMap((fingerprint) => {
        try {
          return [mapPdfContentIdDeterministicSync({ fingerprint })];
        } catch {
          return [];
        }
      }),
    ]),
  );
  return Effect.tryPromise({
    try: () => getContentEntities({ contentIds: candidateIds }),
    catch: (error) => error,
  }).pipe(
    Effect.map((entities) => entities.find(matches)),
    Effect.catch(() => Effect.succeed(undefined)),
  );
}

/** The same note, with the stored source in place of the ID it was sent with. */
function withStoredSource(
  entry: UnsavedAnnotationSaveEntry,
  storedSource: ContentEntity,
) {
  const { targetContentId } = entry;
  return {
    unsavedReferences: entry.unsavedReferences
      .filter((reference) => reference.clientReferenceId !== targetContentId)
      .map((reference) =>
        reference.entity?.type === "selector" &&
        reference.entity.target_id === targetContentId
          ? {
              ...reference,
              entity: { ...reference.entity, target_id: storedSource.id },
            }
          : reference,
      ),
    sourceRef: undefined,
    storedSource,
    noteContent: remapContentReferenceId(
      entry.noteEntity.content,
      targetContentId,
      storedSource.id,
    ),
    relatedContentIds: entry.relatedContentIds?.map((id) =>
      id === targetContentId ? storedSource.id : id,
    ),
  };
}

export function prepareRetryUnsavedReferences(params: {
  state: ExtGlobalUIState;
  savedPdfId?: string;
  entry: UnsavedAnnotationSaveEntry;
  buildSourceContentUnsavedReferenceForNoteSave: GlobalUIPartDeps["buildSourceContentUnsavedReferenceForNoteSave"];
  pageInteractions?: RetryPageInteractions;
}): Effect.Effect<
  {
    unsavedReferences: SaveContentUnsavedReference[];
    sourceRef: SaveContentUnsavedReference | undefined;
    storedSource: ContentEntity | undefined;
    noteContent: JSONContent;
    relatedContentIds: string[] | undefined;
  },
  unknown
> {
  const {
    state,
    entry,
    buildSourceContentUnsavedReferenceForNoteSave,
    pageInteractions,
  } = params;
  return Effect.gen(function* () {
    const existingSourceRef = entry.unsavedReferences.find(
      (reference) => reference.clientReferenceId === entry.targetContentId,
    );
    const existingTargetEntity = resolveCachedContentEntityByAnyId(
      state,
      entry.targetContentId,
    );
    const existingSourceUrl = (
      existingSourceRef?.entity as { url?: unknown } | undefined
    )?.url;
    const isLocalPdfWithoutBytes =
      existingSourceRef?.entity?.type === "pdf" &&
      typeof existingSourceUrl === "string" &&
      existingSourceUrl.startsWith("file://") &&
      !existingSourceRef.pdfSourceStorage;

    if (existingSourceRef?.entity?.type === "pdf") {
      const storedPdf = yield* findStoredPdfForRetry({
        savedPdfId: params.savedPdfId,
        state,
        entry,
        existingSourceRef,
        pageInteractions,
      });
      if (storedPdf) return withStoredSource(entry, storedPdf);
    }
    if (existingSourceRef?.pendingPage && existingTargetEntity) {
      return {
        unsavedReferences: entry.unsavedReferences,
        sourceRef: {
          clientReferenceId: entry.targetContentId,
          entity: existingTargetEntity,
        },
        storedSource: undefined,
        noteContent: entry.noteEntity.content,
        relatedContentIds: entry.relatedContentIds,
      };
    }
    const needsFreshPdfSource =
      isLocalPdfWithoutBytes ||
      (pdfMayNeedSaving(existingTargetEntity) &&
        !existingSourceRef?.pdfSourceStorage);
    const freshSourceRef = needsFreshPdfSource
      ? yield* buildSourceContentUnsavedReferenceForNoteSave(
          entry.targetContentId,
        )
      : undefined;
    if (isLocalPdfWithoutBytes && !freshSourceRef?.pdfSourceStorage) {
      return yield* Effect.fail(
        new Error(
          "Open the local PDF again to upload its file before retrying this note.",
        ),
      );
    }
    const unsavedReferences = freshSourceRef
      ? [
          freshSourceRef,
          ...entry.unsavedReferences.filter(
            (reference) =>
              reference.clientReferenceId !== entry.targetContentId,
          ),
        ]
      : entry.unsavedReferences;
    return {
      unsavedReferences,
      sourceRef: freshSourceRef ?? existingSourceRef,
      storedSource: undefined,
      noteContent: entry.noteEntity.content,
      relatedContentIds: entry.relatedContentIds,
    };
  });
}

type PdfIdentityFields = {
  id?: unknown;
  external_id?: unknown;
  canonical_fingerprint?: unknown;
  url?: unknown;
  source_urls?: unknown;
};

function nonEmptyStrings(values: unknown[]): string[] {
  return values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

function pdfIdentityUrls(entity: PdfIdentityFields | undefined): string[] {
  if (!entity) return [];
  const sourceUrls = Array.isArray(entity.source_urls)
    ? entity.source_urls
    : [];
  return nonEmptyStrings([entity.url, ...sourceUrls]);
}

function pdfIdentityFingerprints(
  entity: PdfIdentityFields | undefined,
): string[] {
  if (!entity) return [];
  return nonEmptyStrings([entity.canonical_fingerprint, entity.external_id]);
}

function matchesSavedPdfSource(
  candidate: ContentEntity,
  reference: SaveContentUnsavedReference,
  allowSourceUrl: boolean,
): boolean {
  if (candidate.type !== "pdf") {
    return false;
  }
  const refEntity = reference.entity as PdfIdentityFields | undefined;
  if (!refEntity) {
    return false;
  }
  if (
    candidate.id === reference.clientReferenceId ||
    (typeof refEntity.id === "string" && candidate.id === refEntity.id)
  ) {
    return true;
  }
  const refFingerprints = pdfIdentityFingerprints(refEntity);
  if (refFingerprints.length > 0) {
    const candidateFingerprints = new Set(pdfIdentityFingerprints(candidate));
    // The same address can serve different revisions of a paper.
    return refFingerprints.some((fp) => candidateFingerprints.has(fp));
  }
  if (!allowSourceUrl) return false;
  const refUrls = pdfIdentityUrls(refEntity);
  if (refUrls.length > 0) {
    const candidateUrls = new Set(pdfIdentityUrls(candidate));
    if (refUrls.some((url) => candidateUrls.has(url))) {
      return true;
    }
  }
  return false;
}

export function resolveReceiptSavedSource(params: {
  sourcePageId?: string;
  pageInteractions: Partial<
    Pick<
      PageInteractionsBackgroundRemoteInterface,
      "getReferencedContentForContentId"
    >
  >;
  sourceContentUnsavedReference: SaveContentUnsavedReference;
  noteId: string;
}): Effect.Effect<ContentEntity | undefined> {
  const reference = params.sourceContentUnsavedReference;
  const isPdf = reference.entity?.type === "pdf";
  if (!isPdf) {
    const id = params.sourcePageId;
    return Effect.succeed(
      id && reference.entity
        ? ({ ...reference.entity, id, unsaved: false } as ContentEntity)
        : undefined,
    );
  }
  const { getReferencedContentForContentId } = params.pageInteractions;
  if (typeof getReferencedContentForContentId !== "function") {
    return Effect.succeed(undefined);
  }
  return Effect.tryPromise({
    try: () => getReferencedContentForContentId({ contentId: params.noteId }),
    catch: (error) => error,
  }).pipe(
    Effect.map((refs) => {
      const matches = Object.values(refs.contentEntities ?? {}).filter(
        (entity) => matchesSavedPdfSource(entity, reference, true),
      );
      return matches.length === 1 ? matches[0] : undefined;
    }),
    Effect.catch(() => Effect.succeed(undefined)),
  );
}

export function applyRetriedNoteSource(params: {
  deps: SourceDeps &
    Pick<GlobalUIPartDeps, "clearSourceContentUnsavedReferenceForNoteSave">;
  retrySourceRef: SaveContentUnsavedReference | undefined;
  storedSource: ContentEntity | undefined;
  saveContentResult: SaveContentOutput | undefined;
  receiptSavedSourceEntity: ContentEntity | undefined;
  targetContentId: string;
  noteId: string;
}) {
  if (params.retrySourceRef) {
    applySavedNoteSource({
      deps: params.deps,
      sourceContentUnsavedReference: params.retrySourceRef,
      saveContentResult: params.saveContentResult,
      resolvedSavedSourceEntity: params.receiptSavedSourceEntity,
      targetContentId: params.targetContentId,
      noteId: params.noteId,
    });
    params.deps.clearSourceContentUnsavedReferenceForNoteSave(
      params.targetContentId,
    );
  } else if (params.storedSource?.type === "pdf") {
    if (params.storedSource.id !== params.targetContentId)
      remapNoteSource({
        deps: params.deps,
        targetContentId: params.targetContentId,
        savedTargetContentId: params.storedSource.id,
        noteId: params.noteId,
      });
  } else if (params.storedSource) {
    applySavedNoteSource({
      deps: params.deps,
      sourceContentUnsavedReference: {
        clientReferenceId: params.targetContentId,
      },
      saveContentResult: undefined,
      resolvedSavedSourceEntity: params.storedSource,
      targetContentId: params.targetContentId,
      noteId: params.noteId,
    });
  }
}

export function applySavedNoteSource({
  deps,
  sourceContentUnsavedReference,
  saveContentResult,
  resolvedSavedSourceEntity,
  targetContentId,
  noteId,
}: {
  deps: SourceDeps;
  sourceContentUnsavedReference: SaveContentUnsavedReference;
  saveContentResult: SaveContentOutput | undefined;
  resolvedSavedSourceEntity?: ContentEntity;
  targetContentId: string;
  noteId: string;
}) {
  if (deps.getState().failedPageSave?.pageId === targetContentId)
    deps.setSharedState({ failedPageSave: undefined });
  const savedSourceEntity =
    resolvedSavedSourceEntity ??
    deps.getSavedEntityForUnsavedReference({
      reference: sourceContentUnsavedReference,
      savedEntities: saveContentResult?.entities ?? [],
    });
  // A receipt can point to two revisions of the same PDF. A temporary ID
  // cannot open either one from the library.
  if (
    !savedSourceEntity &&
    sourceContentUnsavedReference.entity?.type === "pdf"
  )
    return;
  const savedTargetContentId = savedSourceEntity?.id;
  if (
    savedTargetContentId != null &&
    savedTargetContentId !== targetContentId
  ) {
    remapNoteSource({ deps, targetContentId, savedTargetContentId, noteId });
  }

  let savedViewerPdf: CachedContentEntity | undefined;
  if (deps.getState().currentContentEntity === targetContentId) {
    const state = deps.getState();
    const currentContentEntity = state.contentEntities[targetContentId];
    if (
      savedSourceEntity &&
      savedTargetContentId != null &&
      savedTargetContentId !== targetContentId
    ) {
      const updatedContentEntities: ExtGlobalUIState["contentEntities"] = {
        ...state.contentEntities,
        [savedTargetContentId]: {
          ...savedSourceEntity,
          unsaved: false,
          libraryLookupFailed: undefined,
        } as CachedContentEntity,
      };
      delete updatedContentEntities[targetContentId];
      deps.setSharedState({
        contentEntities: updatedContentEntities,
        currentContentEntity: savedTargetContentId,
      });
      if (savedSourceEntity.type === "pdf") {
        savedViewerPdf = updatedContentEntities[savedTargetContentId];
      }
    } else if (
      currentContentEntity &&
      (entityMayNeedSaving(currentContentEntity) ||
        sourceContentUnsavedReference.entity?.type === "pdf" ||
        savedSourceEntity?.type === "pdf")
    ) {
      const updatedEntity = {
        ...currentContentEntity,
        ...(savedSourceEntity ?? {}),
        unsaved: false,
        libraryLookupFailed: undefined,
      } as CachedContentEntity;
      const updatedContentEntities: ExtGlobalUIState["contentEntities"] = {
        ...state.contentEntities,
        [targetContentId]: updatedEntity,
      };
      deps.setSharedState({
        contentEntities: updatedContentEntities,
      });
      if (updatedEntity.type === "pdf") {
        savedViewerPdf = updatedEntity;
      }
    }
  }
  if (savedTargetContentId && savedSourceEntity?.type === "pdf")
    deps.rememberSavedPdf(targetContentId, savedTargetContentId);
  if (savedViewerPdf) {
    deps.emitSharedEvent({
      type: "contentViewerEntityUpdated",
      entity: savedViewerPdf,
    });
  }
}
function remapNoteSource({
  deps,
  targetContentId,
  savedTargetContentId,
  noteId,
}: {
  deps: SourceDeps;
  targetContentId: string;
  savedTargetContentId: string;
  noteId: string;
}) {
  const stateAfterReferenceSave = deps.getState();
  const oldTargetReferences =
    stateAfterReferenceSave.referencesByContentEntityId[targetContentId];
  const savedTargetReferences =
    stateAfterReferenceSave.referencesByContentEntityId[savedTargetContentId];
  const noteReferences =
    stateAfterReferenceSave.referencesByContentEntityId[noteId];
  const notesLoadState =
    stateAfterReferenceSave.notesLoadStateByContentEntityId[targetContentId];
  const nextReferencesByContentEntityId: ExtGlobalUIState["referencesByContentEntityId"] =
    {
      ...stateAfterReferenceSave.referencesByContentEntityId,
    };

  if (oldTargetReferences) {
    nextReferencesByContentEntityId[savedTargetContentId] = {
      contentEntityIds: mergeContentEntityReferences(
        savedTargetReferences?.contentEntityIds,
        oldTargetReferences.contentEntityIds,
      ),
      tagIds: [
        ...new Set([
          ...(savedTargetReferences?.tagIds ?? []),
          ...oldTargetReferences.tagIds,
        ]),
      ],
    };
    delete nextReferencesByContentEntityId[targetContentId];
  }

  if (noteReferences) {
    nextReferencesByContentEntityId[noteId] = {
      ...noteReferences,
      contentEntityIds: mergeContentEntityReferences(
        undefined,
        noteReferences.contentEntityIds.map((reference) => ({
          ...reference,
          id:
            reference.id === targetContentId
              ? savedTargetContentId
              : reference.id,
        })),
      ),
    };
  }

  deps.setSharedState({
    contentEntities: Object.fromEntries(
      Object.entries(stateAfterReferenceSave.contentEntities).map(
        ([id, entity]) => [
          id,
          entity.type === "selector" && entity.target_id === targetContentId
            ? { ...entity, target_id: savedTargetContentId }
            : entity,
        ],
      ),
    ),
    referencesByContentEntityId: nextReferencesByContentEntityId,
    // The notes of the old ID are the notes of the page, so an open list keeps them.
    ...(notesLoadState
      ? {
          notesLoadStateByContentEntityId: {
            ...stateAfterReferenceSave.notesLoadStateByContentEntityId,
            [savedTargetContentId]: notesLoadState,
          },
        }
      : {}),
  });
}
