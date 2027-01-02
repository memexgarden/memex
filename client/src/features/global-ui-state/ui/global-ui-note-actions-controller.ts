import { Effect } from "effect";
import {
  parseUpdatedAtIso,
  sameJsonValue,
} from "@app/common/features/annotations/types";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtGlobalUIState } from "../types";
import type {
  AnnotationEntity,
  SelectorEntity,
  ContentEntityReference,
} from "@app/common/features/page-interactions/types";
import { filterContentEntityReferences } from "@app/common/features/page-interactions/types";
import { emitErrorToContentScript } from "@/features/core/live/content-script/events";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import {
  getAnnotationReferenceIds,
  getCachedReferencesForEntity,
  isSelectorReferencedByAnotherCachedEntity,
  resolveCachedContentEntityByAnyId,
} from "../utils/content-reference-cache";
import { trackAccount } from "@/features/core/utils/track-account";
import { failOnThrow } from "../utils/fail-on-throw";
import type { GlobalUIPartDeps } from "./global-ui-host";

type GlobalUINoteActionsControllerDeps = Pick<
  GlobalUIPartDeps,
  | "addAnnotationAwaitingReadConfirmation"
  | "bgModules"
  | "closedViewUpdates"
  | "deletedContent"
  | "emitSharedEvent"
  | "ensureValidContext"
  | "events"
  | "forgetAnnotationAwaitingReadConfirmation"
  | "getState"
  | "plugins"
  | "reportContentProcessingError"
  | "services"
  | "setSharedState"
  | "withTabBlockingEffect"
>;

/**
 * Changes the privacy of a note and deletes notes, with an optimistic cache
 * update that rolls back when the request fails.
 */
export class GlobalUINoteActionsController {
  /**
   * The privacy that the server confirmed for each note with a running
   * change. The value in the cache can be a choice that is refused later.
   */
  private readonly privacyChanges = new Map<
    AnnotationEntity["id"],
    {
      confirmed: {
        isPrivate: boolean;
        updatedAt: number;
        updatedAtIso?: string;
      };
      newestChange: symbol;
      running: number;
    }
  >();

  constructor(private readonly deps: GlobalUINoteActionsControllerDeps) {}

  private get state() {
    return this.deps.getState();
  }

  setNotePrivate = async (
    noteId: AnnotationEntity["id"],
    isPrivate: boolean,
    _options?: {
      sharedResourceId?: string;
    },
  ): Promise<void> => {
    if (!this.deps.ensureValidContext()) {
      return;
    }

    return Effect.runPromise(
      this.deps.withTabBlockingEffect(
        Effect.gen({ self: this }, function* () {
          const annotation = this.state.contentEntities[noteId];
          if (annotation?.type !== "annotation")
            return yield* Effect.fail(new Error("Note not found"));

          const userId = this.state.user?.id;
          const changedAt = Date.now();
          const change = Symbol(noteId);
          const changes = this.privacyChanges.get(noteId) ?? {
            confirmed: {
              isPrivate: (annotation as AnnotationEntity).private === true,
              updatedAt: annotation.updated_at,
              updatedAtIso: parseUpdatedAtIso(annotation.updated_at_iso),
            },
            newestChange: change,
            running: 0,
          };
          changes.newestChange = change;
          changes.running += 1;
          this.privacyChanges.set(noteId, changes);
          const showPrivacy = (
            value: boolean,
            updatedAt: number,
            updatedAtIso?: string,
          ) => {
            // The note or the account can change while the request runs.
            if (this.state.user?.id !== userId) return;
            const current = this.state.contentEntities[noteId];
            if (current?.type !== "annotation") return;
            const next: AnnotationEntity = {
              ...current,
              updated_at: updatedAt,
            };
            if (updatedAtIso !== undefined) next.updated_at_iso = updatedAtIso;
            else delete next.updated_at_iso;
            if (value) next.private = true;
            else delete next.private;
            this.deps.setSharedState({
              contentEntities: {
                ...this.state.contentEntities,
                [noteId]: next,
              },
            });
          };
          showPrivacy(isPrivate, changedAt, undefined);

          yield* Effect.tryPromise({
            try: () =>
              this.deps.bgModules.pageInteractions.setAnnotationPrivate({
                annotationId: noteId,
                isPrivate,
                expectedUserId: userId,
              }),
            catch: (error) => error,
          }).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                const record =
                  result && typeof result === "object"
                    ? (result as {
                        previousUpdatedAtIso?: unknown;
                        updatedAt?: unknown;
                        updatedAtIso?: unknown;
                        content?: unknown;
                        tagIds?: unknown;
                        relatedContentIds?: unknown;
                      })
                    : undefined;
                const previousUpdatedAtIso = parseUpdatedAtIso(
                  record?.previousUpdatedAtIso,
                );
                const serverUpdatedAtIso = parseUpdatedAtIso(
                  record?.updatedAtIso,
                );
                const serverUpdatedAt =
                  typeof record?.updatedAt === "number" &&
                  Number.isFinite(record.updatedAt)
                    ? record.updatedAt
                    : serverUpdatedAtIso
                      ? Date.parse(serverUpdatedAtIso)
                      : undefined;
                const serverTagIds = Array.isArray(record?.tagIds)
                  ? record.tagIds.filter(
                      (id): id is string => typeof id === "string",
                    )
                  : undefined;
                const serverRelatedIds = Array.isArray(
                  record?.relatedContentIds,
                )
                  ? record.relatedContentIds.filter(
                      (id): id is string => typeof id === "string",
                    )
                  : undefined;
                const current = this.state.contentEntities[noteId];
                const sameIdSet = (
                  left: readonly string[] | undefined,
                  right: readonly string[] | undefined,
                ): boolean => {
                  const a = new Set(left ?? []);
                  const b = new Set(right ?? []);
                  return a.size === b.size && [...a].every((id) => b.has(id));
                };
                const cachedRelatedIds =
                  current?.type === "annotation"
                    ? [
                        ...new Set(
                          (
                            getCachedReferencesForEntity(this.state, noteId)
                              ?.contentEntityIds ?? []
                          )
                            .filter(
                              (ref) =>
                                ref.type !== "reply" && ref.type !== "quote",
                            )
                            .map((ref) => ref.id)
                            .filter((id) => id !== noteId),
                        ),
                      ]
                    : [];
                const cachedRelatedIdSet = new Set(cachedRelatedIds);
                const serverRelatedIdSet = new Set(serverRelatedIds ?? []);
                // prepareAnnotationSave also links each highlight's page on the
                // server, while the optimistic note cache lists only the highlight.
                const pageIdsOfCachedHighlights = new Set(
                  cachedRelatedIds.flatMap((id) => {
                    const entity = resolveCachedContentEntityByAnyId(
                      this.state,
                      id,
                    );
                    if (entity?.type !== "selector") return [];
                    const page = resolveCachedContentEntityByAnyId(
                      this.state,
                      entity.target_id,
                    );
                    if (page) return page.type !== "selector" ? [page.id] : [];
                    return typeof entity.target_id === "string" &&
                      entity.target_id.length > 0
                      ? [entity.target_id]
                      : [];
                  }),
                );
                const relatedIdsMatch =
                  serverRelatedIds !== undefined &&
                  cachedRelatedIds.every((id) => serverRelatedIdSet.has(id)) &&
                  serverRelatedIds.every(
                    (id) =>
                      cachedRelatedIdSet.has(id) ||
                      pageIdsOfCachedHighlights.has(id),
                  );
                const revisionMatchesBeforeToggle =
                  previousUpdatedAtIso !== undefined &&
                  (changes.confirmed.updatedAtIso !== undefined
                    ? previousUpdatedAtIso === changes.confirmed.updatedAtIso
                    : Date.parse(previousUpdatedAtIso) ===
                      changes.confirmed.updatedAt);
                const serverMatchesCache =
                  record !== undefined &&
                  "content" in record &&
                  serverTagIds !== undefined &&
                  revisionMatchesBeforeToggle &&
                  current?.type === "annotation" &&
                  sameJsonValue(
                    record.content ?? null,
                    current.content ?? null,
                  ) &&
                  sameIdSet(serverTagIds, current.tag_ids) &&
                  relatedIdsMatch;
                if (serverMatchesCache && serverUpdatedAt !== undefined) {
                  changes.confirmed = {
                    isPrivate,
                    updatedAt: serverUpdatedAt,
                    updatedAtIso: serverUpdatedAtIso,
                  };
                } else {
                  changes.confirmed = {
                    ...changes.confirmed,
                    isPrivate,
                  };
                }
                if (
                  changes.newestChange === change &&
                  current?.type === "annotation" &&
                  current.updated_at === changedAt
                ) {
                  if (serverMatchesCache && serverUpdatedAt !== undefined) {
                    showPrivacy(isPrivate, serverUpdatedAt, serverUpdatedAtIso);
                  } else {
                    // Server state differs (or was not proven unchanged); keep
                    // the pre-toggle base revision so editing stale state conflicts.
                    showPrivacy(
                      isPrivate,
                      changes.confirmed.updatedAt,
                      changes.confirmed.updatedAtIso,
                    );
                  }
                }
              }),
            ),
            Effect.tapError((error) =>
              Effect.sync(() => {
                // A newer choice of the person stays in view.
                if (changes.newestChange === change) {
                  this.deps.closedViewUpdates.apply(() => {
                    const { confirmed } = changes;
                    const current = this.state.contentEntities[noteId];
                    const keepChangedAt = current?.updated_at === changedAt;
                    showPrivacy(
                      confirmed.isPrivate,
                      keepChangedAt
                        ? confirmed.updatedAt
                        : (current?.updated_at ?? changedAt),
                      keepChangedAt
                        ? confirmed.updatedAtIso
                        : parseUpdatedAtIso(current?.updated_at_iso),
                    );
                  });
                }
                this.deps.reportContentProcessingError(
                  error,
                  "set-note-private",
                );
                // oxlint-disable-next-line architecture/logic-signal -- Rule W: the privacy write runs to the end after cleanup, so its failure is still reported.
                this.deps.events.emitDetached({
                  type: "showError",
                  errorCategory: "red",
                  message:
                    "Error saving note privacy: " + (error as Error).message,
                } as ExtUIEvent);
              }),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                changes.running -= 1;
                if (
                  changes.running === 0 &&
                  this.privacyChanges.get(noteId) === changes
                )
                  this.privacyChanges.delete(noteId);
              }),
            ),
          );
        }),
      ),
    );
  };

  deleteAnnotation = async (id: AnnotationEntity["id"]): Promise<void> => {
    if (!this.deps.ensureValidContext()) {
      return;
    }
    return Effect.runPromise(
      this.deps.withTabBlockingEffect(this.deleteCachedAnnotation(id)),
    );
  };

  /** Removes the note from the cache first. A failed delete shows it again. */
  private deleteCachedAnnotation(
    id: AnnotationEntity["id"],
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const userId = this.state.user?.id;
      const isSameAccount = trackAccount(() => this.state);
      yield* failOnThrow(
        Effect.gen({ self: this }, function* () {
          const { removedIds, restore } = this.removeAnnotationFromCache(id);
          this.deps.deletedContent.startDelete(removedIds);
          yield* Effect.tryPromise({
            try: () =>
              this.deps.bgModules.pageInteractions.deleteAnnotation({
                annotationContentId: id,
                expectedUserId: userId,
              }),
            catch: (error) => error,
          }).pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                this.deps.deletedContent.cancelDelete(removedIds);
                if (isSameAccount()) this.deps.closedViewUpdates.apply(restore);
              }),
            ),
          );
          this.deps.deletedContent.finishDelete(removedIds);
        }),
      ).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            this.deps.reportContentProcessingError(error, "delete-annotation");
            if (!isSameAccount()) return;
            emitErrorToContentScript({
              logger: this.deps.services.logger,
              // The host gives the Logic event emitter with a narrower type.
              events: this.deps.events as EventEmitter<ExtUIEvent>,
              message: "Error deleting note: " + (error as Error).message,
              errorCategory: "red",
            });
          }),
        ),
      );
    }).pipe(Effect.uninterruptible);
  }

  private removeAnnotationFromCache(id: AnnotationEntity["id"]): {
    removedIds: string[];
    restore: () => void;
  } {
    const pageId = this.state.currentContentEntity;
    const contentEntities = { ...this.state.contentEntities };
    const annotation = contentEntities[id];
    delete contentEntities[id];
    const wasAwaitingConfirmation =
      this.deps.forgetAnnotationAwaitingReadConfirmation(id);

    const referencesByContentEntityId: ExtGlobalUIState["referencesByContentEntityId"] =
      { ...this.state.referencesByContentEntityId };
    const removedReferences: Array<{
      contentId: string;
      index: number;
      reference: ContentEntityReference;
    }> = [];
    for (const [contentId, refs] of Object.entries(
      referencesByContentEntityId,
    )) {
      const index = refs.contentEntityIds.findIndex(
        (reference) => reference.id === id,
      );
      if (index >= 0) {
        removedReferences.push({
          contentId,
          index,
          reference: refs.contentEntityIds[index],
        });
        referencesByContentEntityId[contentId] = {
          ...refs,
          contentEntityIds: filterContentEntityReferences(
            refs.contentEntityIds,
            (reference) => reference.id !== id,
          ),
        };
      }
    }

    const removedSelectors: SelectorEntity[] = [];
    const annotationReferenceIds =
      annotation?.type === "annotation"
        ? getAnnotationReferenceIds(this.state, annotation)
        : [];
    for (const selectorId of annotationReferenceIds) {
      const referencedEntity = contentEntities[selectorId];
      if (
        referencedEntity?.type !== "selector" ||
        isSelectorReferencedByAnotherCachedEntity(this.state, {
          selectorId,
          deletedAnnotationId: id,
          contentEntities,
          referencesByContentEntityId,
        })
      ) {
        continue;
      }
      removedSelectors.push(referencedEntity);
      this.deps.emitSharedEvent({
        type: "removeHighlight",
        contentId: selectorId,
      });
      delete contentEntities[selectorId];
    }

    this.deps.setSharedState({
      contentEntities,
      referencesByContentEntityId,
    });

    const restore = () => {
      const currentEntities: ExtGlobalUIState["contentEntities"] = {
        ...this.state.contentEntities,
      };
      const currentReferences: ExtGlobalUIState["referencesByContentEntityId"] =
        { ...this.state.referencesByContentEntityId };
      if (annotation && !currentEntities[id]) {
        currentEntities[id] = annotation;
      }
      if (wasAwaitingConfirmation) {
        this.deps.addAnnotationAwaitingReadConfirmation(id);
      }
      for (const selector of removedSelectors) {
        currentEntities[selector.id] ??= selector;
      }
      for (const { contentId, index, reference } of removedReferences) {
        const refs = currentReferences[contentId];
        if (!refs || refs.contentEntityIds.some((item) => item.id === id)) {
          continue;
        }
        const contentEntityIds = [...refs.contentEntityIds];
        contentEntityIds.splice(index, 0, reference);
        currentReferences[contentId] = {
          ...refs,
          contentEntityIds,
        };
      }
      this.deps.setSharedState({
        contentEntities: currentEntities,
        referencesByContentEntityId: currentReferences,
      });
      if (
        removedSelectors.length > 0 &&
        this.state.currentContentEntity === pageId
      ) {
        void this.deps.plugins.highlightAnchoring
          .renderHighlights(removedSelectors)
          .catch((renderError) => {
            this.deps.reportContentProcessingError(
              renderError,
              "restore-deleted-note-highlights",
            );
          });
      }
    };
    return { removedIds: [id, ...removedSelectors.map((s) => s.id)], restore };
  }
}
