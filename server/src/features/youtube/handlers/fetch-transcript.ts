import type {
  FetchTranscriptInput,
  FetchTranscriptOutput,
} from "@app/common/features/youtube/types";
import type {
  FunctionHandlerDeps,
  FunctionHandlerOptions,
} from "../../core/handlers/types";
import { runHandlerEffect } from "../../core/handlers/handler-effect";
import { assertFetchTranscriptInput } from "../utils/youtube-function-input";

export async function fetchYoutubeTranscript(
  payload: FetchTranscriptInput,
  deps: FunctionHandlerDeps,
): Promise<FetchTranscriptOutput> {
  assertFetchTranscriptInput(payload);
  return runHandlerEffect(
    deps.youtubeTranscriptWorkflow.fetchTranscript(payload, deps),
    deps.request,
  );
}

export const fetchYoutubeTranscriptOptions: FunctionHandlerOptions = {
  requiresAuth: true,
  demoAccess: "read",
};
