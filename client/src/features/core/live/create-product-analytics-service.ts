import { runDetachedReport } from "@app/common/features/error-handling/utils/failure-report";
import {
  POSTHOG_EVENTS_ORIGIN,
  type MeasuredServer,
} from "@app/common/features/product-analytics/types";
import { Effect } from "effect";
import type { ClientRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { hasMemexExtensionInjection } from "@/features/core/utils/has-extension-injection";
import type { BeforeAnswer } from "@/features/product-analytics/logic/types";
import { PostHogHttpService } from "@/features/product-analytics/services/posthog-http-service";
import { PostHogWebService } from "@/features/product-analytics/services/posthog-web-service";
import type { ProductAnalyticsServiceInterface } from "@/features/product-analytics/services/types";
import { VisitorCountryService } from "@/features/product-analytics/services/visitor-country-service";
import { readBeforeAnswer } from "@/features/product-analytics/utils/before-answer";

type Options = {
  runtimeConfig: Pick<
    ClientRuntimeConfig,
    "posthogProjectKey" | "releaseVersion" | "publicOrigin"
  >;
  server: MeasuredServer;
  page: Window | null;
  onError: (error: unknown) => void;
};

export interface OpenedProductAnalytics {
  analytics: ProductAnalyticsServiceInterface;
  beforeAnswer: BeforeAnswer;
}

/** Null when the server takes no part any more. */
export function openProductAnalytics(
  options: Options,
): Effect.Effect<OpenedProductAnalytics | null> {
  return Effect.gen(function* () {
    if (!(yield* takesPart(options))) return null;
    const { page, server } = options;
    return {
      analytics: createProductAnalyticsService(options),
      beforeAnswer: yield* readBeforeAnswer({
        server,
        page,
        country: new VisitorCountryService({
          fetch: (...args) => fetch(...args),
        }),
      }),
    };
  });
}

/**
 * The extension keeps what a self-hosted server said when it was connected, and
 * its owner can have switched usage data off since. A page gets it from the
 * server each time that it opens.
 */
function takesPart({
  page,
  runtimeConfig,
  server,
}: Options): Effect.Effect<boolean> {
  if (page || server === "hosted") return Effect.succeed(true);
  // Only the extension asks, so a page does not load the discovery schemas.
  return Effect.tryPromise({
    try: () =>
      import("@app/common/features/self-hosting/utils/discover-instance"),
    catch: (error) => error,
  }).pipe(
    Effect.flatMap(({ discoverMemexInstanceEffect }) =>
      discoverMemexInstanceEffect(runtimeConfig.publicOrigin),
    ),
    Effect.map(({ capabilities }) => capabilities.usageData === true),
    Effect.catch(() => Effect.succeed(false)),
  );
}

/** The page gets clicks and recordings. The extension only sends named events. */
function createProductAnalyticsService({
  runtimeConfig: { posthogProjectKey: projectKey, releaseVersion: release },
  server,
  page,
  onError,
}: Options): ProductAnalyticsServiceInterface {
  if (!page) {
    return new PostHogHttpService({
      projectKey,
      apiHost: POSTHOG_EVENTS_ORIGIN,
      fetch: (...args) => fetch(...args),
      now: () => Date.now(),
      createId: () => crypto.randomUUID(),
      getContext: () => ({
        server,
        surface: "extension",
        release,
        extension_installed: true,
      }),
      runDetached: (request) => runDetachedReport(request, onError),
    });
  }
  const isMobileApp = "ReactNativeWebView" in page;
  return new PostHogWebService({
    projectKey,
    apiHost: POSTHOG_EVENTS_ORIGIN,
    window: page,
    now: () => Date.now(),
    getContext: () => ({
      server,
      surface: isMobileApp ? "mobile" : "web",
      release,
      extension_installed: hasMemexExtensionInjection(),
    }),
  });
}
