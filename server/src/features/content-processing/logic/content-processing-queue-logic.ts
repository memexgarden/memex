import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { BackendLogicProps } from "../../core/logic/types";
import { attemptWrite } from "../../core/utils/attempt";
import { getContentProcessingOwnershipKey } from "../../core/utils/content-processing-ownership";
import type {
  ContentProcessingRequestRow,
  WaitingContentProcessingRequestRow,
} from "../storage/types";
import {
  continueRequest,
  getOpenStage,
  loadProcessingRequest,
  RECOVERY_WINDOW_MS,
  type ContentProcessingStageOperations,
} from "../utils/continue-request";
import { ProcessingPause } from "../utils/processing-pause";
import {
  isCreditFailure,
  isTemporaryFailure,
  isTemporaryFailureMessage,
  paidWithUserKey,
} from "../utils/provider-failure";
import {
  createReopenPatch,
  listCompletedStages,
  listStageFailures,
  type StageFailureMessage,
} from "../utils/reopen-stages";

const SWEEP_MS = 5 * 60_000;
const DATABASE_FAILURE_WAIT_MS = 30_000;
const ALERT_INTERVAL_MS = 60 * 60_000;
const MAX_REOPEN_ROUNDS = 5;
// Each waiting item asks the database for its transcript or author. Above this
// number an item keeps its place in the queue while it waits.
const MAX_WAITING_WITHOUT_PLACE = 100;
/** The first and the longest wait before an item is taken again. */
const WAITS = {
  /** Its save still ends, or a caller waits for it and does the work. */
  busy: [1_000, 30_000],
  retry: [60_000, 10 * 60_000],
} as const;

type ItemOperations = ContentProcessingStageOperations & {
  /** Takes the item out of the failures that its user sees. */
  clearFailure: (contentEntityId: string) => Effect.Effect<void, unknown>;
};

export interface ContentProcessingQueueDeps extends BackendLogicProps<
  "contentProcessing",
  "backendSentry" | "logger" | "workOwnership"
> {
  concurrency: number;
  /** Requests that another runner does. */
  excludedSources: string[];
  openItem: (
    request: ContentProcessingRequestRow,
    events: {
      onProviderFailure: (error: unknown) => void;
      /** The item waits for its transcript or for the indexing of its author. */
      onWait: () => void;
    },
  ) => ItemOperations;
  /** A failure of the connection, by its codes and its causes. */
  isTransportFailure: (error: unknown) => boolean;
  /** Keeps the process awake while an item is in work or waits for a retry. */
  setPendingWork: (hasPendingWork: boolean) => void;
}

/** Null when all items wait, because the credits of the instance are gone. */
function getPausedUserId(
  request: ContentProcessingRequestRow,
  creditFailure: unknown,
): string | null {
  return paidWithUserKey(creditFailure) ? request.user_id : null;
}

/**
 * The one queue for the analysis, indexing and tagging of saved content, for
 * all users and sources. The rows in the database are the queue, so a restart
 * loses nothing. New saves come before imports, and imports take turns.
 */
export class ContentProcessingQueueLogic extends Logic<
  ContentProcessingQueueDeps,
  Record<string, never>
> {
  private readonly pause = new ProcessingPause();
  private readonly active = new Map<
    string,
    WaitingContentProcessingRequestRow
  >();
  private readonly deferred = new Map<
    string,
    { until: number; tries: number }
  >();
  private readonly alertedAt = new Map<string, number>();
  private running = 0;
  private lastImportId: string | null = null;
  /** The time that the last look for an item compared the waits with. */
  private lookedAt = 0;
  private wakeSignal = Promise.withResolvers<void>();

  constructor(deps: ContentProcessingQueueDeps) {
    super({ deps, initialState: {} });
  }

  /** Looks for waiting items now. */
  wake(): void {
    this.wakeSignal.resolve();
  }

  /** Works until it is interrupted. An interrupted item waits again. */
  processWaiting(): Effect.Effect<void> {
    return Effect.scoped(
      Effect.gen({ self: this }, function* () {
        for (;;) {
          this.wakeSignal = Promise.withResolvers();
          const wake = this.wakeSignal.promise;
          const taken = yield* this.takeNext().pipe(
            Effect.map((item) => ({ item, failed: false })),
            Effect.catch((error) =>
              this.report(error, "take", {}).pipe(
                Effect.as({ item: null, failed: true }),
              ),
            ),
          );
          if (taken.item) {
            yield* Effect.forkScoped(this.processItem(taken.item));
            continue;
          }
          this.reportPendingWork();
          yield* Effect.raceFirst(
            Effect.promise(() => wake),
            Effect.sleep(
              taken.failed ? DATABASE_FAILURE_WAIT_MS : this.getWaitMs(),
            ),
          );
        }
      }),
    );
  }

  private takeNext(): Effect.Effect<
    WaitingContentProcessingRequestRow | null,
    unknown
  > {
    return Effect.gen({ self: this }, function* () {
      const now = Date.now();
      this.lookedAt = now;
      if (!this.pause.canStart(now, this.running, this.deps.concurrency)) {
        return null;
      }
      const { contentProcessing } = this.deps.storage;
      const failedTests = this.pause.listFailedTests();
      const filter = {
        excludedSources: this.deps.excludedSources,
        excludedRequestIds: [
          ...this.active.keys(),
          ...[...this.deferred]
            .filter(([, { until }]) => until > now)
            .map(([id]) => id),
          ...failedTests,
        ],
        // Two runs for the same page would replace each other's search index.
        excludedContentEntityIds: [...this.active.values()].flatMap((item) =>
          item.content_entity_id ? [item.content_entity_id] : [],
        ),
        excludedUserIds: this.pause.listPausedUserIds(now),
        taggingUpdatedSince: new Date(now - RECOVERY_WINDOW_MS).toISOString(),
      };
      const findImported = (after: string | null) =>
        Effect.gen(function* () {
          for (let afterImportId = after; ;) {
            const found = yield* contentProcessing.findWaitingRequest({
              ...filter,
              lane: { kind: "imports", afterImportId },
            });
            if (!found?.parent_request_id) return found;
            const { isHeld } = yield* contentProcessing.loadImportSize(
              found.parent_request_id,
            );
            if (!isHeld) return found;
            afterImportId = found.parent_request_id;
          }
        });
      let item = yield* contentProcessing.findWaitingRequest({
        ...filter,
        lane: { kind: "saves" },
      });
      if (!item) {
        item = yield* findImported(this.lastImportId);
        if (!item && this.lastImportId) item = yield* findImported(null);
        if (item) this.lastImportId = item.parent_request_id;
      }
      if (!item && failedTests.length > 0) {
        this.pause.repeatTests();
        return yield* this.takeNext();
      }
      if (!item) return null;
      this.active.set(item.id, item);
      this.running += 1;
      this.reportPendingWork();
      return item;
    });
  }

  private processItem(
    item: WaitingContentProcessingRequestRow,
  ): Effect.Effect<void> {
    let holdsPlace = true;
    const leavePlace = () => {
      if (!holdsPlace) return;
      holdsPlace = false;
      this.running -= 1;
      this.wake();
    };
    return this.deps.services.workOwnership
      .runIfFree(
        getContentProcessingOwnershipKey(item.id),
        this.continueItem(item.id, () => {
          if (this.active.size - this.running < MAX_WAITING_WITHOUT_PLACE) {
            leavePlace();
          }
        }),
      )
      .pipe(
        Effect.map(({ acquired }) => {
          if (!acquired) this.defer(item.id, WAITS.busy);
        }),
        Effect.catch((error) =>
          this.report(error, "item", { processingRequestId: item.id }).pipe(
            Effect.map(() => this.defer(item.id, WAITS.retry)),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            this.active.delete(item.id);
            leavePlace();
            this.wake();
          }),
        ),
      );
  }

  private continueItem(
    requestId: string,
    leavePlace: () => void,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { storage } = this.deps;
      const before = yield* loadProcessingRequest(storage, requestId);
      const firstStage = before && getOpenStage(before);
      if (!firstStage) return;
      if (firstStage === "auto_tagging" && before.content_entity_id) {
        // Another save of the page still adds the media that the tagging reads.
        const active =
          yield* storage.contentProcessing.findActiveRequestForContentEntity({
            contentEntityId: before.content_entity_id,
            excludeRequestId: requestId,
            ignoreWaitingImports: true,
            onlyOpenEnrichment: true,
          });
        if (active) return this.defer(requestId, WAITS.busy);
      }
      const providerFailures: unknown[] = [];
      let hasWaited = false;
      let handledCreditFailure: unknown;
      const operations = this.deps.openItem(before, {
        onProviderFailure: (error) => providerFailures.push(error),
        onWait: () => {
          // Without this pause, the next items would find no credits either.
          const creditFailure = providerFailures.findLast(isCreditFailure);
          if (creditFailure !== handledCreditFailure) {
            this.pauseWithoutCredits(before, creditFailure, []);
            handledCreditFailure = creditFailure;
          }
          hasWaited = true;
          leavePlace();
        },
      });
      yield* continueRequest({
        requestId,
        storage,
        operations,
        report: (...args) => this.report(...args),
        // After a wait, the next stage takes a new place in the queue.
        canContinue: (_request, stage) => stage !== "fetch" && !hasWaited,
      });
      const after = yield* loadProcessingRequest(storage, requestId);
      if (!after) return;
      const isReopened = yield* this.handleFailures({
        before,
        after,
        providerFailures,
        handledCreditFailure,
        operations,
      });
      if (isReopened) return;
      const openStage = getOpenStage(after);
      if (openStage && (!hasWaited || openStage === firstStage)) {
        this.defer(requestId, WAITS.retry);
      } else {
        this.deferred.delete(requestId);
      }
    });
  }

  private pauseWithoutCredits(
    request: ContentProcessingRequestRow,
    creditFailure: unknown,
    stages: StageFailureMessage["stage"][],
  ): void {
    this.pause.pauseWithoutCredits(
      Date.now(),
      { requestId: request.id, stages },
      getPausedUserId(request, creditFailure),
    );
  }

  /** Returns whether the item waits in the queue again. */
  private handleFailures(run: {
    before: ContentProcessingRequestRow;
    after: ContentProcessingRequestRow;
    providerFailures: unknown[];
    /** The queue already paused for it, and can have credits again. */
    handledCreditFailure: unknown;
    operations: ItemOperations;
  }): Effect.Effect<boolean, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { before, after, providerFailures } = run;
      const failures = listStageFailures(before, after);
      const failedItem = {
        requestId: before.id,
        stages: failures.map(({ stage }) => stage),
      };
      const creditFailure = providerFailures.findLast(isCreditFailure);
      if (creditFailure !== undefined) {
        if (creditFailure !== run.handledCreditFailure) {
          this.pauseWithoutCredits(before, creditFailure, failedItem.stages);
        }
        yield* this.alertNoCredits(
          creditFailure,
          getPausedUserId(before, creditFailure),
        );
        if (failures.length === 0) return false;
        const isReopened = yield* this.reopen(run, failures, {
          isCounted: false,
        });
        // The pause holds the item. A wait of its own keeps the workers awake.
        this.deferred.delete(before.id);
        return isReopened;
      }
      // Some stages complete without a part that their provider did not answer.
      const isStageFailure = (error: unknown) =>
        error instanceof Error &&
        failures.some(({ message }) => message === error.message);
      if (providerFailures.every(isStageFailure)) {
        this.pause.recordSuccess(Date.now(), {
          requestId: before.id,
          // A partly indexed item is completed, but counts as failed.
          stages: listCompletedStages(before, after).filter(
            (stage) => !failedItem.stages.includes(stage),
          ),
        });
      }
      if (failures.length === 0) return false;
      const temporary = providerFailures.filter(
        (error) =>
          isTemporaryFailure(error) || this.deps.isTransportFailure(error),
      );
      const isTemporary = failures.some(
        ({ message }) =>
          isTemporaryFailureMessage(message) ||
          temporary.some(
            (error) => error instanceof Error && error.message === message,
          ),
      );
      if (!isTemporary) return false;
      const cause = this.pause.recordTemporaryFailure(Date.now(), failedItem);
      if (cause === "outage") {
        yield* this.alert(
          "outage",
          new Error("Content processing waits because a provider is down", {
            cause: temporary[0] ?? failures[0]?.message,
          }),
        );
      }
      return yield* this.reopen(run, failures, { isCounted: cause === "item" });
    });
  }

  private reopen(
    run: { before: ContentProcessingRequestRow; operations: ItemOperations },
    failures: StageFailureMessage[],
    { isCounted }: { isCounted: boolean },
  ): Effect.Effect<boolean, unknown> {
    const { storage } = this.deps;
    const { id, content_entity_id: contentEntityId } = run.before;
    return Effect.gen({ self: this }, function* () {
      for (let round = 0; round < MAX_REOPEN_ROUNDS; round += 1) {
        const after = yield* loadProcessingRequest(storage, id);
        const patch =
          after && createReopenPatch({ after, failures, isCounted });
        if (!after || !patch) return false;
        const isStored = yield* attemptWrite(() =>
          storage.contentProcessing.updateRequestIfUnchanged({
            requestId: id,
            updatedAt: after.updated_at,
            patch,
          }),
        );
        if (!isStored) continue;
        this.defer(id, WAITS.retry);
        if (contentEntityId) {
          yield* run.operations.clearFailure(contentEntityId);
        }
        return true;
      }
      return yield* Effect.fail(
        new Error(`Could not reopen request ${id} after concurrent updates`),
      );
    });
  }

  private defer(
    requestId: string,
    [firstMs, longestMs]: readonly [number, number],
  ): void {
    const tries = this.deferred.get(requestId)?.tries ?? 0;
    this.deferred.set(requestId, {
      until: Date.now() + Math.min(firstMs * 2 ** tries, longestMs),
      tries: tries + 1,
    });
  }

  private getWaitMs(): number {
    const now = Date.now();
    for (const [id, { until }] of this.deferred) {
      // A caller that waited for the item has ended it.
      if (until < now - SWEEP_MS) this.deferred.delete(id);
    }
    const times = [
      ...[...this.deferred.values()].map(({ until }) => until),
      ...this.pause.listResumeTimes(),
      // A wait that ended during the look still held its item back.
    ].filter((time) => time > this.lookedAt);
    return Math.max(0, Math.min(SWEEP_MS, ...times.map((time) => time - now)));
  }

  /**
   * A pause for credits does not count: core wakes the workers again for
   * waiting items, and the first of them finds the reason again.
   */
  private reportPendingWork(): void {
    const now = Date.now();
    this.deps.setPendingWork(
      this.active.size > 0 ||
        this.pause.isInOutage(now) ||
        [...this.deferred.values()].some(({ until }) => until > now),
    );
  }

  private alertNoCredits(
    error: unknown,
    userId: string | null,
  ): Effect.Effect<void> {
    if (!userId) {
      return this.alert(
        "credits",
        new Error(
          "Content processing waits because OpenRouter has no credits",
          {
            cause: error,
          },
        ),
      );
    }
    return Effect.sync(() => {
      this.deps.services.logger.warn(
        "[content-processing-queue] the key of a user has no credits",
        { userId },
      );
    });
  }

  private alert(kind: string, error: Error): Effect.Effect<void> {
    return Effect.suspend(() => {
      const now = Date.now();
      const last = this.alertedAt.get(kind);
      if (last !== undefined && now - last < ALERT_INTERVAL_MS) {
        return Effect.void;
      }
      this.alertedAt.set(kind, now);
      return this.report(error, kind, {});
    });
  }

  private report(
    error: unknown,
    step: string,
    extras: Record<string, string>,
  ): Effect.Effect<void> {
    return Effect.sync(() => {
      this.deps.services.logger.error("[content-processing-queue] failed", {
        step,
        error,
        ...extras,
      });
      this.deps.services.backendSentry.captureException(error, {
        context: `content-processing-queue:${step}`,
        extras,
      });
    });
  }
}
