import type {
  SearchComponentInnerProps,
  SearchComponentProps,
} from "./search-component-props";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import { getInactiveTwitterBotDashboardViewerState } from "@/features/twitter-bot/types";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import {
  createFeatureFlagAccessContext,
  isFeatureFlagEnabled,
} from "@app/common/features/core/utils/settings/feature-flag-access";
import {
  NAMED_ENTITY_INDEXING_FEATURE_FLAG_ID,
  SHARING_VIEWS_FEATURE_FLAG_ID,
} from "@app/common/features/feature-flags/types";
import type { ViewListItem } from "@app/common/features/views/types";

const EMPTY_GLOBAL_VIEWS: ViewListItem[] = [];
const INACTIVE_TWITTER_BOT_DASHBOARD_VIEWER =
  getInactiveTwitterBotDashboardViewerState();

/** Adds what the results surface takes from the UI context to the props of its parent. */
export const useSearchComponentRuntimeProps = (
  props: SearchComponentProps,
): SearchComponentInnerProps => {
  const context = useUIContext();
  const { globalLogic } = context;
  const globalState = useLogicState(globalLogic);
  const settingsState = useLogicState(globalLogic.plugins.settings);
  const viewsState = useLogicState(globalLogic.plugins.views);
  const { user } = globalState;
  const featureFlagConfig = settingsState.settings?.featureFlags?.config;
  const isFlagEnabled = (flagId: string) =>
    isFeatureFlagEnabled({
      flagId,
      config: featureFlagConfig,
      context: createFeatureFlagAccessContext({
        user,
        runtimeConfig: context.services.runtimeConfig,
      }),
    });
  return {
    ...props,
    services: context.services,
    uiCapabilities: context.uiCapabilities,
    bgModules: context.bgModules,
    events: context.events,
    globalLogic,
    shadowRoot: context.shadowRoot,
    currentUserId: user?.id,
    deviceInfo: globalState.deviceInfo,
    isMobile: globalState.isMobile,
    searchResultDateFormat:
      settingsState.settings?.searchResultDateFormat?.config,
    twitterClaimDashboardNotice:
      globalState.twitterClaimDashboardNotice ?? null,
    twitterBotDashboardViewer:
      globalState.twitterBotDashboardViewer ??
      INACTIVE_TWITTER_BOT_DASHBOARD_VIEWER,
    hasAuthSession: globalState.hasAuthSession,
    globalViews: viewsState.views ?? EMPTY_GLOBAL_VIEWS,
    globalViewsLoadState: viewsState.loadState,
    canShareViews: isFlagEnabled(SHARING_VIEWS_FEATURE_FLAG_ID),
    canUseNamedEntityIndexing: isFlagEnabled(
      NAMED_ENTITY_INDEXING_FEATURE_FLAG_ID,
    ),
  };
};
