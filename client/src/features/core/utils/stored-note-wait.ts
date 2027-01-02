import { Effect, Schedule } from "effect";
import {
  isStaleAnnotationConflictMessage,
  StaleAnnotationConflictError,
} from "@app/common/features/annotations/types";
import type { RpcCallOptions } from "@/features/web-extension-rpc/types";

type JobReader = {
  getContentProcessingJobStatus(
    params: { jobId: string },
    options?: RpcCallOptions,
  ): Promise<{
    sourcePageId?: string;
    fetchStatus: string;
    overallStatus: string;
    error?: string;
  } | null>;
};

/**
 * Ends when the server has stored the note of a receipt. The receipt alone
 * does not mean that: the save can still fail or end after a later one. Each
 * read is a short request, so the wait outlives the time limit of one request
 * and a restart of the background.
 */
export function waitForStoredNote(
  reader: JobReader,
  jobId: string,
  onStored?: (sourcePageId: string | undefined) => void,
): Effect.Effect<void, unknown> {
  const read = Effect.tryPromise({
    try: () =>
      reader.getContentProcessingJobStatus({ jobId }, { repeatable: true }),
    catch: (error) => error,
  }).pipe(
    Effect.retry({ times: 4, schedule: Schedule.exponential("1 second") }),
  );
  return Effect.gen(function* () {
    for (;;) {
      const status = yield* read;
      if (status && ["completed", "skipped"].includes(status.fetchStatus)) {
        onStored?.(status.sourcePageId);
        return;
      }
      if (
        !status ||
        status.fetchStatus === "failed" ||
        status.overallStatus === "failed"
      ) {
        if (isStaleAnnotationConflictMessage(status?.error)) {
          return yield* Effect.fail(
            new StaleAnnotationConflictError(status?.error),
          );
        }
        return yield* Effect.fail(
          new Error(status?.error || "The note was not stored."),
        );
      }
      yield* Effect.sleep("1 second");
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 minutes",
      orElse: () =>
        Effect.fail(new Error("The note save has not finished processing.")),
    }),
    // The time limit must also end the wait inside an accepted save.
    Effect.interruptible,
  );
}
