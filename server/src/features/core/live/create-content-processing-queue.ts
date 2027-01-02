import { ContentProcessingQueueLogic } from "~/features/content-processing/logic/content-processing-queue-logic";
import { observeOpenRouterFailures } from "~/features/content-processing/utils/provider-failure";
import { isTransientTransportError } from "~/features/open-router/utils/transport-retry";
import { getContentEmbeddingConcurrency } from "~/features/search/utils/content-embedding-concurrency";
import type { FunctionHandlerDeps } from "../handlers/types";
import { attempt } from "../utils/attempt";
import { createStageOperations } from "./content-processing-stages";
import { SOURCES_WITHOUT_SAVE } from "./newer-save";

export function createContentProcessingQueueLogic({
  services,
  createItemDeps,
  setPendingWork,
}: {
  services: FunctionHandlerDeps["services"];
  createItemDeps: (item: {
    userId: string | null;
    services: FunctionHandlerDeps["services"];
    onAuthorWait?: () => void;
  }) => FunctionHandlerDeps;
  setPendingWork: (hasPendingWork: boolean) => void;
}): ContentProcessingQueueLogic {
  const { storage } = createItemDeps({ userId: null, services });
  return new ContentProcessingQueueLogic({
    storage,
    services,
    // One item embeds many chunks, which share the same limit.
    concurrency: getContentEmbeddingConcurrency(
      services.contentEmbeddingConcurrency,
    ),
    excludedSources: SOURCES_WITHOUT_SAVE,
    isTransportFailure: isTransientTransportError,
    setPendingWork,
    openItem: (request, { onProviderFailure, onWait }) => {
      const deps = createItemDeps({
        userId: request.user_id,
        onAuthorWait: onWait,
        services: {
          ...services,
          // The tagging runs on a subscription of the user, never on OpenRouter
          // credits, so a failure there must not stop the other stages.
          openRouter: observeOpenRouterFailures(
            services.openRouter,
            onProviderFailure,
          ),
        },
      });
      const { failureInbox } = deps.pageInteractionsRuntimeWorkflow;
      return {
        ...createStageOperations(deps, { onTranscriptionWait: onWait }),
        clearFailure: (entityId) =>
          attempt(() => failureInbox.clearAsyncIngestionFailure({ entityId })),
      };
    },
  });
}
