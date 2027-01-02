/** What the build says about the default server of the extension. */
import { resolveMemexPublicEndpoints } from "@app/common/features/core/utils/public-endpoints";

type BackendProfileConfig = {
  hostedAppOrigin: string;
  hostedWebAppOrigin: string;
  bundledWebAppOrigin: string | undefined;
  isLocalWebRuntime: boolean;
};

let config: BackendProfileConfig;

export function configureExtensionBackendProfiles(
  value: BackendProfileConfig,
): void {
  config = value;
}

export const getBackendProfileConfig = (): BackendProfileConfig => config;

export const getDefaultOrigin = () =>
  resolveMemexPublicEndpoints(config.hostedAppOrigin).publicOrigin;
