import type { Effect } from "effect";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { getSaveContentUrls } from "./get-save-content-urls";
import type { FunctionHandlerDeps } from "./save-content-entity-shared";

/**
 * A call that runs a stored save has only the ID of the request. Its link is
 * known here, so memex.garden can supply the content for the owner of the
 * save. Inside a call that already did this, the work runs as it is.
 */
export function withStoredSaveContent<A>(params: {
  deps: FunctionHandlerDeps;
  payload: unknown;
  work: Effect.Effect<A, unknown>;
}): Effect.Effect<A, unknown> {
  const { deps, payload, work } = params;
  return deps.contentApiWorkflow.memexGardenContent.execute({
    ...getSaveContentUrls(payload),
    userId: deps.userId,
    // An accepted save runs to its end, also when its caller is gone.
    signal: new AbortController().signal,
    run: () => runBoundaryEffect(work),
  });
}
