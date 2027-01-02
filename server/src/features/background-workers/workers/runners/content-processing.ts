import type { ContentProcessingQueueLogic } from "../../../content-processing/logic/content-processing-queue-logic";
import { captureBackendSentryException } from "../../../core/errors/process-error-handler";
import { createBackendServices } from "../../../core/live/backend-services";
import { createContentProcessingQueueLogic } from "../../../core/live/create-content-processing-queue";
import {
  RequestCancelledError,
  runBoundaryEffect,
} from "../../../core/utils/boundary-effect";
import type { BackgroundWorkerActivityReporter } from "../../types";
import {
  createWorkerDatabaseClient,
  createWorkerFunctionDeps,
} from "../dependencies";

const RUNNER_NAME = "content-processing";
// The whole stop of the workers has 9 seconds. The start after it takes up what
// did not end by then.
const STOP_WAIT_MS = 5_000;

type QueueWork = Pick<ContentProcessingQueueLogic, "processWaiting" | "wake">;

function createWorkerLogic(
  setPendingWork: (hasPendingWork: boolean) => void,
): QueueWork {
  const db = createWorkerDatabaseClient();
  return createContentProcessingQueueLogic({
    services: createBackendServices({ db }),
    createItemDeps: (item) =>
      createWorkerFunctionDeps({
        ...item,
        db,
        requestUrl: `http://localhost/background-workers/${RUNNER_NAME}`,
      }),
    setPendingWork,
  });
}

export function createContentProcessingRunner({
  activity,
  createLogic = createWorkerLogic,
}: {
  activity?: BackgroundWorkerActivityReporter;
  createLogic?: typeof createWorkerLogic;
} = {}) {
  const logic = createLogic((hasPendingWork) =>
    activity?.setPendingWork(RUNNER_NAME, hasPendingWork),
  );
  const lifetime = new AbortController();
  let queue: Promise<void> | null = null;

  return {
    async start() {
      queue ??= runBoundaryEffect(logic.processWaiting(), {
        signal: lifetime.signal,
      }).catch(async (error: unknown) => {
        if (error instanceof RequestCancelledError) return;
        await captureBackendSentryException(error, {
          context: "content-processing:queue",
        });
      });
    },
    async stop() {
      lifetime.abort();
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, STOP_WAIT_MS);
      await Promise.race([queue, promise]);
      clearTimeout(timer);
    },
    async run() {
      logic.wake();
      return { accepted: true };
    },
  };
}
