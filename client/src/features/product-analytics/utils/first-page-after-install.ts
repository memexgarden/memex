import { EXTENSION_ONBOARDING_QUERY_PARAM } from "@app/common/features/core/utils/onboarding/extension-onboarding-progress";

/** The extension opens this page once, right after it was installed. */
export function isFirstPageAfterInstall({
  location,
  performance,
}: Pick<Window, "location" | "performance">): boolean {
  const [navigation] = performance.getEntriesByType(
    "navigation",
  ) as PerformanceNavigationTiming[];
  return (
    location.pathname === "/auth" &&
    navigation?.type === "navigate" &&
    new URLSearchParams(location.search).get(
      EXTENSION_ONBOARDING_QUERY_PARAM,
    ) === "1"
  );
}
