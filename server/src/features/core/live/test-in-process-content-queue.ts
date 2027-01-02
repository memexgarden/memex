import { Effect, Semaphore } from "effect";
import {
  createWorkerDatabaseClient,
  createWorkerFunctionDeps,
} from "../../background-workers/workers/dependencies";
import {
  getOpenStage,
  loadProcessingRequest,
} from "../../content-processing/utils/continue-request";
import { createContentProcessingQueueLogic } from "./create-content-processing-queue";
import type { WorkOwnershipServiceInterface } from "../services/types";
import type { BackendServicesModules } from "../types";
import { getContentProcessingOwnershipKey } from "../utils/content-processing-ownership";

type CreateItemDeps = Parameters<
  typeof createContentProcessingQueueLogic
>[0]["createItemDeps"];

/**
 * Runs the processing queue in the test process, with the Services of the
 * test. It takes only the requests of this process, and holds them from their
 * save on, so that the workers of the test stack leave them alone.
 */
export function withInProcessContentQueue(
  services: BackendServicesModules,
  createItemDeps: CreateItemDeps = (item) =>
    createWorkerFunctionDeps({
      ...item,
      db: createWorkerDatabaseClient(),
      requestUrl: "http://localhost/content-processing",
    }),
): BackendServicesModules {
  const saves = new Map<string, Set<PromiseWithResolvers<void>>>();
  const turns = new Map<string, Semaphore.Semaphore>();
  const { workOwnership } = services;
  const countingOwnership: WorkOwnershipServiceInterface = {
    hold: (key, work) =>
      Effect.suspend(() => {
        const ended = Promise.withResolvers<void>();
        const holders = saves.get(key) ?? new Set();
        saves.set(key, holders.add(ended));
        return workOwnership.hold(key, work).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              holders.delete(ended);
              ended.resolve();
            }),
          ),
        );
      }),
    runIfFree: (key, work) => workOwnership.runIfFree(key, work),
    waitUntilFree: (key) => workOwnership.waitUntilFree(key),
  };

  const processRequest = (requestId: string, key: string) =>
    Effect.gen(function* () {
      for (;;) {
        const [save] = saves.get(key) ?? [];
        if (!save) break;
        yield* Effect.promise(() => save.promise);
      }
      const done = Promise.withResolvers<void>();
      let isInWork = false;
      const logic = createContentProcessingQueueLogic({
        services: {
          ...queued,
          // This process already holds the request.
          workOwnership: {
            ...countingOwnership,
            runIfFree: (_key, work) =>
              work.pipe(
                Effect.map((result) => ({ acquired: true as const, result })),
                Effect.ensuring(Effect.sync(() => (isInWork = false))),
              ),
          },
        },
        setPendingWork: () => undefined,
        createItemDeps: (item) => {
          const deps = createItemDeps(item);
          const contentProcessing = Object.create(
            deps.storage.contentProcessing,
          ) as typeof deps.storage.contentProcessing;
          contentProcessing.findWaitingRequest = (query) =>
            Effect.gen(function* () {
              if (isInWork || query.lane.kind !== "saves") return null;
              const request = yield* loadProcessingRequest(
                deps.storage,
                requestId,
              );
              const stage = request && getOpenStage(request);
              // An item that waits for a retry is done for this test.
              if (
                !stage ||
                stage === "fetch" ||
                query.excludedRequestIds.includes(requestId) ||
                (request.user_id !== null &&
                  query.excludedUserIds.includes(request.user_id))
              ) {
                done.resolve();
                return null;
              }
              // From here on, because the queue looks again before the work starts.
              isInWork = true;
              return request;
            });
          return { ...deps, storage: { ...deps.storage, contentProcessing } };
        },
      });
      yield* Effect.raceFirst(
        logic.processWaiting(),
        Effect.promise(() => done.promise),
      );
    });

  const queued: BackendServicesModules = {
    ...services,
    workOwnership: countingOwnership,
    contentProcessingRunner: {
      trigger: ({ processingRequestId }) => {
        const key = getContentProcessingOwnershipKey(processingRequestId);
        // Two saves of an item can call at the same time. The lock of the
        // workers lets only one of them do the work.
        const turn = turns.get(key) ?? Semaphore.makeUnsafe(1);
        turns.set(key, turn);
        return workOwnership.hold(
          key,
          turn.withPermits(1)(processRequest(processingRequestId, key)),
        );
      },
    },
  };
  return queued;
}
