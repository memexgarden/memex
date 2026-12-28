import type { ContentScriptRemoteInterface } from "@/features/core/live/content-script/types";

type UiModule = "contentExtraction" | "contextMenu" | "notes" | "ui";

/** The standby answers these calls itself. */
export type StandbyAnswers = Omit<
  ContentScriptRemoteInterface,
  "events" | UiModule
>;

/** The calls of the background that only the in-page UI can answer. */
export const STANDBY_UI_CALLS: {
  [Module in UiModule]: Record<
    keyof ContentScriptRemoteInterface[Module],
    true
  >;
} = {
  contentExtraction: { getCurrentPageData: true, extractPageContent: true },
  contextMenu: {
    addHighlight: true,
    addNote: true,
    askAI: true,
    saveImage: true,
  },
  notes: { getNotesLoadState: true, loadThreadMessageSelectors: true },
  ui: {
    anchorAndScrollToSelector: true,
    openSidebar: true,
    toggleSidebar: true,
  },
};
