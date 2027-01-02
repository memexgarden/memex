import type { FunctionHandlerDeps } from "./save-content-entity-shared";

/**
 * Indexes content that needs no enrichment. The queue in the workers does it,
 * unless a caller waits or no request can wait in the queue.
 */
export function startSavedContentIndexing(params: {
  deps: FunctionHandlerDeps;
  contentEntityId: string;
  contentType: string;
  processingRequestId?: string;
  indexNow?: boolean;
}): void {
  const { deps, contentEntityId, contentType, processingRequestId } = params;
  const workflow = deps.pageInteractionsRuntimeWorkflow;
  if (processingRequestId && !params.indexNow) {
    workflow.queueContentProcessing({ deps, processingRequestId });
    return;
  }
  workflow.scheduleDirectIndexContentInvocation({
    deps,
    contentEntityId,
    contentType,
    force: true,
    processingRequestId,
  });
}
