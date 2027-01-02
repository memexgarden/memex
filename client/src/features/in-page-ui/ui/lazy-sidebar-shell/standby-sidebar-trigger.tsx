import { useLogic } from "@/features/core/logic/use-logic";
import { resolveCurrentContentEntity } from "@/features/core/utils/content-entity-cache";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { resolveSidebarPageSummary } from "../../utils/sidebar-page-summary";
import { SidebarCurrentPageNotesLogic } from "../sidebar/sidebar-current-page-notes-logic";
import { SidebarTrigger } from "../sidebar/sidebar-trigger";
import type { LazySidebarShellLogic } from "./lazy-sidebar-shell-logic";
import type { InPageSidebarProps } from "./types";

/** The corner button of a sidebar that did not load yet. */
export function StandbySidebarTrigger({
  events,
  globalLogic,
  logic,
  triggerPosition,
  triggerSize,
  standbyTrigger,
}: Pick<InPageSidebarProps, "events" | "globalLogic" | "standbyTrigger"> & {
  logic: LazySidebarShellLogic;
  triggerPosition: "top" | "bottom";
  triggerSize: "small" | "medium" | "large";
}) {
  const globalState = useLogicState(globalLogic);
  const { state: notes } = useLogic({
    LogicClass: SidebarCurrentPageNotesLogic,
    deps: { globalReader: globalLogic.reader },
  });
  const page = resolveCurrentContentEntity(globalState);
  const { tagCount, tagsCountLabel, isPageSaved } = resolveSidebarPageSummary({
    page,
    isOptimisticallySaved:
      page != null && globalState.optimisticSavedContentEntityIds.has(page.id),
    personalNoteCount: notes.personalCount,
  });

  return (
    <div
      className="contents"
      onClickCapture={logic.handleTriggerPress}
      onMouseLeave={logic.handleTriggerLeave}
    >
      <SidebarTrigger
        events={events}
        triggerPosition={triggerPosition}
        triggerSize={triggerSize}
        openActionRibbon={logic.openActionRibbon}
        notes={notes}
        tagCount={tagCount}
        tagsCountLabel={tagsCountLabel}
        isPageSaved={isPageSaved}
        standbyTrigger={standbyTrigger}
      />
    </div>
  );
}
