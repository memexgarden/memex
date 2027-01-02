import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import { Effect } from "effect";
import type { ExtUIContextType } from "@/features/core/live/ui/types";

/** Records what happened without waiting. A failure must not reach the person. */
export function sendUsage(
  client: { track(event: ProductAnalyticsEvent): Promise<void> },
  event: ProductAnalyticsEvent,
  onFailure: (error: unknown) => void,
): void {
  void runBoundaryEffect(
    Effect.tryPromise({
      try: () => client.track(event),
      catch: (error) => error,
    }),
  ).catch(onFailure);
}

/** `sendUsage` for the UI, which reports a failure to the background. */
export function trackUsage(
  {
    productAnalytics,
    errorHandling,
  }: Pick<ExtUIContextType["bgModules"], "productAnalytics" | "errorHandling">,
  event: ProductAnalyticsEvent,
): void {
  sendUsage(productAnalytics, event, (error) =>
    errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "track-usage", errorClass: "yellow" },
    }),
  );
}
