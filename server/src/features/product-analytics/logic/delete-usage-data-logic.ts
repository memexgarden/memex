import { Logic } from "@app/common/features/core/logic/logic";
import type { CryptoServiceInterface } from "@app/common/features/core/services/types";
import {
  createSelfHostedAnalyticsId,
  isDeletionKey,
} from "@app/common/features/product-analytics/utils/analytics-id";
import { Deferred, Effect } from "effect";
import type { UsageDataServiceInterface } from "../services/types";
import type {
  DeleteUsageDataLogicInterface,
  DeleteUsageDataOutput,
} from "../types";

/** The most that PostHog takes in one request. */
const MAX_BATCH_SIZE = 1_000;

type Dependencies = {
  /** Null on a self-hosted server: only memex.garden has the PostHog key. */
  usageData: UsageDataServiceInterface | null;
  crypto: Pick<CryptoServiceInterface, "digest">;
  /** The first request waits here for others, to share one request to PostHog. */
  waitForOthers: Effect.Effect<void>;
};

interface Batch {
  analyticsIds: Set<string>;
  result: Deferred.Deferred<void, unknown>;
}

const refuse = (httpStatus: number, message: string) =>
  Effect.fail(Object.assign(new Error(message), { httpStatus }));

/**
 * Deletes usage data for self-hosted servers. Anyone can call it, so it takes
 * the random key of an account, which PostHog does not have, and never the
 * code. The calls of one moment share a request, because made-up keys must not
 * use up the quota that real deletions need.
 */
export class DeleteUsageDataLogic
  extends Logic<Dependencies, Record<string, never>>
  implements DeleteUsageDataLogicInterface
{
  private batch: Batch | null = null;

  constructor(deps: Dependencies) {
    super({ deps, initialState: {} });
  }

  execute(payload: unknown): Effect.Effect<DeleteUsageDataOutput, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { crypto, usageData } = this.deps;
      if (!usageData)
        return yield* refuse(
          404,
          "Only memex.garden deletes the usage data of other servers",
        );
      const { deletionKey } = (payload ?? {}) as { deletionKey?: unknown };
      if (!isDeletionKey(deletionKey))
        return yield* refuse(400, "This is not the key of an account");
      const analyticsId = yield* createSelfHostedAnalyticsId(
        crypto,
        deletionKey,
      );
      const batch = this.batch ?? (yield* this.startBatch(usageData));
      if (batch.analyticsIds.size >= MAX_BATCH_SIZE)
        return yield* refuse(429, "Too many deletions, try again in a minute");
      batch.analyticsIds.add(analyticsId);
      yield* Deferred.await(batch.result);
      return { ok: true };
    });
  }

  /** Runs on its own, so that it also ends when a caller goes away. */
  private startBatch(
    usageData: UsageDataServiceInterface,
  ): Effect.Effect<Batch> {
    return Effect.suspend(() => {
      const batch: Batch = {
        analyticsIds: new Set(),
        result: Deferred.makeUnsafe<void, unknown>(),
      };
      this.batch = batch;
      return this.deps.waitForOthers.pipe(
        Effect.andThen(
          Effect.suspend(() => {
            this.batch = null;
            return usageData.deleteUsageData([...batch.analyticsIds]);
          }),
        ),
        (deletion) => Deferred.into(deletion, batch.result),
        Effect.forkDetach,
        Effect.as(batch),
      );
    });
  }
}
