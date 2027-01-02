import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import { Effect } from "effect";
import { isProductAnalyticsEventName } from "../utils/event-names";
import { toSafeEvent } from "../utils/event-privacy";
import type {
  AnalyticsAccess,
  AnalyticsContext,
  ProductAnalyticsServiceInterface,
} from "./types";

const MAX_EVENTS_PER_MINUTE = 60;

/**
 * Sends the named events of the extension. It has no recorder and no click
 * tracking, because the extension runs on the pages that people read. It
 * sends only for a new account that agreed.
 */
export class PostHogHttpService implements ProductAnalyticsServiceInterface {
  private access: AnalyticsAccess = { mode: "off" };
  private minute = { startedAt: 0, sent: 0 };

  constructor(
    private readonly deps: {
      projectKey: string;
      apiHost: string;
      fetch: typeof fetch;
      now: () => number;
      createId: () => string;
      getContext: () => AnalyticsContext;
      /** Runs the request without waiting for it, and reports a failure. */
      runDetached: (request: Effect.Effect<unknown, unknown>) => void;
    },
  ) {}

  applyAccess(access: AnalyticsAccess): Effect.Effect<void> {
    this.access = access;
    return Effect.void;
  }

  capture(event: ProductAnalyticsEvent): void {
    const { access, deps } = this;
    if (access.mode !== "identified" || !access.isRecorded) return;
    if (deps.now() >= access.endsAt) return;
    if (!this.takeTurn()) return;
    const { name, ...values } = event;
    const safe = toSafeEvent(
      {
        event: name,
        properties: {
          ...values,
          ...deps.getContext(),
          token: deps.projectKey,
          distinct_id: access.analyticsId,
          $insert_id: deps.createId(),
        },
      },
      { isKnownEvent: isProductAnalyticsEventName },
    );
    if (!safe) return;
    const body = JSON.stringify({
      api_key: deps.projectKey,
      timestamp: new Date(deps.now()).toISOString(),
      ...safe,
    });
    // A lost event is not worth a retry.
    deps.runDetached(
      Effect.tryPromise({
        try: () =>
          deps.fetch(`${deps.apiHost}/i/v0/e/`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
            credentials: "omit",
          }),
        catch: (error) => error,
      }),
    );
  }

  private takeTurn(): boolean {
    const now = this.deps.now();
    if (now - this.minute.startedAt >= 60_000)
      this.minute = { startedAt: now, sent: 0 };
    this.minute.sent += 1;
    return this.minute.sent <= MAX_EVENTS_PER_MINUTE;
  }
}
