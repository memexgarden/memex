import type {
  ExecuteMemexActionInput,
  ExecuteMemexActionOutput,
} from "@app/common/features/agent-actions/types";
import type { GetContentReferencesInput } from "@app/common/features/page-interactions/handlers/types";
import { getReferencesForContentId } from "~/features/page-interactions/handlers/get-content-references";
import { AgentActionsLogic } from "~/features/agent-actions/logic/agent-actions-logic";
import { runBoundaryEffect } from "~/features/core/utils/boundary-effect";
import type { FunctionHandlerDeps } from "../handlers/types";

export function runAgentAction(
  request: ExecuteMemexActionInput,
  deps: FunctionHandlerDeps,
): Promise<ExecuteMemexActionOutput> {
  const invoke = deps.invokeRegisteredFunction;
  const logic = new AgentActionsLogic({
    ...deps,
    // The references endpoint rejects an MCP token. A local read keeps the
    // verified user and stops with the MCP request.
    invokeRegisteredFunction: invoke
      ? (name, input, options) =>
          name === "get-references-for-content-id"
            ? getReferencesForContentId(
                input as GetContentReferencesInput,
                deps,
              )
            : invoke(name, input, options)
      : undefined,
  });
  return runBoundaryEffect(logic.execute(request), {
    signal: deps.request?.signal,
  });
}
