import type { ContentScriptServicesDeps } from "@/features/core/live/services/content-script/types";
import { Effect } from "effect";

/** The onboarding progress of an opened summary is written also after a stop. */
export function trackSummaryStartEffect({
  tweetUrl,
  deps,
}: {
  tweetUrl: string;
  deps: Pick<ContentScriptServicesDeps, "bgModules">;
}): Effect.Effect<void> {
  return Effect.uninterruptible(
    Effect.tryPromise({
      try: () =>
        deps.bgModules.onboarding.trackSummarizeStart({ url: tweetUrl }),
      catch: (error) => error,
    }).pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        Effect.sync(() =>
          deps.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "onboarding X summary progress",
              errorClass: "red",
            },
          }),
        ),
      ),
    ),
  );
}
