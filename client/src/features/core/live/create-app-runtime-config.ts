import {
  createRuntimeConfig,
  type RuntimeConfig,
} from "@app/common/features/core/utils/runtime-config";
import { POSTHOG_PROJECT_KEY } from "@app/common/features/product-analytics/types";
import {
  getClientPublicEndpoints,
  getMemexWebRuntimeConfig,
} from "@/features/core/utils/api-url";

export interface ClientRuntimeConfig extends RuntimeConfig {
  readonly isWebApp: boolean;
  readonly releaseVersion: string;
  readonly posthogProjectKey: string;
  /** What a self-hosted server says about usage data. */
  readonly selfHostedUsageData: boolean | undefined;
}

export const createAppRuntimeConfig = (): ClientRuntimeConfig => {
  const environment = import.meta.env ?? {};
  const runtimeConfig = createRuntimeConfig({
    environment: {
      useEmulator: environment.VITE_USE_EMULATOR,
      mode: environment.MODE,
      publicOrigin: getClientPublicEndpoints().publicOrigin,
      isVitest: environment.VITEST,
      vitestPoolId: environment.VITEST_POOL_ID,
      vitestWorkerId: environment.VITEST_WORKER_ID,
      nodeEnv: environment.NODE_ENV,
    },
  });
  return Object.freeze({
    ...runtimeConfig,
    isWebApp: environment.ENVIRONMENT_WEB_APP,
    releaseVersion: environment.VITE_MEMEX_RELEASE_VERSION,
    posthogProjectKey:
      environment.VITE_TEST_POSTHOG_PROJECT_KEY ||
      // Work on Memex itself is no use of it.
      (environment.DEV ? "" : POSTHOG_PROJECT_KEY),
    selfHostedUsageData: getMemexWebRuntimeConfig()?.capabilities?.usageData,
  });
};
