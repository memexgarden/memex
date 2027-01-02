import { useLogic } from "@/features/core/logic/use-logic";
import { PhoneShellBars } from "@/features/in-page-ui/ui/phone-shell/bars";
import type { PhoneShellActionId } from "@/features/in-page-ui/ui/phone-shell/types";
import type { MobilePageHelperSidebarOpener } from "@/features/in-page-ui/ui/page-helper/types";
import { getReaderActions } from "@/features/in-page-ui/ui/phone-shell/reader-actions";
import {
  MobileInPageUiLogic,
  type MobileCoreChromeStateSource,
} from "@/features/in-page-ui/ui/phone-shell/mobile-in-page-ui-logic";
import { MobileSearchBox } from "@/features/search/ui/mobile-search-box";
import { MobileSearchBar } from "@/features/in-page-ui/ui/phone-shell/mobile-search-bar";
import { followPageBackground } from "@/features/in-page-ui/ui/phone-shell/page-background";
import { reservePageHeaderSpace } from "./page-header-space";
import { postMobileBridgeMessage } from "./runtime-globals";

export interface SidebarRuntimeCoreShellProps {
  chromeStateSource?: MobileCoreChromeStateSource;
  portalContainer: HTMLElement;
  sidebar: MobilePageHelperSidebarOpener;
  canSearchLibrary: boolean;
}

const IN_APP_BROWSER_ACTION_IDS: PhoneShellActionId[] = [
  "savePage",
  "ask",
  "notes",
  "tags",
  "search",
];

function fitBarsToPage(topBar: HTMLElement | null) {
  if (!topBar) return;
  const releaseSpace = reservePageHeaderSpace(topBar);
  const stopFollowing = followPageBackground(topBar.parentElement!);
  return () => {
    releaseSpace?.();
    stopFollowing();
  };
}

/**
 * The phone page chrome of the page helper, drawn by the shared phone frame's
 * bars: glass top bar (Back, title pill, "…") and glass bottom bar
 * (Save when needed, AI, Notes, Tags, Search). Library search runs in the
 * trusted sidebar view.
 * This page searches the article here, without opening the sheet.
 */
export function SidebarRuntimeCoreShell(props: SidebarRuntimeCoreShellProps) {
  const { logic: navigationLogic, state: navigationState } = useLogic({
    LogicClass: MobileInPageUiLogic,
    deps: {
      browserWindow: window,
      chromeStateSource: props.chromeStateSource,
    },
    inputs: {
      postMobileBridgeMessage,
      sidebar: props.sidebar,
    },
  });
  const title =
    navigationState.pushedTitle || navigationState.documentTitle || null;

  return (
    <PhoneShellBars
      topBarRef={fitBarsToPage}
      adapter={{
        title,
        canGoBack: true,
        onBack: navigationLogic.navigateBack,
        actionIds: navigationState.pageSearch
          ? ["search"]
          : IN_APP_BROWSER_ACTION_IDS,
        barsPlacement: "shell",
      }}
      actionConfigs={getReaderActions(navigationState, navigationLogic)}
      keyboardInset={navigationState.keyboardInset}
      searchControl={
        <MobileSearchBar
          key="search"
          logic={navigationLogic}
          state={navigationState}
        >
          <MobileSearchBox
            context="reader"
            canSearchLibrary={props.canSearchLibrary}
            mode={navigationState.searchMode}
            onSelect={navigationLogic.selectSearchMode}
            onOpenSearch={navigationLogic.openSearch}
            portalContainer={props.portalContainer}
          />
        </MobileSearchBar>
      }
      onToggleMenuSheet={navigationLogic.openMenu}
    />
  );
}
