import type { GetPdfSearchSnippetsOutput } from "@app/common/features/page-interactions/handlers/types";
import { runHandlerEffect } from "../../core/handlers/handler-effect";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "../../core/handlers/types";
import { GetPdfSearchSnippetsLogic } from "../logic/get-pdf-search-snippets-logic";
import { assertFunctionInput } from "../utils/assert-function-input";

export { GetPdfSearchSnippetsLogic };

export async function getPdfSearchSnippets(
  input: Parameters<GetPdfSearchSnippetsLogic["execute"]>[0]["input"],
  deps: FunctionHandlerDeps,
): Promise<GetPdfSearchSnippetsOutput> {
  assertFunctionInput(input, {
    required: { contentIds: "string-list" },
    optional: { query: "string" },
  });
  return runHandlerEffect(
    deps.pageInteractionsRuntimeWorkflow.getPdfSearchSnippets({
      input,
      userId: deps.userId,
    }),
    deps.request,
  );
}

export const getPdfSearchSnippetsOptions: FunctionHandlerOptions = {
  demoAccess: "read",
  requiresAuth: true,
};
