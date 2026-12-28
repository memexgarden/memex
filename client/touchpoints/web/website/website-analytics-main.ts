import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import { runDetachedReport } from "@app/common/features/error-handling/utils/failure-report";
import { Effect } from "effect";
import { AuthStorage } from "@/features/auth/storage/auth-storage";
import { getAuthSessionStorageKey } from "@/features/auth/utils/web-session-hint";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { openProductAnalytics } from "@/features/core/live/create-product-analytics-service";
import { getApiUrl } from "@/features/core/utils/api-url";
import { isPrivacyPage } from "@/features/legal/utils/usage-question-place";
import { WebsiteAnalyticsBackgroundLogic } from "@/features/product-analytics/logic/website-analytics-background-logic";
import { AnalyticsChoiceStorage } from "@/features/product-analytics/storage/analytics-choice-storage";
import { getMeasuredServerHere } from "@/features/product-analytics/utils/availability";
import { refusesAllTracking } from "@/features/product-analytics/utils/before-answer";

const runtimeConfig = createAppRuntimeConfig();
const server = getMeasuredServerHere({
  runtimeConfig,
  isObsidian: false,
  page: window,
});
const logger = new ConsoleLoggerService({ minLevel: "debug" });
const onError = (error: unknown) =>
  logger.warn("Website analytics failed", { error });
const call = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (error) => error });

/** A browser can refuse storage. Then it holds no session either. */
function getPageStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The question can open later, such as after a sign-out in another tab. */
function showQuestionOnceOpen(
  logic: WebsiteAnalyticsBackgroundLogic,
  { isInPolicy }: { isInPolicy: boolean },
): void {
  let isLoaded = false;
  const show = () => {
    if (isLoaded || !logic.state.isOpen) return;
    isLoaded = true;
    runDetachedReport(
      call(() => import("./website-usage-question-main")).pipe(
        Effect.map(({ showWebsiteUsageQuestion }) =>
          showWebsiteUsageQuestion(logic, { isInPolicy }),
        ),
      ),
      onError,
    );
  };
  logic.subscribe(show);
  show();
}

if (server) {
  runDetachedReport(
    Effect.gen(function* () {
      const measured = yield* openProductAnalytics({
        runtimeConfig,
        server,
        page: window,
        onError,
      });
      if (!measured) return;
      const isExplanation = isPrivacyPage(window.location.pathname);
      const auth = new AuthStorage({
        sessionStorage: null,
        localStorage: getPageStorage(),
      });
      const sessionKey = getAuthSessionStorageKey(getApiUrl());
      const logic = new WebsiteAnalyticsBackgroundLogic({
        ...measured,
        mayAsk: !refusesAllTracking(window),
        isExplanation,
        readSession: () => auth.getStoredSession(sessionKey),
        choiceStorage: new AnalyticsChoiceStorage({ page: window }),
        logger,
        now: () => Date.now(),
      });
      yield* call(() => logic.initialize());
      showQuestionOnceOpen(logic, { isInPolicy: isExplanation });
    }),
    onError,
  );
}
