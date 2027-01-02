import type {
  AddNoteToContentInput,
  AddNoteToContentOutput,
} from "@app/common/features/page-interactions/handlers/types";
import { findInputProblem } from "../utils/assert-function-input";
import { reportInputProblem } from "../utils/report-input-problem";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "../../core/handlers/types";

export async function addNoteToContent(
  input: AddNoteToContentInput,
  deps: FunctionHandlerDeps,
): Promise<AddNoteToContentOutput> {
  reportInputProblem({
    logger: deps.services.logger,
    functionName: "add-note-to-content",
    problem: findInputProblem(input, {
      optional: {
        url: "string",
        content_id: "string",
        waitForEnrichment: "boolean",
        waitForIndexing: "boolean",
      },
    }),
  });
  const contentNote = await deps.contentNoteWorkflow.createLogic(deps);
  return contentNote.addNoteToContent(input);
}

export const addNoteToContentOptions: FunctionHandlerOptions = {
  requiresAuth: true,
};
