import { Effect } from "effect";
import type { SaveContentInput } from "@app/common/features/page-interactions/handlers/types";
import { ContentProcessingPendingError } from "../../content-processing/types";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { attempt } from "../../core/utils/attempt";
import { getErrorMessage } from "../../core/utils/error-message";
import { isSaveContentUrlInput } from "../../core/utils/is-save-content-url-input";
import type { SaveContentInputInternal } from "../logic/types";
import type { SaveContentItemInput } from "./save-content-entity-shared";
import { remapAnnotationContentReferenceIds } from "./remap-annotation-content-reference-ids";

export function replaceContentId<Input extends SaveContentInput>(
  payload: Input,
  from: string,
  to: string,
): Input {
  const replace = (id: string) => (id === from ? to : id);
  return {
    ...payload,
    data:
      payload.data.type === "annotation" && payload.data.content
        ? {
            ...payload.data,
            content: remapAnnotationContentReferenceIds(
              payload.data.content,
              new Map([[from, to]]),
            ),
          }
        : payload.data.type === "selector" && payload.data.target_id === from
          ? { ...payload.data, target_id: to }
          : payload.data,
    ...(payload.sourcePage?.contentId === from
      ? { sourcePage: { ...payload.sourcePage, contentId: to } }
      : {}),
    ...(payload.sourceContentId === from ? { sourceContentId: to } : {}),
    ...(payload.relatedContentIds
      ? { relatedContentIds: payload.relatedContentIds.map(replace) }
      : {}),
    ...(payload.unsavedReferences
      ? {
          unsavedReferences: payload.unsavedReferences.map((reference) =>
            reference.entity?.type === "selector" &&
            "target_id" in reference.entity &&
            reference.entity.target_id === from
              ? { ...reference, entity: { ...reference.entity, target_id: to } }
              : reference,
          ),
        }
      : {}),
  };
}

/**
 * Waits for the request that the save names, and gives the payload the ID of
 * its content. Each try does this again, so a note works once its page does.
 */
export function resolveSaveAfterRequest(params: {
  payload: SaveContentItemInput | SaveContentInputInternal;
  deps: FunctionHandlerDeps;
  waitForRequestMs?: number;
}): Effect.Effect<SaveContentItemInput | SaveContentInputInternal, unknown> {
  const { payload, deps } = params;
  if (isSaveContentUrlInput(payload) || !payload.afterRequest) {
    return Effect.succeed(payload);
  }
  const { afterRequest, ...save } = payload;
  const { contentProcessing } = deps.pageInteractionsRuntimeWorkflow;
  return Effect.gen(function* () {
    yield* attempt(() =>
      contentProcessing.waitForContentProcessingStage({
        deps,
        requestId: afterRequest.requestId,
        stage: "fetch",
        timeoutMs: params.waitForRequestMs,
      }),
    ).pipe(
      Effect.catch((cause) =>
        cause instanceof ContentProcessingPendingError
          ? Effect.fail(cause)
          : Effect.promise(() => getErrorMessage(cause)).pipe(
              Effect.flatMap((message) =>
                Effect.fail(
                  new Error(
                    `The page of this item could not be saved: ${message}`,
                    { cause },
                  ),
                ),
              ),
            ),
      ),
    );
    const request = yield* attempt(() =>
      contentProcessing.loadContentProcessingRequest({
        deps,
        requestId: afterRequest.requestId,
      }),
    );
    if (!request?.content_entity_id || request.user_id !== deps.userId) {
      return yield* Effect.fail(
        new Error("The page of this item is not in the library"),
      );
    }
    return replaceContentId(
      save,
      afterRequest.contentId,
      request.content_entity_id,
    );
  });
}
