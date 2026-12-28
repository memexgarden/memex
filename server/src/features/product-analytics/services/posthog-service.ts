import { createHostedAnalyticsId } from "@app/common/features/product-analytics/utils/analytics-id";
import { POSTHOG_API_ORIGIN } from "@app/common/features/product-analytics/types";
import type { CryptoServiceInterface } from "@app/common/features/core/services/types";
import { Effect } from "effect";
import type {
  MeasuredAccount,
  ProductAnalyticsServiceInterface,
  UsageDataServiceInterface,
} from "./types";

const REQUEST_TIMEOUT_MS = 15_000;

const call = <A>(work: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

export class PostHogService
  implements ProductAnalyticsServiceInterface, UsageDataServiceInterface
{
  constructor(
    private readonly deps: {
      crypto: Pick<CryptoServiceInterface, "digest">;
      fetch: typeof globalThis.fetch;
      apiKey: string;
      projectId: string;
    },
  ) {}

  deletePerson({ userId }: MeasuredAccount): Effect.Effect<void, unknown> {
    return createHostedAnalyticsId(this.deps.crypto, userId).pipe(
      Effect.flatMap((analyticsId) => this.deleteUsageData([analyticsId])),
    );
  }

  deleteUsageData(analyticsIds: string[]): Effect.Effect<void, unknown> {
    const { apiKey, projectId } = this.deps;
    // Without them the usage data would stay after the account is gone.
    if (!apiKey || !projectId)
      return Effect.fail(
        new Error("Set POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID"),
      );
    return this.requestDeletion(analyticsIds).pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT_MS,
        orElse: () => Effect.fail(new Error("PostHog did not answer in time")),
      }),
    );
  }

  private requestDeletion(
    analyticsIds: string[],
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { apiKey, projectId, fetch } = this.deps;
      // https://posthog.com/docs/privacy/data-deletion
      const response = yield* call((signal) =>
        fetch(
          `${POSTHOG_API_ORIGIN}/api/projects/${encodeURIComponent(projectId)}/persons/bulk_delete/`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              distinct_ids: analyticsIds,
              delete_events: true,
              delete_recordings: true,
            }),
            signal,
          },
        ),
      );
      if (!response.ok)
        return yield* Effect.fail(
          new Error(`PostHog person deletion failed (${response.status})`),
        );
      const { deletion_errors: errors } = (yield* call(() =>
        response.json(),
      )) as { deletion_errors?: unknown[] };
      if (errors?.length)
        return yield* Effect.fail(
          new Error("PostHog could not delete the person"),
        );
    });
  }
}
