import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { useSidebarPreload } from "@/features/core/live/ui/use-sidebar-preload";
import { LazyTooltip } from "@/features/core/ui/components/lazy-tooltip";
import { Button as ButtonComponent } from "@/features/core/ui/coss/button";
import { CameraIcon, ScrollTextIcon } from "@/features/icons/ui";
import type { ReactNode } from "react";
import type { YouTubeInjectionLogic } from "./youtube-injection-logic";
import type { YouTubeInjectionLogicState } from "./youtube-injection-types";

export const mobileActionButtonType = (isActive: boolean) =>
  isActive ? "default" : "ghost";

export const YoutubeMobileActionRow = ({
  events,
  addNoteAction,
  transcriptButton,
  takeSnapshotLoadState,
  snapshotTooltip,
  summarizeTooltip,
  actionTooltipPortalRoot,
  logic,
}: {
  events: EventEmitter<ExtUIEvent>;
  addNoteAction: ReactNode;
  transcriptButton: ReactNode;
  takeSnapshotLoadState: YouTubeInjectionLogicState["takeSnapshotLoadState"];
  snapshotTooltip: ReactNode;
  summarizeTooltip: ReactNode;
  actionTooltipPortalRoot: HTMLElement | undefined;
  logic: YouTubeInjectionLogic;
}) => {
  const snapshotPreload = useSidebarPreload(events, "notes");
  const summarizePreload = useSidebarPreload(events, "chat");
  return (
    <div className="m-1 flex flex-1 items-center">
      <div className="flex-auto min-w-fit flex">{addNoteAction}</div>

      <div className="flex-auto min-w-fit flex">
        <LazyTooltip
          render={
            <ButtonComponent
              {...snapshotPreload}
              variant={mobileActionButtonType(
                takeSnapshotLoadState === "running",
              )}
              size={"sm"}
              onClick={() => logic.takeSnapshot()}
              loading={takeSnapshotLoadState === "running"}
            >
              {
                <>
                  {<CameraIcon size="16px" className="shrink-0" />}
                  {"Snapshot"}
                </>
              }
            </ButtonComponent>
          }
          portalContainer={actionTooltipPortalRoot}
          side="bottom"
          align="center"
          sideOffset={4}
          content={snapshotTooltip}
        />
      </div>

      <div className="flex-auto min-w-fit flex">
        <LazyTooltip
          render={
            <ButtonComponent
              {...summarizePreload}
              variant={mobileActionButtonType(false)}
              size={"sm"}
              onClick={(event) =>
                logic.summarizeVideo({
                  adjustPrompt: event.shiftKey,
                })
              }
            >
              {
                <>
                  {<ScrollTextIcon size="16px" className="shrink-0" />}
                  {"Summarize"}
                </>
              }
            </ButtonComponent>
          }
          portalContainer={actionTooltipPortalRoot}
          side="bottom"
          align="center"
          sideOffset={4}
          content={summarizeTooltip}
        />
      </div>

      <div className="flex-auto min-w-fit flex">{transcriptButton}</div>
    </div>
  );
};
