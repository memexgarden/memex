import { runBoundaryEffect } from "../utils/boundary-effect";
import { getKindleClippingsLogic } from "./workflow-logic-caches";
import type { KindleClippingsWorkflow } from "../handlers/types";

export function createKindleClippingsWorkflow(
  services: Parameters<typeof getKindleClippingsLogic>[0],
): KindleClippingsWorkflow {
  const kindleClippings = getKindleClippingsLogic(services);

  return {
    enrichBooks: (payload, deps) =>
      runBoundaryEffect(
        kindleClippings.enrichBooks({
          payload,
          saveBatch: deps.userId
            ? (batch) =>
                deps.pageInteractionsRuntimeWorkflow.saveContentBatch({
                  payload: batch,
                  deps,
                })
            : undefined,
          logger: deps.services.logger,
          backgroundTaskTracker: deps.backgroundTaskTracker,
        }),
      ),
  };
}
