import { Effect } from "effect";
import { readEffect } from "~/features/core/utils/read-effect";
import type {
  DeleteSharedSearchLinkInput,
  DeleteSharedSearchLinkOutput,
} from "@app/common/features/sharing/types";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "~/features/core/handlers/types";

export const deleteSharedSearchLinkOptions: FunctionHandlerOptions = {
  requiresAuth: true,
};

export function deleteSharedSearchLink(
  input: DeleteSharedSearchLinkInput,
  deps: FunctionHandlerDeps,
): Effect.Effect<DeleteSharedSearchLinkOutput, unknown> {
  return readEffect(() => deps.sharingWorkflow.createLogic(deps)).pipe(
    Effect.flatMap((sharing) => sharing.deleteSharedSearchLink(input)),
  );
}
