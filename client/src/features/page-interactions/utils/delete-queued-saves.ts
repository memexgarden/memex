import { Cause, Effect, Exit } from "effect";
import { isUnprocessedCloudRequest } from "@/features/core/utils/is-rejected-cloud-request";
import type { QueuedSaveRequest } from "@/features/save-outbox/storage/types";
import type { DeleteContentEntityOutput } from "@app/common/features/page-interactions/handlers/types";
import { getContentEntityUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import { withoutPageSaves } from "./without-page-saves";
import type { PageInteractionsBackgroundDeps } from "./operation-context";
import {
  clearSavedRequest,
  holdSaveRequest,
  reportFailure,
  withAnnotationWrite,
} from "./save-outbox";

type Deps = PageInteractionsBackgroundDeps;
type Send = Effect.Effect<DeleteContentEntityOutput, unknown>;

function annotationIdOf({ payload }: QueuedSaveRequest) {
  return "data" in payload && "id" in payload.data
    ? payload.data.id
    : undefined;
}

function refersTo({ payload }: QueuedSaveRequest, contentId: string) {
  return (
    "relatedContentIds" in payload &&
    Boolean(payload.relatedContentIds?.includes(contentId))
  );
}

/**
 * Removes the queued saves before the delete is sent. They come back if the
 * delete was not sent or the server refused it. After a lost answer they stay
 * away, because the delete can have worked.
 */
function sendWithoutQueuedSaves(
  deps: Deps,
  { rows, send }: { rows: QueuedSaveRequest[]; send: Send },
  removePages?: (
    undo: Effect.Effect<unknown, unknown>[],
  ) => Effect.Effect<unknown, unknown>,
) {
  const outbox = deps.storage.saveOutbox;
  const removed = new Map<string | undefined, QueuedSaveRequest>();
  const undo: Effect.Effect<unknown, unknown>[] = [];
  const restore = Effect.suspend(() =>
    Effect.forEach(
      [
        ...undo,
        ...Array.from(removed.values(), (row) =>
          outbox.enqueueSaveRequest({ ...row, now: row.createdAt }),
        ),
      ],
      (work) =>
        work.pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() =>
              reportFailure(
                deps,
                "page-interactions:restore-queued-saves",
                Cause.squash(cause),
              ),
            ),
          ),
        ),
    ),
  );
  return Effect.gen(function* () {
    // The oldest save of a note goes first, so the map keeps the newest one.
    yield* Effect.forEach(rows.toReversed(), (row) =>
      Effect.gen(function* () {
        const annotationId = annotationIdOf(row);
        removed.delete(annotationId);
        yield* outbox.deleteSaveRequest(row.id);
        removed.set(annotationId, row);
      }),
    ).pipe(Effect.tapCause(() => restore));
    if (removePages)
      yield* removePages(undo).pipe(Effect.tapCause(() => restore));
    return yield* send.pipe(
      Effect.tapError((error) =>
        isUnprocessedCloudRequest(error) ? restore : Effect.void,
      ),
    );
  });
}

function removeDrafts(
  deps: Deps,
  params: { userId: string; annotationIds: string[]; pageId?: string },
) {
  return Effect.gen(function* () {
    // The note is gone on the server, so a draft error must not fail the delete.
    const removed = yield* Effect.exit(
      deps.annotationBackups.removeDeletedDrafts(params),
    );
    if (Exit.isFailure(removed))
      reportFailure(
        deps,
        "page-interactions:clear-deleted-drafts",
        Cause.squash(removed.cause),
      );
  });
}

/** Deletes a note so that no queued save or draft can bring it back. */
export function deleteNoteAndQueuedSaves(
  deps: Deps,
  params: { userId: string; annotationId: string; send: Send },
) {
  const { userId, annotationId, send } = params;
  return withAnnotationWrite(deps, { userId, annotationId }, (rows) =>
    Effect.gen(function* () {
      const result = yield* sendWithoutQueuedSaves(deps, { rows, send });
      yield* removeDrafts(deps, { userId, annotationIds: [annotationId] });
      return result;
    }),
  );
}

function withoutQueuedPageRequests(
  deps: Deps,
  params: {
    userId: string;
    pageId: string;
    send: Send;
    rows: QueuedSaveRequest[];
  },
): Send {
  return Effect.gen(function* () {
    const { userId, pageId } = params;
    const { saveOutbox, pageInteractions } = deps.storage;
    const scope = {
      userId,
      publicOrigin: deps.services.runtimeConfig.publicOrigin,
    };
    const rows = yield* saveOutbox.listContentSaves(scope);
    if (
      !rows.some(
        ({ payload }) =>
          "items" in payload ||
          ("data" in payload && "url" in payload.data && payload.data.url),
      )
    )
      return yield* sendWithoutQueuedSaves(deps, params);

    const contentId = yield* Effect.tryPromise({
      try: () =>
        pageInteractions.findContentEntityId(pageId, { user_id: userId }),
      catch: (error) => error,
    });
    if (!contentId) return yield* sendWithoutQueuedSaves(deps, params);
    const [page] = yield* Effect.tryPromise({
      try: () =>
        pageInteractions.getContentEntitiesByIds([contentId], {
          user_id: userId,
        }),
      catch: (error) => error,
    });
    const url =
      page &&
      (page.url || getContentEntityUrl(page, deps.services.runtimeConfig));
    if (!url) return yield* sendWithoutQueuedSaves(deps, params);
    const normalizedUrl = normalizeUrl(url);

    // Take locks in the same order when two pages share several batches.
    const ids = rows
      .filter(
        (row) =>
          row.functionName === "save-content-entity" &&
          withoutPageSaves(row.payload, normalizedUrl) !== row.payload,
      )
      .map(({ id }) => id)
      .sort();
    const remove = (undo: Effect.Effect<unknown, unknown>[]) =>
      Effect.forEach(ids, (id) =>
        Effect.gen(function* () {
          // A replay can have finished part of the batch while we waited.
          const row = yield* saveOutbox.getSaveRequest(id);
          if (row?.functionName !== "save-content-entity") return;
          const payload = withoutPageSaves(row.payload, normalizedUrl);
          if (payload === row.payload) return;
          yield* saveOutbox.rewriteContentSave({
            ...scope,
            id,
            rewrite: () => payload,
          });
          undo.push(
            payload === null
              ? saveOutbox.enqueueSaveRequest({ ...row, now: row.createdAt })
              : saveOutbox.rewriteContentSave({
                  ...scope,
                  id,
                  rewrite: () => row.payload,
                }),
          );
        }),
      );
    const work = sendWithoutQueuedSaves(deps, params, remove);
    return yield* ids.reduceRight<Send>(
      (next, id) => holdSaveRequest(deps, id, next),
      work,
    );
  });
}

export function deletePageAndQueuedSaves(
  deps: Deps,
  params: { userId: string; pageId: string; send: Send },
) {
  const { userId, pageId, send } = params;
  const list = () =>
    deps.storage.saveOutbox.listAnnotationRequests({
      userId,
      publicOrigin: deps.services.runtimeConfig.publicOrigin,
    });
  const deletePage = Effect.gen(function* () {
    const rows = yield* list();
    const ofPage = rows.filter((row) => refersTo(row, pageId));
    const result = yield* withoutQueuedPageRequests(deps, {
      userId,
      pageId,
      rows: ofPage,
      send,
    });
    const deletedIds = new Set(result.deletedAnnotationContentIds);
    for (const row of rows) {
      const id = annotationIdOf(row);
      if (id !== undefined && deletedIds.has(id) && !ofPage.includes(row))
        yield* clearSavedRequest(deps, row.id);
    }
    const queuedIds = ofPage.flatMap((row) => annotationIdOf(row) ?? []);
    yield* removeDrafts(deps, {
      userId,
      pageId,
      annotationIds: [...deletedIds, ...queuedIds],
    });
    return result;
  });
  return Effect.gen(function* () {
    // Only the server knows all notes of the page, so no queued note may be
    // replayed until it answers. The sorted order prevents a deadlock.
    const ids = new Set(
      (yield* list()).flatMap((row) => annotationIdOf(row) ?? []),
    );
    return yield* [...ids]
      .sort()
      .reduce<Send>(
        (work, annotationId) =>
          withAnnotationWrite(deps, { userId, annotationId }, () => work),
        deletePage,
      );
  });
}
