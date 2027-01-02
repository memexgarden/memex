import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { useSidebarPreload } from "@/features/core/live/ui/use-sidebar-preload";
import { useLogic } from "@/features/core/logic/use-logic";
import { resolveCurrentContentEntity } from "@/features/core/utils/content-entity-cache";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/types";
import type { StandbyTriggerHandoff } from "../../types";
import {
  isTriggerBlockedForUrl,
  resolveSidebarPageSummary,
} from "../../utils/sidebar-page-summary";
import { SidebarCurrentPageNotesLogic } from "../sidebar/sidebar-current-page-notes-logic";
import { SidebarPageLocationLogic } from "../sidebar/sidebar-page-location-logic";
import { resolveSidebarSettingValues } from "../sidebar/sidebar-setting-values";
import { SidebarTrigger } from "../sidebar/sidebar-trigger";
import { SiteShellTriggerLogic } from "./site-shell-trigger-logic";

/** The corner button of a page whose sidebar did not load yet. */
export function SiteShellTrigger({
  events,
  globalLogic,
  openRibbon,
  standbyTrigger,
}: {
  events: EventEmitter<ExtUIEvent>;
  globalLogic: ContentScriptGlobalUILogic;
  openRibbon: () => void;
  standbyTrigger: StandbyTriggerHandoff | undefined;
}) {
  const globalState = useLogicState(globalLogic);
  const { settings } = useLogicState(globalLogic.plugins.settings);
  const { state: location } = useLogic({
    LogicClass: SidebarPageLocationLogic,
    deps: { globalReader: globalLogic.reader },
    initialInputs: {},
  });
  const { state: notes } = useLogic({
    LogicClass: SidebarCurrentPageNotesLogic,
    deps: { globalReader: globalLogic.reader },
  });
  const { logic } = useLogic({
    LogicClass: SiteShellTriggerLogic,
    deps: {},
    inputs: { openRibbon },
  });
  const preload = useSidebarPreload(events);
  const page = resolveCurrentContentEntity(globalState);
  const { sidebarTriggerSetting, triggerPosition, triggerSize } =
    resolveSidebarSettingValues({
      highlightColorsSetting: settings?.highlightColors,
      inpageUiSettings: settings?.inpageUi,
    });
  const isShown =
    globalState.loadState === "success" &&
    (globalState.pageReadyForStorageOps ||
      location.isTwitterHomeTimelinePage) &&
    !isTriggerBlockedForUrl(
      sidebarTriggerSetting?.config,
      page?.url ?? location.pageHref,
    );
  if (!isShown) return null;
  const { tagCount, tagsCountLabel, isPageSaved } = resolveSidebarPageSummary({
    page,
    isOptimisticallySaved:
      page != null && globalState.optimisticSavedContentEntityIds.has(page.id),
    personalNoteCount: notes.personalCount,
  });
  return (
    <div
      className="contents"
      data-memex-shell-trigger
      onClickCapture={logic.handlePress}
      onMouseLeave={logic.handleLeave}
      // The pointer already loads the sidebar when it comes to the corner.
      onPointerDown={preload.onPointerDown}
      onFocus={preload.onFocus}
    >
      <SidebarTrigger
        events={events}
        triggerPosition={triggerPosition}
        triggerSize={triggerSize}
        openActionRibbon={logic.open}
        notes={notes}
        tagCount={tagCount}
        tagsCountLabel={tagsCountLabel}
        isPageSaved={isPageSaved}
        standbyTrigger={standbyTrigger}
      />
    </div>
  );
}
