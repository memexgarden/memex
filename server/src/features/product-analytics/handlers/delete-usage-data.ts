import type { Effect } from "effect";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "../../core/handlers/types";
import type { DeleteUsageDataOutput } from "../types";

export function deleteUsageData(
  payload: unknown,
  deps: FunctionHandlerDeps,
): Effect.Effect<DeleteUsageDataOutput, unknown> {
  return deps.deleteUsageDataWorkflow.execute(payload);
}

export const deleteUsageDataOptions: FunctionHandlerOptions = {
  requiresAuth: false,
};
