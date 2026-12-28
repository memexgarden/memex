import { resolveMemexApiUrl } from "@app/common/features/core/utils/public-endpoints";
import { Effect } from "effect";
import { DELETE_USAGE_DATA_FUNCTION } from "../types";
import type {
  MeasuredAccount,
  ProductAnalyticsServiceInterface,
} from "./types";

// Longer than memex.garden waits for PostHog, so that its answer arrives.
const REQUEST_TIMEOUT_MS = 30_000;

/** A self-hosted server has no PostHog key, so memex.garden deletes for it. */
export class MemexGardenAnalyticsService implements ProductAnalyticsServiceInterface {
  constructor(
    private readonly deps: {
      fetch: typeof globalThis.fetch;
      hostedOrigin: string;
    },
  ) {}

  /** The key is made with the yes. Without one, nothing was sent. */
  deletePerson({ deletionKey }: MeasuredAccount): Effect.Effect<void, unknown> {
    if (!deletionKey) return Effect.void;
    return this.requestDeletion(deletionKey).pipe(
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT_MS,
        orElse: () =>
          Effect.fail(
            new Error("memex.garden did not delete the usage data in time"),
          ),
      }),
    );
  }

  private requestDeletion(deletionKey: string): Effect.Effect<void, unknown> {
    const { fetch, hostedOrigin } = this.deps;
    return Effect.tryPromise({
      try: (signal) =>
        fetch(resolveMemexApiUrl(hostedOrigin, DELETE_USAGE_DATA_FUNCTION), {
          method: "POST",
          redirect: "error",
          credentials: "omit",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deletionKey }),
          signal,
        }),
      catch: (cause) =>
        new Error("Could not reach memex.garden to delete the usage data", {
          cause,
        }),
    }).pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.void
          : Effect.fail(
              new Error(
                `memex.garden did not delete the usage data (HTTP ${response.status})`,
              ),
            ),
      ),
    );
  }
}
