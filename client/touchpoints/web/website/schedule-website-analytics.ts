import { sendDetachedReport } from "@app/common/features/error-handling/utils/failure-report";
import { scheduleAfterIdle } from "@/features/core/utils/schedule-after-idle";

/** The page never waits for it. */
export function scheduleWebsiteAnalytics(): void {
  scheduleAfterIdle(() => {
    sendDetachedReport(
      () => import("./website-analytics-main"),
      // A blocker can refuse the file.
      () => {},
    );
  }, 3_000);
}
