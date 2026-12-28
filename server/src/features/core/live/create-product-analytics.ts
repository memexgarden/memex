import { CryptoService } from "@app/common/features/core/services/crypto-service";
import { resolveMemexServicesOrigin } from "@app/common/features/core/utils/public-endpoints";
import { POSTHOG_PROJECT_KEY } from "@app/common/features/product-analytics/types";
import { Effect } from "effect";
import { DeleteUsageDataLogic } from "../../product-analytics/logic/delete-usage-data-logic";
import { DisabledProductAnalyticsService } from "../../product-analytics/services/disabled-product-analytics-service";
import { MemexGardenAnalyticsService } from "../../product-analytics/services/memex-garden-analytics-service";
import { PostHogService } from "../../product-analytics/services/posthog-service";
import type { ProductAnalyticsServiceInterface } from "../../product-analytics/services/types";
import { getUsageDataDeletion } from "../../product-analytics/utils/usage-data-deletion";
import { getEnv } from "../utils/env";

/** Shorter than a self-hosted server waits for the answer. */
const DELETION_BATCH_WAIT_MS = 2_000;

const createCrypto = () => new CryptoService(globalThis.crypto);
const createFetch = () => globalThis.fetch.bind(globalThis);

const createPostHogService = () =>
  new PostHogService({
    crypto: createCrypto(),
    fetch: createFetch(),
    apiKey: getEnv("POSTHOG_PERSONAL_API_KEY").trim(),
    projectId: getEnv("POSTHOG_PROJECT_ID").trim(),
  });

export function createProductAnalyticsService(): ProductAnalyticsServiceInterface {
  const deletion = getUsageDataDeletion({
    projectKey: POSTHOG_PROJECT_KEY,
    // Only a self-hosted server has an instance ID.
    selfHosted: Boolean(getEnv("MEMEX_INSTANCE_ID")),
  });
  switch (deletion) {
    case "nobody":
      return new DisabledProductAnalyticsService();
    case "memex-garden":
      return new MemexGardenAnalyticsService({
        fetch: createFetch(),
        hostedOrigin: resolveMemexServicesOrigin(getEnv("MEMEX_SERVICES_URL")),
      });
    case "posthog":
      return createPostHogService();
  }
}

export function createDeleteUsageDataWorkflow(
  selfHosted: boolean,
): DeleteUsageDataLogic {
  const deletion = getUsageDataDeletion({
    projectKey: POSTHOG_PROJECT_KEY,
    selfHosted,
  });
  return new DeleteUsageDataLogic({
    usageData: deletion === "posthog" ? createPostHogService() : null,
    crypto: createCrypto(),
    waitForOthers: Effect.sleep(DELETION_BATCH_WAIT_MS),
  });
}
