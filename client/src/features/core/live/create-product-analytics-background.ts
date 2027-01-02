import { runDetachedReport } from "@app/common/features/error-handling/utils/failure-report";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { Effect } from "effect";
import { getWebsiteClientRouteEntry } from "@/features/app-entry-points/utils/website-route-entry";
import type { AuthBackgroundLogic } from "@/features/auth/logic/auth-background-logic";
import type { BackgroundModuleDeps } from "@/features/core/live/background-worker/common";
import { lazyBackgroundModule } from "@/features/core/live/background-worker/lazy-module";
import { scheduleAfterIdle } from "@/features/core/utils/schedule-after-idle";
import { sendUsage } from "@/features/core/utils/track-usage";
import type { ErrorHandlingBackgroundLogic } from "@/features/error-handling/logic/error-handling-background-logic";
import type { OnboardingBackgroundRemoteInterface } from "@/features/onboarding/logic/types";
import type { PageInteractionsBackgroundLogic } from "@/features/page-interactions/logic/page-interactions-background-logic";
import { UsageEventsBackgroundLogic } from "@/features/product-analytics/logic/usage-events-background-logic";
import { DisabledProductAnalyticsService } from "@/features/product-analytics/services/disabled-product-analytics-service";
import { getMeasuredServerHere } from "@/features/product-analytics/utils/availability";
import { isFirstPageAfterInstall } from "@/features/product-analytics/utils/first-page-after-install";
import type { SettingsBackgroundLogic } from "@/features/settings/logic/settings-background-logic";

const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

export function createProductAnalyticsBackground({
  deps,
  auth,
  settings,
  errorHandling,
  pageInteractions,
  onboarding,
}: {
  deps: BackgroundModuleDeps;
  auth: AuthBackgroundLogic;
  settings: SettingsBackgroundLogic;
  errorHandling: Pick<ErrorHandlingBackgroundLogic, "events">;
  pageInteractions: Pick<PageInteractionsBackgroundLogic, "events">;
  onboarding: Pick<OnboardingBackgroundRemoteInterface, "events">;
}) {
  const { services } = deps;
  const page = typeof window === "undefined" ? null : window;
  // A website page with a live example also runs these modules. It measures itself.
  const isWebsitePage =
    page && getWebsiteClientRouteEntry(page.location.pathname) !== "app";
  const server = isWebsitePage
    ? null
    : getMeasuredServerHere({
        runtimeConfig: services.runtimeConfig,
        isObsidian: Boolean(import.meta.env?.VITE_IS_OBSIDIAN),
        page,
      });
  const onError = (error: unknown) =>
    services.logger.warn("Product analytics failed", { error });

  // Obsidian submissions must not ship client-side telemetry. The constant
  // comes first, so that the build of the plugin leaves out the library.
  const openAnalytics =
    import.meta.env.VITE_IS_OBSIDIAN || !server
      ? Effect.succeed(null)
      : call(() => import("./create-product-analytics-service")).pipe(
          Effect.flatMap(({ openProductAnalytics }) =>
            openProductAnalytics({
              runtimeConfig: services.runtimeConfig,
              server,
              page,
              onError,
            }),
          ),
        );
  const createLogic = Effect.gen(function* () {
    const [
      { ProductAnalyticsBackgroundLogic },
      { AnalyticsChoiceStorage },
      measured,
    ] = yield* Effect.all(
      [
        call(
          () =>
            import("@/features/product-analytics/logic/product-analytics-background-logic"),
        ),
        call(
          () =>
            import("@/features/product-analytics/storage/analytics-choice-storage"),
        ),
        openAnalytics,
      ],
      { concurrency: "unbounded" },
    );
    return new ProductAnalyticsBackgroundLogic({
      services,
      storage: deps.storage,
      auth,
      settings,
      server: measured && server,
      beforeAnswer: measured?.beforeAnswer ?? "nothing",
      analytics: measured?.analytics ?? new DisabledProductAnalyticsService(),
      choiceStorage: new AnalyticsChoiceStorage({ page }),
      now: () => Date.now(),
    });
  });
  const { module, load } = lazyBackgroundModule(
    services.errorHandling,
    () => runBoundaryEffect(createLogic),
    {
      track: "call",
      getStatus: "call",
      setConsent: "call",
      endForDeletion: "call",
    },
  );
  const { cleanup } = module;

  const usageEvents = new UsageEventsBackgroundLogic({
    pageInteractions,
    errorHandling,
    onboarding,
    isFirstPageAfterInstall: page !== null && isFirstPageAfterInstall(page),
    track: (event) => {
      if (server) sendUsage(module, event, onError);
    },
    now: () => Date.now(),
  });
  if (server) {
    runDetachedReport(
      call(() => usageEvents.initialize()),
      onError,
    );
    const start = () => runDetachedReport(call(load), onError);
    if (page) scheduleAfterIdle(start, 2_000);
    else start();
  }

  return {
    module: Object.assign(module, {
      cleanup: () =>
        runBoundaryEffect(
          call(() => usageEvents.cleanup()).pipe(Effect.andThen(call(cleanup))),
        ),
    }),
    usageEvents,
  };
}
