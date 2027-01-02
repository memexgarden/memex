import { Effect } from "effect";
import { STALE_ANNOTATION_CONFLICT_ERROR_CODE } from "@app/common/features/annotations/types";
import type { SaveContentInput } from "@app/common/features/page-interactions/handlers/types";
import type { QueuedSaveRequest } from "@/features/save-outbox/storage/types";
import type { PageInteractionsBackgroundDeps } from "./operation-context";

/**
 * Copies a conflicted annotation save from the outbox into unsaved annotation
 * drafts so the user can view or copy their local edit on reload.
 */
export function preserveConflictedOutboxAnnotationDraft(params: {
  deps: PageInteractionsBackgroundDeps;
  userId: string;
  annotationId: string | undefined;
  errorCode: string | undefined;
  request: QueuedSaveRequest;
  onError: (error: unknown) => void;
}): Effect.Effect<void> {
  const { deps, userId, annotationId, errorCode, request, onError } = params;
  if (
    errorCode !== STALE_ANNOTATION_CONFLICT_ERROR_CODE ||
    !annotationId ||
    !("data" in request.payload) ||
    !deps.annotationBackups.preserveConflictedDraft
  ) {
    return Effect.void;
  }
  const payload = request.payload as SaveContentInput;
  const data = payload.data as {
    content?: unknown;
    text?: string;
    private?: boolean;
    tag_ids?: string[];
  };
  const targetContentId =
    payload.sourcePage?.contentId ??
    payload.relatedContentIds?.[0] ??
    annotationId;
  const expected = payload.expectedUpdatedAt;
  const baseUpdatedAtIso = typeof expected === "string" ? expected : undefined;
  const baseUpdatedAt =
    typeof expected === "number"
      ? expected
      : baseUpdatedAtIso
        ? Date.parse(baseUpdatedAtIso)
        : undefined;
  return deps.annotationBackups
    .preserveConflictedDraft({
      userId,
      annotationId,
      savedAt: request.createdAt,
      targetContentId,
      content: data.content,
      text: typeof data.text === "string" ? data.text : undefined,
      isPrivate: data.private === true,
      tagIds: payload.tag_ids ?? data.tag_ids,
      relatedContentIds: payload.relatedContentIds,
      isUpdate: expected !== null && expected !== undefined,
      ...(baseUpdatedAt !== undefined && Number.isFinite(baseUpdatedAt)
        ? { baseUpdatedAt }
        : {}),
      ...(baseUpdatedAtIso ? { baseUpdatedAtIso } : {}),
    })
    .pipe(
      Effect.catch((backupError) => Effect.sync(() => onError(backupError))),
    );
}
