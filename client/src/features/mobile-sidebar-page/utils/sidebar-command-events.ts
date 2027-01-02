import { getProviderNotConfiguredErrorCode } from "@app/common/features/self-hosting/types";
import type { LibrarySearchMode } from "@app/common/features/search/types";
import type { MobileSidebarDrawerAction } from "@/features/mobile-browser/types";
import type { OptionsContextType } from "@/features/core/live/options-script/types";
import { resolveUserLibraryIdByAnyId } from "@/features/core/utils/content-entity-cache";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type {
  MobileSidebarLayout,
  ResolvedMobileSidebarPageScope,
} from "../types";

type GlobalLogic = OptionsContextType["globalLogic"];

/** Opens the notes on a highlight's note, as the dashboard's "view note". */
export function openSelectorNotes(
  { globalLogic, events }: Pick<OptionsContextType, "globalLogic" | "events">,
  selectorId: string,
): void {
  const annotation =
    globalLogic.plugins.highlightAnchoring.findAnnotationsBySelectorId(
      selectorId,
    )[0];
  events.emitDetached({
    type: "sidebarOpen",
    route: "notes",
    mode: "sidebar",
    forceOpen: true,
    ...(annotation ? { notesContentEntityId: annotation.id } : {}),
  });
}

/** Opens Ask AI, about the page when its scope resolved. */
export function buildAskAiEvent(
  state: GlobalLogic["state"],
  scope: ResolvedMobileSidebarPageScope | null,
): ExtUIEvent {
  const contentId = scope
    ? (resolveUserLibraryIdByAnyId(state, scope.pageId) ?? scope.pageId)
    : undefined;
  return {
    type: "sidebarOpen",
    route: "agent-chat",
    mode: "sidebar",
    forceOpen: true,
    ...(contentId
      ? {
          tab: "summarize",
          initEditor: { "memex-reference": { contentId } },
        }
      : {}),
  };
}

/** Tells the person that the page was not saved. */
export function buildSaveErrorEvent(error: unknown): ExtUIEvent {
  const errorCode = getProviderNotConfiguredErrorCode(error);
  return {
    type: "showError",
    errorCategory: "red",
    message:
      "Error saving page: " +
      (error instanceof Error ? error.message : String(error)),
    ...(errorCode ? { errorCode } : {}),
  };
}

/** The sidebar event of a command that needs no other work. */
export function buildSidebarCommandEvent(params: {
  action: Exclude<MobileSidebarDrawerAction, "askAi" | "savePage">;
  layout: MobileSidebarLayout;
  searchMode?: LibrarySearchMode;
  triggerViewportY: number | undefined;
}): ExtUIEvent {
  const { action, layout, triggerViewportY } = params;
  if (action === "search" || action === "showNotes") {
    return {
      type: "sidebarOpen",
      route: action === "search" ? "search" : "notes",
      ...(params.searchMode ? { searchMode: params.searchMode } : {}),
      mode: "sidebar",
      forceOpen: true,
    };
  }
  if (action === "open") {
    return { type: "sidebarOpen", mode: "sidebar", forceOpen: true };
  }
  if (action === "menu") {
    // Next to the page the menu is the sidebar's own, inside it.
    return layout === "overlay"
      ? { type: "sidebarMenuOpenRequested", triggerViewportY }
      : { type: "sidebarOpen", mode: "sidebar", forceOpen: true };
  }
  return { type: "shortcutTriggered", shortcutId: action };
}
