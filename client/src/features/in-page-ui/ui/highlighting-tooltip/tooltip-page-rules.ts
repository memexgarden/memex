import type { TaskState } from "@app/common/features/core/logic/logic";
import type { UserSettings } from "@app/common/features/users/types";
import { isMemexGetStartedPage } from "@/features/core/utils/memex-url-utils";
import { getHighlightTooltipSetting } from "../../utils/highlight-tooltip-settings";
import { resolveCurrentContentEntity } from "./contracts";
import type { HighlightingTooltipCore } from "./tooltip-core";

/**
 * Whether the status of the open page is still on its way. The toolbar shows
 * then, and a save waits. Only the extension reads that status itself.
 */
export function isPageStillLoading(state: {
  pageReadyForStorageOps: boolean;
  csLoadState?: TaskState;
}): boolean {
  return (
    state.pageReadyForStorageOps !== true &&
    (state.csLoadState === "pristine" || state.csLoadState === "running")
  );
}

/**
 * Whether the toolbar stays away from the page. While the page loads, only the
 * settings tell whether the person turned the toolbar off.
 */
export function isPageWithoutToolbar(
  state: Parameters<typeof isPageStillLoading>[0],
  settings: UserSettings | undefined,
): boolean {
  return (
    state.pageReadyForStorageOps !== true &&
    (settings == null || !isPageStillLoading(state))
  );
}

/** Whether the tooltip must stay closed on the current page. */
export function isTooltipBlockedForCurrentPage(
  ctx: Pick<HighlightingTooltipCore, "deps" | "getState">,
): boolean {
  const state = ctx.getState();
  if (!state.isAutoHighlightActive && state.isDisabledForSession) {
    return true;
  }

  const { settings } = ctx.deps.globalLogic.plugins.settings.state;
  if (isPageWithoutToolbar(ctx.deps.globalLogic.state, settings)) {
    return true;
  }

  const highlightTooltipSetting = getHighlightTooltipSetting(settings);

  if (
    !state.isAutoHighlightActive &&
    !highlightTooltipSetting?.config?.enabled
  ) {
    return true;
  }

  const blocklist = highlightTooltipSetting?.config?.blocklist ?? [];
  const currentContentEntity = resolveCurrentContentEntity(
    ctx.deps.globalLogic.state,
  );
  const currentUrl = currentContentEntity?.url ?? window.location.href;

  if (isMemexGetStartedPage(currentUrl)) {
    return true;
  }

  return blocklist.some((blocklistItem) => currentUrl.includes(blocklistItem));
}
