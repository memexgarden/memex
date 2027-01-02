import type { ExtGlobalUIState } from "@/features/global-ui-state/types";
import type { ExtUIDependencies } from "@/features/global-ui-state/ui/global-ui-logic-types";
import type { GlobalUIPluginHost } from "@/features/global-ui-state/ui/global-ui-plugin-host";
import { SettingsGlobalPlugin } from "@/features/settings/ui/settings-global-plugin";

export interface SettingsPluginParams {
  deps: Pick<ExtUIDependencies, "pageHelperMode"> & {
    bgModules: Pick<
      ExtUIDependencies["bgModules"],
      "aiExecutions" | "auth" | "errorHandling" | "settings"
    >;
    services: Pick<
      ExtUIDependencies["services"],
      "browserLocation" | "keyboardShortcuts" | "logger"
    >;
  };
  /** The Logic that owns the plugin. The plugin calls it only later. */
  getHost(): Pick<
    GlobalUIPluginHost,
    "getState" | "isPageReadyForStorageOps" | "setSharedState"
  > & { events: Pick<GlobalUIPluginHost["events"], "emitDetached"> };
}

/** The settings of the signed-in account, for the Logic of an app. */
export function createSettingsGlobalPlugin({
  deps,
  getHost,
}: SettingsPluginParams): SettingsGlobalPlugin {
  return new SettingsGlobalPlugin({
    logger: deps.services.logger,
    getUser: () => getHost().getState().user,
    updateUserSettings: (settings) => {
      const { user } = getHost().getState();
      if (!user) return;
      getHost().setSharedState({
        user: { ...user, settings },
      } as Partial<ExtGlobalUIState>);
    },
    auth: deps.bgModules.auth,
    pageHelperMode: deps.pageHelperMode,
    errorHandling: deps.bgModules.errorHandling,
    settings: deps.bgModules.settings,
    aiExecutions: deps.bgModules.aiExecutions,
    keyboardShortcuts: deps.services.keyboardShortcuts,
    browserLocation: deps.services.browserLocation,
    events: {
      emitDetached: (event) => getHost().events.emitDetached(event),
    },
    isPageReadyForStorageOps: () => getHost().isPageReadyForStorageOps(),
  });
}
