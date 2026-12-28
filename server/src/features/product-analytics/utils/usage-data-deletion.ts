import { isPostHogProjectKey } from "@app/common/features/product-analytics/types";

/**
 * Who deletes the usage data of the accounts of this server. Nobody has to
 * in a copy of Memex without a PostHog project, because nothing is ever sent.
 */
export function getUsageDataDeletion({
  projectKey,
  selfHosted,
}: {
  projectKey: string;
  selfHosted: boolean;
}): "nobody" | "memex-garden" | "posthog" {
  if (!isPostHogProjectKey(projectKey)) return "nobody";
  // Only memex.garden has the key that can delete at PostHog.
  return selfHosted ? "memex-garden" : "posthog";
}
