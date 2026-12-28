import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import type { FunctionHandlerDeps } from "../../core/handlers/types";

export function withMemexGardenContent<T>(
  deps: FunctionHandlerDeps,
  batch: { urls: string[]; hasLocalItems?: boolean },
  run: () => Promise<T>,
): Promise<T> {
  return runBoundaryEffect(
    deps.contentApiWorkflow.memexGardenContent.execute({
      ...batch,
      userId: deps.userId,
      signal: deps.request.signal,
      run,
    }),
  );
}
