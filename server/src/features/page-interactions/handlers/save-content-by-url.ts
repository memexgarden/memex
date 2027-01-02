import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "~/features/core/handlers/types";
import { agentRuntimeServiceAuth } from "~/features/core/handlers/agent-runtime-service-auth";
import type {
  SaveContentByUrlInput,
  SaveContentByUrlOutput,
} from "@app/common/features/page-interactions/handlers/types";
import { saveContentEntityFunction } from "../logic/save-content-entity-logic";
import { assertFunctionInput } from "../utils/assert-function-input";

export function saveContentByUrl(
  input: SaveContentByUrlInput,
  deps: FunctionHandlerDeps,
): Promise<SaveContentByUrlOutput> {
  assertFunctionInput(input, {
    required: { url: "string" },
  });
  return deps.pageInteractionsRuntimeWorkflow.saveContentByUrl({
    input,
    saveContent: (payload) => saveContentEntityFunction(payload, deps),
  });
}

export const saveContentByUrlOptions: FunctionHandlerOptions = {
  requiresAuth: true,
  serviceAuth: agentRuntimeServiceAuth,
};
