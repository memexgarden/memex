import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "../../core/handlers/types";
import type {
  PreparePdfSourceUploadInput,
  PreparePdfSourceUploadOutput,
} from "@app/common/features/page-interactions/handlers/types";
import { assertFunctionInput } from "../utils/assert-function-input";

export async function preparePdfSourceUpload(
  input: PreparePdfSourceUploadInput,
  deps: FunctionHandlerDeps,
): Promise<PreparePdfSourceUploadOutput> {
  assertFunctionInput(input, {
    optional: { sourceFileName: "string" },
  });
  return deps.pageInteractionsRuntimeWorkflow.preparePdfSourceUpload({
    input,
    userId: deps.userId,
  });
}

export const preparePdfSourceUploadOptions: FunctionHandlerOptions = {
  requiresAuth: true,
};
