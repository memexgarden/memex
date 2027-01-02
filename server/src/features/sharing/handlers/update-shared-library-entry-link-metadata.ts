import { Effect } from "effect";
import { readEffect } from "~/features/core/utils/read-effect";
import type {
  UpdateSharedLibraryEntryLinkMetadataInput,
  UpdateSharedLibraryEntryLinkMetadataOutput,
} from "@app/common/features/sharing/types";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "~/features/core/handlers/types";

export const updateSharedLibraryEntryLinkMetadataOptions: FunctionHandlerOptions =
  {
    requiresAuth: true,
  };

/** Clients clear a text of a library entry by leaving it out. */
export function updateSharedLibraryEntryLinkMetadata(
  input: UpdateSharedLibraryEntryLinkMetadataInput,
  deps: FunctionHandlerDeps,
): Effect.Effect<UpdateSharedLibraryEntryLinkMetadataOutput, unknown> {
  return readEffect(() => deps.sharingWorkflow.createLogic(deps)).pipe(
    Effect.flatMap((sharing) =>
      sharing.updateSharedLibraryEntryLinkMetadata({
        ...input,
        title: input.title ?? "",
        description: input.description ?? "",
      }),
    ),
  );
}
