import { Effect, Result } from "effect";
import { AccountChangedError } from "@/features/core/utils/require-current-account";
import type {
  SaveNoteToPageRequest,
  SaveNoteToPageResult,
  UnsavedAnnotationSaveEntry,
} from "./annotation-save-types";
import {
  extractSavedAnnotationRevision,
  getLiveSaveExpectedUpdatedAt,
  type SavedAnnotationRevision,
} from "./note-save-conflict";
import { handleNoteSaveFailureEffect } from "./note-save-failure";
import {
  notePage,
  applySavedNoteSource,
  resolveReceiptSavedSource,
} from "./annotation-save-source";
import { waitForStoredNote } from "@/features/core/utils/stored-note-wait";
import { hasSlowReference } from "@app/common/features/page-interactions/handlers/types";
import type { AnnotationEntity } from "@app/common/features/page-interactions/types";
import { failOnThrow } from "../utils/fail-on-throw";
import {
  captureNoteDraft,
  describeNote,
  withFullReferences,
} from "./note-save-draft";

import type { GlobalUIPartDeps } from "./global-ui-host";

type GlobalUINoteSaveRequestControllerDeps = Pick<
  GlobalUIPartDeps,
  | "applyOptimisticNoteToCache"
  | "applySavedUnsavedReferenceEntities"
  | "bgModules"
  | "buildOptimisticNoteEntity"
  | "buildReferencedContentUnsavedReferences"
  | "buildSelectorUnsavedReferences"
  | "buildSourceContentUnsavedReferenceForNoteSave"
  | "clearSourceContentUnsavedReferenceForNoteSave"
  | "collectReferencedSelectorsFromReferenceIds"
  | "decrementInFlightSourceContentSave"
  | "emitSharedEvent"
  | "events"
  | "generateContentId"
  | "getSavedEntityForUnsavedReference"
  | "rememberSavedPdf"
  | "getState"
  | "hasInFlightSourceContentSave"
  | "incrementInFlightSourceContentSave"
  | "keepDraftOfSlowSave"
  | "markOptimisticNotePersisted"
  | "markUnsavedAnnotationSaveMatched"
  | "removeUnsavedAnnotationSaveEntries"
  | "resolveOnboardingSubstepIdsForNoteSave"
  | "rollbackOptimisticNoteCache"
  | "services"
  | "setSharedState"
  | "showReadOnlyDemoAccountOverlay"
  | "trackContentProcessing"
  | "upsertUnsavedAnnotationSaveEntry"
  | "withReleasableTab"
>;

/**
 * Runs one note save request: it shows the note in the cache, saves the
 * source content when it is not saved yet, sends the save and applies or
 * rolls back the result.
 */
export class GlobalUINoteSaveRequestController {
  constructor(private readonly deps: GlobalUINoteSaveRequestControllerDeps) {}

  private get state() {
    return this.deps.getState();
  }

  private keepDraftOfPreviousAccount(draft: UnsavedAnnotationSaveEntry) {
    return this.deps
      .upsertUnsavedAnnotationSaveEntry(draft, { keepsPageData: true })
      .pipe(
        Effect.tapError((error) =>
          Effect.sync(() =>
            this.deps.bgModules.errorHandling.events.emitDetached({
              type: "captureError",
              error,
              options: {
                context: "global-ui-state:note-draft-account-change",
                errorClass: "red",
              },
            }),
          ),
        ),
      );
  }

  executeSaveNoteToPageRequest = (
    request: SaveNoteToPageRequest,
  ): Effect.Effect<SaveNoteToPageResult, unknown> => {
    const { note, targetContentId, pregeneratedId, isUpdate, options } =
      request;

    const sameAccount = () => this.state.user?.id === request.ownerId;
    return this.deps.withReleasableTab((releaseTab) =>
      Effect.gen({ self: this }, function* () {
        const attempt = <T>(run: () => Promise<T>) =>
          Effect.tryPromise({ try: run, catch: (error) => error });
        let noteId: AnnotationEntity["id"] | undefined;
        let optimisticCacheSnapshot:
          ReturnType<typeof this.deps.applyOptimisticNoteToCache> | undefined;

        let optimisticReferenceTargetId = targetContentId;
        let unsavedAnnotationSaveEntry: UnsavedAnnotationSaveEntry | undefined;
        let draft = request.draft;
        let trackedSourceContentSave = false;
        let sourceSaveTrackingHandedOff = false;
        const outcome = yield* Effect.result(
          Effect.gen({ self: this }, function* () {
            if (!sameAccount())
              return yield* Effect.fail(new AccountChangedError());
            if (
              !targetContentId &&
              !(
                isUpdate &&
                pregeneratedId &&
                this.state.contentEntities[pregeneratedId]?.type ===
                  "annotation"
              )
            ) {
              return yield* Effect.fail(
                new Error("No target content ID found"),
              );
            }

            if (!note || note.content === undefined) {
              return yield* Effect.fail(new Error("No note provided"));
            }

            noteId = pregeneratedId;
            const existingBeforeSave = noteId
              ? this.state.contentEntities[noteId]
              : undefined;
            const hadUnsavedExisting =
              existingBeforeSave?.type === "annotation" &&
              existingBeforeSave.unsaved === true;
            draft = captureNoteDraft(this.deps, request, noteId ?? "");
            if (!noteId) {
              noteId = yield* attempt(() =>
                this.deps.generateContentId("annotation"),
              );
              if (!sameAccount())
                return yield* Effect.fail(new AccountChangedError());
            }

            const {
              noteEntity,
              referenceIds: allReferenceIds,
              referencedSelectors,
              tagIds: alltag_ids,
            } = describeNote(this.deps, request, noteId);
            const newSelectors = referencedSelectors.filter(
              (selector) => selector.unsaved,
            );
            const onboardingSubstepIds = yield* attempt(() =>
              this.deps.resolveOnboardingSubstepIdsForNoteSave({
                newSelectors,
                newReferenceContentIds: allReferenceIds,
                targetContentId,
              }),
            );
            if (!sameAccount())
              return yield* Effect.fail(new AccountChangedError());

            optimisticReferenceTargetId =
              options?.referenceCacheKey ?? targetContentId;
            if (request.isCurrent())
              optimisticCacheSnapshot = this.deps.applyOptimisticNoteToCache({
                noteEntity,
                targetContentId: optimisticReferenceTargetId,
                sourceContentId: targetContentId,
                referenceIds: allReferenceIds,
                tagIds: alltag_ids,
              });

            const sourceContentUnsavedReference =
              yield* this.deps.buildSourceContentUnsavedReferenceForNoteSave(
                targetContentId,
              );
            const sourceContentUnsavedReferences = sourceContentUnsavedReference
              ? [sourceContentUnsavedReference]
              : [];
            draft = withFullReferences(draft, sourceContentUnsavedReferences);
            if (!sameAccount())
              return yield* Effect.fail(new AccountChangedError());
            const referencedContentUnsavedReferences =
              this.deps.buildReferencedContentUnsavedReferences({
                referenceIds: allReferenceIds,
                existingReferences: sourceContentUnsavedReferences,
              });
            const selectorUnsavedReferences =
              this.deps.buildSelectorUnsavedReferences(referencedSelectors);
            const pendingPage =
              !sourceContentUnsavedReference &&
              draft.targetPage?.externalId &&
              this.deps.hasInFlightSourceContentSave(targetContentId);
            const unsavedReferences = [
              ...(pendingPage
                ? [{ clientReferenceId: targetContentId, pendingPage: true }]
                : []),
              ...sourceContentUnsavedReferences,
              ...referencedContentUnsavedReferences,
              ...selectorUnsavedReferences,
            ];

            if (request.isCurrent() && onboardingSubstepIds.length > 0) {
              this.deps.emitSharedEvent({
                type: "onboarding_completeSubsteps",
                substepIds: onboardingSubstepIds,
              });
            }

            const resolvedBaseUpdatedAt =
              request.resolvedBaseRevision?.updatedAt ?? draft.baseUpdatedAt;
            const resolvedBaseUpdatedAtIso =
              request.resolvedBaseRevision?.updatedAtIso ??
              (request.resolvedBaseRevision?.updatedAt !== undefined
                ? undefined
                : draft.baseUpdatedAtIso);

            unsavedAnnotationSaveEntry = {
              annotationId: noteId,
              targetContentId,
              referenceCacheKey: optimisticReferenceTargetId,
              noteEntity: { ...noteEntity, user_id: request.ownerId },
              unsavedReferences,
              targetPage: draft.targetPage,
              publicToken:
                options?.sharedResourceId != null
                  ? undefined
                  : this.state.publicTokenByContentEntityId[targetContentId],
              sharedResourceId: options?.sharedResourceId,
              relatedContentIds: allReferenceIds,
              tag_ids: alltag_ids,
              isUpdate: isUpdate ?? false,
              savedAt: request.submittedAt,
              ...(resolvedBaseUpdatedAt !== undefined
                ? { baseUpdatedAt: resolvedBaseUpdatedAt }
                : {}),
              ...(resolvedBaseUpdatedAtIso !== undefined
                ? { baseUpdatedAtIso: resolvedBaseUpdatedAtIso }
                : {}),
            };

            if (sourceContentUnsavedReference) {
              this.deps.incrementInFlightSourceContentSave(targetContentId);
              trackedSourceContentSave = true;
            }

            const entry = unsavedAnnotationSaveEntry;
            // Without a local copy, the editor and the tab wait for the save.
            if (
              hasSlowReference(unsavedReferences) &&
              (yield* this.deps.keepDraftOfSlowSave(entry))
            ) {
              releaseTab();
              yield* request.onDraftKept(noteId);
            }
            const saveResult = yield* attempt(() =>
              // oxlint-disable-next-line architecture/logic-signal -- Rule W: the user saves this note, so the save must finish after cleanup.
              this.deps.bgModules.pageInteractions.saveAnnotationWithRelationships(
                {
                  annotationId: entry.annotationId,
                  expectedUserId: request.ownerId,
                  draftSavedAt: entry.savedAt,
                  ...notePage(entry),
                  annotationMetadata: {
                    content: noteEntity.content,
                    ...(noteEntity.private === true ? { private: true } : {}),
                  },
                  unsavedReferences,
                  relatedContentIds: allReferenceIds,
                  publicToken: entry.publicToken,
                  sharedResourceId: options?.sharedResourceId,
                  tag_ids: alltag_ids,
                  isUpdate: isUpdate ?? false,
                  expectedUpdatedAt: getLiveSaveExpectedUpdatedAt(
                    entry,
                    request.resolvedBaseRevision,
                    { requireAbsentWhenBaseMissing: hadUnsavedExisting },
                  ),
                },
              ),
            );
            let sourcePageId: string | undefined;
            let receiptSavedRevision: SavedAnnotationRevision | undefined;
            if (saveResult && "processingRequestId" in saveResult) {
              const page = this.state.contentEntities[targetContentId];
              if (
                sourceContentUnsavedReference &&
                page &&
                page.type !== "pdf" &&
                request.isCurrent()
              ) {
                this.deps.setSharedState({
                  contentEntities: {
                    ...this.state.contentEntities,
                    [targetContentId]: {
                      ...page,
                      unsaved: false,
                      libraryLookupFailed: undefined,
                    },
                  },
                });
              }
              const receipt = yield* waitForStoredNote(
                this.deps.bgModules.pageInteractions,
                saveResult.processingRequestId,
                (id) => {
                  sourcePageId = id;
                },
              );
              if (
                receipt.annotationUpdatedAt !== undefined ||
                receipt.annotationUpdatedAtIso
              ) {
                receiptSavedRevision = {
                  ...(receipt.annotationUpdatedAt !== undefined
                    ? { updatedAt: receipt.annotationUpdatedAt }
                    : {}),
                  ...(receipt.annotationUpdatedAtIso
                    ? { updatedAtIso: receipt.annotationUpdatedAtIso }
                    : {}),
                };
              }
            }
            const cleared = yield* Effect.result(
              this.deps.removeUnsavedAnnotationSaveEntries(entry),
            );
            if (Result.isFailure(cleared))
              this.deps.services.logger.error(
                "Failed to clear persisted unsaved annotation save",
                { error: cleared.failure },
              );
            const saveContentResult =
              saveResult && !("processingRequestId" in saveResult)
                ? saveResult
                : undefined;
            const saveReceiptResult =
              saveResult && "processingRequestId" in saveResult
                ? saveResult
                : undefined;
            const savedRevision =
              extractSavedAnnotationRevision(saveContentResult?.entity) ??
              receiptSavedRevision;
            if (savedRevision) request.onServerRevisionSaved?.(savedRevision);
            if (!request.isCurrent()) {
              if (trackedSourceContentSave)
                this.deps.decrementInFlightSourceContentSave(targetContentId);
              return;
            }
            const receiptSavedSourceEntity =
              saveReceiptResult && sourceContentUnsavedReference
                ? yield* resolveReceiptSavedSource({
                    sourcePageId,
                    pageInteractions: this.deps.bgModules.pageInteractions,
                    sourceContentUnsavedReference,
                    noteId,
                  })
                : undefined;

            if (!request.isCurrent()) {
              if (trackedSourceContentSave)
                this.deps.decrementInFlightSourceContentSave(targetContentId);
              return;
            }

            if (sourceContentUnsavedReference)
              applySavedNoteSource({
                deps: this.deps,
                sourceContentUnsavedReference,
                saveContentResult,
                resolvedSavedSourceEntity: receiptSavedSourceEntity,
                targetContentId,
                noteId,
              });

            this.deps.applySavedUnsavedReferenceEntities({
              saveResult: saveContentResult,
              unsavedReferences,
            });
            if (sourceContentUnsavedReference) {
              this.deps.decrementInFlightSourceContentSave(targetContentId);
              sourceSaveTrackingHandedOff = true;
              if (!this.deps.hasInFlightSourceContentSave(targetContentId)) {
                this.deps.clearSourceContentUnsavedReferenceForNoteSave(
                  targetContentId,
                );
              }
              if (saveReceiptResult)
                this.deps.trackContentProcessing({
                  jobId: saveReceiptResult.processingRequestId,
                  entityId: noteId,
                  contentEntityId: noteId,
                });
            }

            if (newSelectors.length > 0) {
              const tracked = yield* Effect.result(
                attempt(() =>
                  // oxlint-disable-next-line architecture/logic-signal -- Rule W: record the submitted note after cleanup.
                  this.deps.bgModules.onboarding.trackAnnotationSave({
                    newSelectors,
                  }),
                ),
              );
              if (Result.isFailure(tracked))
                this.deps.services.logger.error(
                  "Failed to track onboarding annotation save",
                  { error: tracked.failure },
                );
            }
            if (request.isCurrent())
              this.deps.markOptimisticNotePersisted(noteId, savedRevision);
          }).pipe(failOnThrow),
        );
        if (Result.isFailure(outcome)) {
          return yield* handleNoteSaveFailureEffect({
            deps: this.deps,
            error: outcome.failure,
            request,
            sameAccount,
            noteId,
            optimisticReferenceTargetId,
            optimisticCacheSnapshot,
            unsavedAnnotationSaveEntry,
            draft,
            trackedSourceContentSave,
            sourceSaveTrackingHandedOff,
            keepDraftOfPreviousAccount: (entry) =>
              this.keepDraftOfPreviousAccount(entry),
          });
        }
      }),
    );
  };
}
