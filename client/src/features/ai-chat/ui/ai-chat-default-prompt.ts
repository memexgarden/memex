import { Effect } from "effect";
import { ASK_INSTANT_EXECUTE_FALLBACK_PROMPT } from "@/features/dashboard/types";
import { reportChatError } from "./ai-chat-error-report";
import type { AIChatOperationContext } from "./ai-chat-operation-context";
import { getLiveGlobalState } from "./ai-chat-view-source";

/**
 * Reads the first prompt of the person, or gives a general one when it cannot
 * load. The page usually knows it before the chat opens.
 */
export function readDefaultPrompt(
  ctx: Pick<AIChatOperationContext, "deps" | "getSignal">,
): Effect.Effect<string> {
  const signal = ctx.getSignal();
  return Effect.tryPromise({
    try: () =>
      ctx.deps.bgModules.promptTemplates.getDefaultPromptText({
        userId: getLiveGlobalState(ctx).user?.id,
      }),
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        if (!signal.aborted) {
          reportChatError(ctx, error, {
            context: "Read the default prompt of an instant question",
            errorClass: "yellow",
          });
        }
        return "";
      }),
    ),
    Effect.map((prompt) => prompt || ASK_INSTANT_EXECUTE_FALLBACK_PROMPT),
  );
}
