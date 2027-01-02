import type { SaveContentFunctionInput } from "@app/common/features/page-interactions/handlers/types";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "../../core/handlers/types";
import { saveContentEntityFunction as saveContentEntityLogicFunction } from "../logic/save-content-entity-logic";
import { findSaveInputProblem } from "../utils/find-save-input-problem";
import { reportInputProblem } from "../utils/report-input-problem";
export { saveContentEntity } from "../logic/save-content-entity-logic";

export const saveContentEntityFunction = ((
  payload: SaveContentFunctionInput,
  deps: FunctionHandlerDeps,
) => {
  reportInputProblem({
    logger: deps.services.logger,
    functionName: "save-content-entity",
    problem: findSaveInputProblem(payload),
  });
  return saveContentEntityLogicFunction(payload as never, deps);
}) as typeof saveContentEntityLogicFunction;

export const saveContentEntityOptions: FunctionHandlerOptions = {
  requiresAuth: true,
  // The Railway worker proves itself with its own shared token. The
  // service role key cannot serve here: the key a function sees differs from
  // the one the worker is configured with.
  serviceAuth: {
    envVar: "BACKGROUND_WORKER_SERVICE_TOKEN",
    headerName: "x-background-worker-token",
  },
};
