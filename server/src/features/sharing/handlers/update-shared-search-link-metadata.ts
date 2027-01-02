import { Effect } from "effect";
import { readEffect } from "~/features/core/utils/read-effect";
import type {
  UpdateSharedSearchLinkMetadataInput,
  UpdateSharedSearchLinkMetadataOutput,
} from "@app/common/features/sharing/types";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "~/features/core/handlers/types";

export const updateSharedSearchLinkMetadataOptions: FunctionHandlerOptions = {
  requiresAuth: true,
};

/** Changes only the texts of the request. An empty text clears one. */
export function updateSharedSearchLinkMetadata(
  input: UpdateSharedSearchLinkMetadataInput,
  deps: FunctionHandlerDeps,
): Effect.Effect<UpdateSharedSearchLinkMetadataOutput, unknown> {
  if (input.title === undefined && input.description === undefined) {
    return Effect.fail(
      Object.assign(new Error("A title or a description is required"), {
        httpStatus: 400,
      }),
    );
  }
  return readEffect(() => deps.sharingWorkflow.createLogic(deps)).pipe(
    Effect.flatMap((sharing) => sharing.updateSharedSearchLinkMetadata(input)),
  );
}
