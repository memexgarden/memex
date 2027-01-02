import {
  BotIcon,
  CommentIcon,
  HashIcon,
  HeartIcon,
  SearchIcon,
} from "@/features/icons/ui";
import {
  getCurrentMobilePage,
  getMobilePageSavedState,
  type MobileInPageUiLogic,
  type MobileInPageUiLogicState,
} from "./mobile-in-page-ui-logic";
import type { PhoneShellActionConfig } from "./bars";
import type { PhoneShellActionId } from "./types";

export function getReaderActions(
  navigationState: MobileInPageUiLogicState,
  navigationLogic: MobileInPageUiLogic,
): Partial<Record<PhoneShellActionId, PhoneShellActionConfig>> {
  const isPageSaved = getMobilePageSavedState(navigationState);
  return {
    ask: {
      icon: BotIcon,
      label: "Ask",
      onClick: navigationLogic.openAskAi,
    },
    notes: {
      icon: CommentIcon,
      iconFilled: getCurrentMobilePage(navigationState)?.hasNotes,
      label: "Notes",
      onClick: navigationLogic.openNotes,
    },
    search: {
      icon: SearchIcon,
      label: "Search",
      onClick: navigationLogic.openSearch,
    },
    tags: {
      icon: HashIcon,
      label: "Tags",
      ariaLabel: "Add Tags",
      onClick: navigationLogic.openTags,
    },
    savePage:
      isPageSaved === false
        ? {
            icon: HeartIcon,
            label: "Save",
            ariaLabel: "Save Page",
            onClick: navigationLogic.savePage,
          }
        : undefined,
  };
}
