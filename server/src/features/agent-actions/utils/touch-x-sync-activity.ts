import { Effect } from "effect";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { attempt } from "../../core/utils/attempt";

/**
 * Keeps the X sync of an active user running. A failure is reported and does
 * not stop the action that the user asked for.
 */
export function touchXSyncActivity(
  deps: FunctionHandlerDeps,
): Effect.Effect<void> {
  const { userId } = deps;
  if (!userId) return Effect.void;
  return attempt(() => deps.mcpRuntimeWorkflow.touchXSyncActivity(userId)).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        deps.services.backendSentry.captureException(error, {
          context: "agent-actions.touch-x-sync-activity",
          extras: { userId },
        }),
      ),
    ),
  );
}
