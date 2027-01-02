import { Effect } from "effect";
import type {
  ProcessVoiceInputRequest,
  ProcessVoiceInputResult,
} from "@app/common/features/voice-input/types";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "../../core/handlers/types";
import { attemptSync } from "../../core/utils/attempt";
import { assertVoiceInput } from "../utils/assert-voice-input";

export const processVoiceInputOptions: FunctionHandlerOptions = {
  requiresAuth: true,
};

export function processVoiceInputFunction(
  input: ProcessVoiceInputRequest,
  deps: FunctionHandlerDeps,
): Effect.Effect<ProcessVoiceInputResult, unknown> {
  return attemptSync(() => assertVoiceInput(input)).pipe(
    Effect.andThen(() =>
      deps.voiceInputWorkflow.processVoiceInput(input, deps.userId),
    ),
  );
}
