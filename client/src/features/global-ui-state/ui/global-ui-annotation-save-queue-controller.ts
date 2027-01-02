import { Deferred, Effect, Result } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { AccountChangedError } from "@/features/core/utils/require-current-account";
import { captureNoteDraft } from "./note-save-draft";
import {
  retrySingleUnsavedAnnotationSaveEffect,
  type SavedAnnotationRevision,
} from "./note-save-conflict";
import { SavedPdfIds } from "./saved-pdf-ids";
import { mergeUnsavedReferenceEntities } from "./note-save-draft-reconcile";
import { loadAndReconcileUnsavedAnnotationSaves } from "./note-save-draft-load";
import { ensureLeadingAnnotationSourceReference } from "./annotation-source-reference";
import type {
  QueuedAnnotationSave,
  ReferencedAnnotationSelector,
  SaveNoteToPageOptions,
  SaveNoteToPageRequest,
  SaveNoteToPageResult,
  UnsavedAnnotationSaveEntry,
} from "./annotation-save-types";
import type { OnboardingSubstepId } from "@app/common/features/onboarding/types";
import type {
  AnnotationEntity,
  ContentEntity,
} from "@app/common/features/page-interactions/types";
import type { JSONContent } from "@tiptap/core";
import { resolveOnboardingSubstepIdsForPendingSelectors } from "@/features/onboarding/utils/types";
import { failOnThrow } from "../utils/fail-on-throw";
import {
  resolveCachedContentEntityByAnyId,
  annotationReferencesSelectorTargetingContent,
} from "../utils/content-reference-cache";
import type { GlobalUIPartDeps } from "./global-ui-host";

type GlobalUIAnnotationSaveQueueControllerDeps = Pick<
  GlobalUIPartDeps,
  | "applyOptimisticNoteToCache"
  | "applyQueuedAnnotationSaveOptimisticState"
  | "applySavedUnsavedReferenceEntities"
  | "bgModules"
  | "buildOptimisticNoteEntity"
  | "buildReferencedContentUnsavedReferences"
  | "buildSelectorUnsavedReferences"
  | "buildSourceContentUnsavedReferenceForNoteSave"
  | "clearSourceContentUnsavedReferenceForNoteSave"
  | "collectReferencedSelectorsFromReferenceIds"
  | "emitSharedEvent"
  | "ensureValidContext"
  | "executeSaveNoteToPageRequest"
  | "getSavedEntityForUnsavedReference"
  | "rememberSavedPdf"
  | "getSignal"
  | "getState"
  | "getUnsavedAnnotationSaveEntries"
  | "hasUnsavedAnnotationSaveEntry"
  | "holdTab"
  | "keepDraftOfSlowSave"
  | "markOptimisticNotePersisted"
  | "markUnsavedAnnotationSaveMatched"
  | "plugins"
  | "removeUnsavedAnnotationSaveEntries"
  | "serverAnnotationSnapshots"
  | "services"
  | "setSharedState"
>;

/**
 * Queues the note saves: one save runs for each note at a time and the
 * latest edit waits. It also shows the saves that failed and retries them.
 */
export class GlobalUIAnnotationSaveQueueController {
  constructor(
    private readonly deps: GlobalUIAnnotationSaveQueueControllerDeps,
  ) {}

  private get state() {
    return this.deps.getState();
  }

  private get signal() {
    return this.deps.getSignal();
  }

  private key(ownerId: string, id: string) {
    return JSON.stringify([ownerId, id]);
  }

  private readonly savedPdfIds = new SavedPdfIds();
  private readonly matchedDraftKeys = new Set<string>();
  private readonly lastSavedRevisions = new Map<
    string,
    SavedAnnotationRevision
  >();

  private draftKey(ownerId: string, annotationId: string, savedAt: number) {
    return JSON.stringify([ownerId, annotationId, savedAt]);
  }

  resetAccount(): void {
    this.matchedDraftKeys.clear();
    this.lastSavedRevisions.clear();
    this.deps.serverAnnotationSnapshots.clear();
  }

  rememberSavedPdf = (draftId: string, savedId: string): void => {
    const ownerId = this.state.user?.id;
    if (!ownerId || draftId === savedId) return;
    this.savedPdfIds.remember(ownerId, draftId, savedId);
  };

  private lastSubmittedAt = 0;
  /** The create time links a waiting edit to its outbox row across account changes. */
  private readonly activeSaves = new Map<string, { createAt?: number }>();
  /** Active saves that no editor waits for. */
  private readonly slowSaves = new Set<string>();
  /** Counts the finished saves, so a slow draft read can see a newer save. */
  private finishedSaves = 0;
  private readonly lastFinishedSaves = new Map<string, number>();
  private queuedAnnotationSaves: Record<
    AnnotationEntity["id"],
    QueuedAnnotationSave | undefined
  > = {};

  async resolveOnboardingSubstepIdsForNoteSave(params: {
    newSelectors: ReferencedAnnotationSelector[];
    newReferenceContentIds: ContentEntity["id"][];
    targetContentId: ContentEntity["id"];
  }): Promise<OnboardingSubstepId[]> {
    const substepIds = resolveOnboardingSubstepIdsForPendingSelectors({
      newSelectors: params.newSelectors,
      getTargetUrl: (targetContentId) => {
        return this.state.contentEntities[targetContentId]?.url ?? null;
      },
    });

    if (substepIds.length > 0) {
      return substepIds;
    }

    const { currentUrl, isActiveOnboardingPage } =
      this.deps.plugins.onboarding.state;
    if (!currentUrl || !isActiveOnboardingPage) return [];
    const { resolveOnboardingFlowTargetFromUrl } =
      await import("@app/common/features/core/utils/onboarding/onboarding-flow");
    if (resolveOnboardingFlowTargetFromUrl(currentUrl) !== "web") return [];

    const hasReferencedWebHighlight = params.newReferenceContentIds.some(
      (referenceId) => {
        const entity = this.state.contentEntities[referenceId];

        return (
          entity?.type === "selector" &&
          entity.selector_type === "text_selector" &&
          entity.target_id === params.targetContentId
        );
      },
    );

    return hasReferencedWebHighlight ? ["annotation-web-highlight"] : [];
  }

  private applyUnsavedAnnotationSaveEntryToCache(
    entry: UnsavedAnnotationSaveEntry,
    referenceIds: ContentEntity["id"][],
  ): void {
    this.deps.setSharedState({
      contentEntities: mergeUnsavedReferenceEntities(
        this.state.contentEntities,
        entry.unsavedReferences,
      ),
    });

    this.deps.applyOptimisticNoteToCache({
      noteEntity: entry.noteEntity,
      targetContentId: entry.referenceCacheKey ?? entry.targetContentId,
      sourceContentId: entry.targetContentId,
      referenceIds,
      tagIds: entry.tag_ids,
    });
  }

  loadUnsavedAnnotationSavesFromLocalStorage = (): Promise<void> => {
    const load = loadAndReconcileUnsavedAnnotationSaves({
      deps: this.deps,
      finishedBeforeRead: this.finishedSaves,
      isEntryActiveOrNewer: (ownerId, annotationId, finishedBeforeRead) => {
        const key = this.key(ownerId, annotationId);
        return (
          this.activeSaves.has(key) ||
          (this.lastFinishedSaves.get(key) ?? 0) > finishedBeforeRead
        );
      },
      isLocallyMarkedMatched: (ownerId, entry) =>
        this.matchedDraftKeys.has(
          this.draftKey(ownerId, entry.annotationId, entry.savedAt),
        ),
      rememberLocallyMarkedMatched: (ownerId, entry) => {
        this.matchedDraftKeys.add(
          this.draftKey(ownerId, entry.annotationId, entry.savedAt),
        );
      },
      resolvedReferenceId: (ownerId, draftId) =>
        this.savedPdfIds.get(ownerId, draftId),
      applyEntry: (entry, referenceIds) =>
        this.applyUnsavedAnnotationSaveEntryToCache(entry, referenceIds),
    });
    return Effect.runPromise(load);
  };

  private reportRetryFailure(error: unknown) {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: {
        context: "global-ui-state:retry-note",
        errorClass: "red",
      },
    });
    this.deps.services.logger.error("Failed to retry unsaved annotation save", {
      error,
    });
  }

  retryUnsavedAnnotationSaves = (annotationIds?: AnnotationEntity["id"][]) => {
    const ownerId = this.state.user?.id;
    const signal = this.signal;
    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        const succeeded: string[] = [];
        const failed: string[] = [];
        const entries = yield* Effect.tryPromise({
          try: () => this.deps.getUnsavedAnnotationSaveEntries(),
          catch: (error) => error,
        }).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => this.reportRetryFailure(error)),
          ),
        );
        for (const entry of entries) {
          const id = entry.annotationId;
          if (
            !ownerId ||
            this.state.user?.id !== ownerId ||
            entry.noteEntity.user_id !== ownerId ||
            entry.matchedServerUpdatedAt !== undefined ||
            this.matchedDraftKeys.has(
              this.draftKey(ownerId, id, entry.savedAt),
            ) ||
            (annotationIds && !annotationIds.includes(id)) ||
            this.activeSaves.has(this.key(ownerId, id))
          )
            continue;
          const key = this.key(ownerId, id);
          this.activeSaves.set(
            key,
            entry.isUpdate ? {} : { createAt: entry.savedAt },
          );
          const result = yield* Effect.result(
            retrySingleUnsavedAnnotationSaveEffect({
              deps: this.deps,
              ownerId,
              entry,
              savedPdfId: this.savedPdfIds.get(ownerId, entry.targetContentId),
              isCurrent: () =>
                !signal.aborted &&
                this.state.user?.id === ownerId &&
                !this.queuedAnnotationSaves[key],
              releaseEditsBehind: () => this.releaseEditsBehind(key),
              rememberMatched: () => {
                this.matchedDraftKeys.add(
                  this.draftKey(ownerId, id, entry.savedAt),
                );
              },
              onServerRevisionSaved: (revision) => {
                this.lastSavedRevisions.set(key, revision);
              },
            }).pipe(failOnThrow, Effect.ensuring(this.finishSave(key))),
          );
          if (Result.isFailure(result)) {
            failed.push(id);
            this.reportRetryFailure(result.failure);
          } else if (result.success === "conflict") {
            failed.push(id);
          } else if (result.success === "succeeded") {
            succeeded.push(id);
          }
        }
        return { succeeded, failed };
      }),
    );
  };

  private enqueueLatestAnnotationSave(
    noteId: AnnotationEntity["id"],
    request: SaveNoteToPageRequest,
    answer: QueuedAnnotationSave["answer"],
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const key = this.key(request.ownerId, noteId);
      const previous = this.queuedAnnotationSaves[key];
      const releaseTab = this.deps.holdTab();
      this.queuedAnnotationSaves[key] = { request, answer, releaseTab };
      if (previous) {
        previous.releaseTab();
        yield* Deferred.succeed(previous.answer, noteId);
      }
      if (this.slowSaves.has(key)) yield* this.keepWaitingDraft(key);
    });
  }

  /** The active save is slow, so the edits behind it wait on this device. */
  private releaseEditsBehind(key: string): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.slowSaves.add(key);
      return this.keepWaitingDraft(key);
    });
  }

  /** An edit behind a slow save does not hold its editor or the tab either. */
  private keepWaitingDraft(key: string): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const waiting = this.queuedAnnotationSaves[key];
      const draft = waiting?.request.draft;
      if (!draft) return;
      if (
        !(yield* this.deps.keepDraftOfSlowSave(draft, { keepsPageData: true }))
      )
        return;
      waiting.releaseTab();
      yield* Deferred.succeed(waiting.answer, draft.annotationId);
    });
  }

  private finishSave(id: string): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const savedRevision = this.lastSavedRevisions.get(id);
      this.lastSavedRevisions.delete(id);
      this.activeSaves.delete(id);
      this.slowSaves.delete(id);
      this.lastFinishedSaves.set(id, ++this.finishedSaves);
      const queued = this.queuedAnnotationSaves[id];
      if (!queued) return;
      delete this.queuedAnnotationSaves[id];
      queued.releaseTab();
      const nextRequest = savedRevision
        ? {
            ...queued.request,
            isUpdate: true,
            resolvedBaseRevision: savedRevision,
            ...(queued.request.draft &&
            (queued.request.isCurrent() ||
              queued.request.draft.baseUpdatedAt === undefined) &&
            savedRevision.updatedAt !== undefined
              ? {
                  draft: {
                    ...queued.request.draft,
                    isUpdate: true,
                    baseUpdatedAt: savedRevision.updatedAt,
                    ...(savedRevision.updatedAtIso
                      ? { baseUpdatedAtIso: savedRevision.updatedAtIso }
                      : { baseUpdatedAtIso: undefined }),
                  },
                }
              : {}),
          }
        : queued.request;
      const exit = yield* Effect.exit(
        this.runAnnotationSaveRequest(nextRequest),
      );
      yield* Deferred.done(queued.answer, exit);
    });
  }

  /**
   * Ends when the server has stored the note. A save with a new page or a video
   * range can take minutes, so it ends when a local copy of the text is stored.
   * It then continues, and a failure keeps the copy and shows a message.
   */
  saveNoteToPage = (
    note: JSONContent,
    targetContentId: ContentEntity["id"],
    pregeneratedId?: AnnotationEntity["id"],
    isUpdate?: boolean,
    options?: SaveNoteToPageOptions,
  ): Promise<SaveNoteToPageResult> =>
    runBoundaryEffect(
      this.saveNote({
        note,
        targetContentId,
        pregeneratedId,
        isUpdate,
        options,
      }),
    );

  private saveNote(
    submitted: Pick<
      SaveNoteToPageRequest,
      "note" | "targetContentId" | "pregeneratedId" | "isUpdate" | "options"
    >,
  ): Effect.Effect<SaveNoteToPageResult, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (!this.deps.ensureValidContext()) {
        return;
      }
      const ownerId = this.state.user?.id;
      if (!ownerId) return yield* Effect.fail(new AccountChangedError());
      const { note, targetContentId, pregeneratedId, isUpdate, options } =
        this.savedPdfIds.applyTo(ownerId, submitted);
      const normalizedNote =
        options?.skipAutoSourceReference === true ||
        annotationReferencesSelectorTargetingContent(this.state, {
          note,
          targetContentId,
        })
          ? note
          : ensureLeadingAnnotationSourceReference({
              note,
              targetContentId,
              targetEntity: resolveCachedContentEntityByAnyId(
                this.state,
                targetContentId,
              ),
            });

      const signal = this.signal;
      this.lastSubmittedAt = Math.max(Date.now(), this.lastSubmittedAt + 1);
      const key =
        pregeneratedId == null ? undefined : this.key(ownerId, pregeneratedId);
      const answer = yield* Deferred.make<SaveNoteToPageResult, unknown>();
      const request: SaveNoteToPageRequest = {
        ownerId,
        submittedAt: this.lastSubmittedAt,
        isCurrent: () =>
          !signal.aborted &&
          this.state.user?.id === ownerId &&
          (key == null || !this.queuedAnnotationSaves[key]),
        onDraftKept: (noteId) =>
          Deferred.succeed(answer, noteId).pipe(
            Effect.andThen(
              key == null ? Effect.void : this.releaseEditsBehind(key),
            ),
          ),
        onServerRevisionSaved:
          key == null
            ? undefined
            : (revision) => {
                this.lastSavedRevisions.set(key, revision);
              },
        note: normalizedNote,
        targetContentId,
        pregeneratedId,
        isUpdate,
        options,
      };

      if (key != null && pregeneratedId != null && this.activeSaves.has(key)) {
        const draft = captureNoteDraft(this.deps, request, pregeneratedId);
        const createAt = this.activeSaves.get(key)?.createAt;
        if (draft.isUpdate && createAt !== undefined) {
          draft.queuedBehindCreateAt = createAt;
        }
        this.deps.applyQueuedAnnotationSaveOptimisticState(
          request,
          pregeneratedId,
        );
        yield* this.enqueueLatestAnnotationSave(
          pregeneratedId,
          { ...request, draft },
          answer,
        );
      } else {
        // The accepted save outlives its caller, which can have an answer already.
        yield* this.runAnnotationSaveRequest(request).pipe(
          Effect.onExit((exit) => Deferred.done(answer, exit)),
          Effect.forkDetach({ startImmediately: true, uninterruptible: true }),
        );
      }
      return yield* Deferred.await(answer);
    });
  }

  private runAnnotationSaveRequest(
    request: SaveNoteToPageRequest,
  ): Effect.Effect<SaveNoteToPageResult, unknown> {
    const id =
      request.pregeneratedId == null
        ? undefined
        : this.key(request.ownerId, request.pregeneratedId);
    if (id != null)
      this.activeSaves.set(
        id,
        request.isUpdate ? {} : { createAt: request.submittedAt },
      );
    // A step that throws must also end the save, so that the next one starts.
    const write = failOnThrow(
      this.deps.executeSaveNoteToPageRequest(
        // A waiting edit can start after the server chose the ID of its page.
        this.savedPdfIds.applyTo(request.ownerId, request),
      ),
    );
    return id == null
      ? write
      : write.pipe(Effect.ensuring(this.finishSave(id)));
  }
}
