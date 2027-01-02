import type { GetContentEntitiesOutput } from "@app/common/features/page-interactions/handlers/types";
import { runHandlerEffect } from "../../core/handlers/handler-effect";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "~/features/core/handlers/types";
import { agentRuntimeServiceAuth } from "../../core/handlers/agent-runtime-service-auth";
import { GetContentEntitiesLogic } from "../logic/get-content-entities-logic";
import { assertFunctionInput } from "../utils/assert-function-input";
import { filterShownInSharedKeywordViews } from "../utils/is-shown-in-shared-keyword-view";

export { GetContentEntitiesLogic };

export async function getContentEntities(
  input: Parameters<GetContentEntitiesLogic["execute"]>[0]["input"],
  deps: FunctionHandlerDeps,
): Promise<GetContentEntitiesOutput> {
  assertFunctionInput(input, {
    required: { contentIds: "list" },
    optional: {
      publicToken: "string",
      publicNoteId: "string",
      sharedResourceId: "string",
    },
  });
  return runHandlerEffect(
    deps.pageInteractionsRuntimeWorkflow.getContentEntities({
      input,
      userId: deps.userId,
      filterShownInSharedKeywordViews: (userId, contentEntityIds) =>
        filterShownInSharedKeywordViews({ deps, userId, contentEntityIds }),
    }),
    deps.request,
  );
}

export const getContentEntitiesOptions: FunctionHandlerOptions = {
  demoAccess: "read",
  anonymousAccessAllowed: true,
  serviceAuth: agentRuntimeServiceAuth,
};
