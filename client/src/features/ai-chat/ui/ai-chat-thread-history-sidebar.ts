import { mapSharedContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import {
  detectContentType,
  getContentIdForUrl,
} from "@app/common/features/core/utils/content/content-entity-utils";
import { getTweetIdFromUrl } from "@app/common/features/social-media/utils/twitter-url";
import type { AIChatOperationContext } from "./ai-chat-operation-context";
import { getCurrentPageThreadHistoryContentId } from "./ai-chat-references";

export type AIChatThreadHistorySidebarContext = Pick<
  AIChatOperationContext,
  "setState"
>;

type HistoryContext = Pick<
  AIChatOperationContext,
  "deps" | "getInputs" | "plugins" | "setState"
>;

function currentUrl(ctx: HistoryContext) {
  // X changes the address before the sidebar finishes loading the new post.
  // The status id belongs to the post even in its photo and video viewers.
  return (
    ctx.deps.readExternalPage?.()?.url ??
    ctx.deps.services.globalUIBrowser.getCurrentPageSourceUrlOverride() ??
    ctx.deps.services.globalUIBrowser.getCurrentUrl()
  );
}

function currentPageId(ctx: HistoryContext) {
  if (ctx.getInputs().displayContext !== "sidebar") return undefined;
  const url = currentUrl(ctx);
  const type = detectContentType(url);
  if (type !== "twitter" && type !== "twitterProfile") {
    return getCurrentPageThreadHistoryContentId(ctx);
  }
  const externalId =
    type === "twitter" ? getTweetIdFromUrl(url) : getContentIdForUrl(url);
  if (!externalId) return undefined;
  const loaded = ctx.getInputs().historyPage;
  // Older saves can have a different database ID for this same post.
  if (loaded?.type === type && loaded.external_id === externalId)
    return loaded.id;
  return mapSharedContentIdDeterministicSync({ type, externalId });
}

export function refreshOpenHistoryPage(
  ctx: HistoryContext & Pick<AIChatOperationContext, "getState">,
) {
  const inputs = ctx.getInputs();
  if (inputs.displayContext !== "sidebar" || inputs.readOnly || !inputs.hasUser)
    return;
  const { showThreadHistory, isThreadHistorySidebarOpen } = ctx.getState();
  const visible =
    inputs.controlledThreadHistorySidebarIsOpen ??
    (showThreadHistory && isThreadHistorySidebarOpen);
  if (!visible) return;
  // Keep the user's open history search on the active post. Its rows
  // are a short-lived preview tied to this menu's query and fold state.
  ctx.plugins.threadHistory.updatePageScope(currentPageId(ctx));
}

export function fetchAllThreads(ctx: HistoryContext) {
  if (ctx.getInputs().readOnly) return;
  ctx.setState({ deleteThreadError: null });
  ctx.plugins.threadHistory.reload({
    currentPageContentId: currentPageId(ctx),
  });
}

export function showThreadHistory(
  ctx: Pick<
    AIChatOperationContext,
    "deps" | "getInputs" | "plugins" | "setState"
  >,
) {
  if (ctx.getInputs().readOnly) {
    return;
  }
  ctx.setState({
    showThreadHistory: true,
    isThreadHistorySidebarOpen: true,
  });
  fetchAllThreads(ctx);
}

export function previewThreadHistorySidebarOverlay(
  ctx: Pick<
    AIChatOperationContext,
    "deps" | "getInputs" | "getState" | "plugins" | "setState"
  >,
) {
  if (
    ctx.getInputs().readOnly ||
    (ctx.getState().showThreadHistory &&
      ctx.getState().isThreadHistorySidebarOpen &&
      ctx.getState().threadHistorySidebarMode === "overlay")
  ) {
    return;
  }

  ctx.setState({
    showThreadHistory: true,
    isThreadHistorySidebarOpen: true,
    threadHistorySidebarMode: "overlay",
  });
  fetchAllThreads(ctx);
}

export function lockThreadHistorySidebar(
  ctx: Pick<
    AIChatOperationContext,
    "deps" | "getInputs" | "plugins" | "setState"
  >,
) {
  if (ctx.getInputs().readOnly) {
    return;
  }

  ctx.setState({
    showThreadHistory: true,
    isThreadHistorySidebarOpen: true,
    threadHistorySidebarMode: "locked",
  });
  fetchAllThreads(ctx);
}

export function closeThreadHistorySidebarOverlayPreview(
  ctx: Pick<AIChatOperationContext, "getState" | "setState">,
) {
  if (
    ctx.getState().threadHistorySidebarMode !== "overlay" ||
    !ctx.getState().isThreadHistorySidebarOpen
  ) {
    return;
  }

  ctx.setState({
    showThreadHistory: false,
    isThreadHistorySidebarOpen: false,
  });
}

export function hideThreadHistorySidebar(
  ctx: AIChatThreadHistorySidebarContext,
) {
  ctx.setState({
    showThreadHistory: false,
    isThreadHistorySidebarOpen: false,
  });
}

export function toggleThreadHistorySidebar(
  ctx: Pick<
    AIChatOperationContext,
    "deps" | "getInputs" | "getState" | "plugins" | "setState"
  >,
) {
  if (ctx.getInputs().readOnly) {
    return;
  }

  const nextIsOpen = !ctx.getState().isThreadHistorySidebarOpen;
  ctx.setState({
    showThreadHistory: nextIsOpen,
    isThreadHistorySidebarOpen: nextIsOpen,
  });

  if (nextIsOpen) {
    fetchAllThreads(ctx);
  }
}

export function toggleThreadHistorySidebarMode(
  ctx: Pick<AIChatOperationContext, "getState" | "setState">,
) {
  ctx.setState({
    threadHistorySidebarMode:
      ctx.getState().threadHistorySidebarMode === "overlay"
        ? "locked"
        : "overlay",
  });
}

export function setThreadHistorySidebarAvailableWidth(
  ctx: Pick<AIChatOperationContext, "getState" | "setState">,
  width: number,
) {
  const normalizedWidth = Math.max(0, Math.round(width));
  if (ctx.getState().threadHistorySidebarAvailableWidth === normalizedWidth) {
    return;
  }

  ctx.setState({
    threadHistorySidebarAvailableWidth: normalizedWidth,
  });
}

export function hideThreadHistory(ctx: AIChatThreadHistorySidebarContext) {
  ctx.setState({
    showThreadHistory: false,
    isThreadHistorySidebarOpen: false,
  });
}

export function openThreadHistoryMenu(
  ctx: AIChatThreadHistorySidebarContext,
  threadId: string,
  target: HTMLElement,
): void {
  ctx.setState({ threadHistoryMenu: { threadId, target } });
}

export function closeThreadHistoryMenu(
  ctx: AIChatThreadHistorySidebarContext,
): void {
  ctx.setState({ threadHistoryMenu: null });
}
