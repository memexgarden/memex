import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { useSidebarPreload } from "@/features/core/live/ui/use-sidebar-preload";
import { LazyTooltip } from "@/features/core/ui/components/lazy-tooltip";
import { Button as ButtonComponent } from "@/features/core/ui/coss/button";
import { CameraIcon, ClockIcon, ScrollTextIcon } from "@/features/icons/ui";
import type { ComponentProps, ReactNode } from "react";
import { TimedActionLabel } from "./timed-action-label";
import { ADD_NOTE_BEFORE_PLAYBACK_TOOLTIP } from "./constants";
import type { YouTubeInjectionLogic } from "./youtube-injection-logic";
import type { YouTubeInjectionLogicState } from "./youtube-injection-types";

const DESKTOP_READER_SNAPSHOT_TOOLTIP =
  "install the browser extension to create snapshots of videos";

export const YoutubeAddNoteAction = ({
  events,
  label,
  isMobile,
  isEmbedAddNoteDisabled,
  addNoteTooltip,
  noteTimestamp,
  actionTooltipPortalRoot,
  logic,
}: {
  events: EventEmitter<ExtUIEvent>;
  label: string;
  isMobile: boolean;
  isEmbedAddNoteDisabled: boolean;
  addNoteTooltip: ReactNode;
  noteTimestamp: ReactNode;
  actionTooltipPortalRoot: HTMLElement | undefined;
  logic: YouTubeInjectionLogic;
}) => {
  const preload = useSidebarPreload(events, "notes");
  const button = (
    <LazyTooltip
      render={
        <span className={isMobile ? "inline-flex" : "flex w-full min-w-0"} />
      }
      portalContainer={actionTooltipPortalRoot}
      side="bottom"
      align="center"
      sideOffset={4}
      content={isEmbedAddNoteDisabled ? undefined : addNoteTooltip}
    >
      <ButtonComponent
        {...preload}
        variant="ghost"
        className={isMobile ? undefined : "w-full min-w-0"}
        size={"sm"}
        onClick={(event) =>
          logic.createAnnotation({
            shiftKey: event.shiftKey,
          })
        }
        disabled={isEmbedAddNoteDisabled}
      >
        <ClockIcon size="16px" className="shrink-0" />
        <span className="truncate">{label}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {noteTimestamp}
        </span>
      </ButtonComponent>
    </LazyTooltip>
  );

  if (!isEmbedAddNoteDisabled) {
    return button;
  }

  return (
    <LazyTooltip
      render={<span className={"flex w-full"}>{button}</span>}
      portalContainer={actionTooltipPortalRoot}
      side="bottom"
      align="center"
      sideOffset={4}
      content={ADD_NOTE_BEFORE_PLAYBACK_TOOLTIP}
    />
  );
};

const YoutubeDesktopSnapshotAction = ({
  events,
  isViewerYoutubeInjection,
  snapshotTooltip,
  currentTimestamp,
  takeSnapshotLoadState,
  actionTooltipPortalRoot,
  logic,
}: {
  events: EventEmitter<ExtUIEvent>;
  isViewerYoutubeInjection: boolean;
  snapshotTooltip: ReactNode;
  currentTimestamp: string;
  takeSnapshotLoadState: YouTubeInjectionLogicState["takeSnapshotLoadState"];
  actionTooltipPortalRoot: HTMLElement | undefined;
  logic: YouTubeInjectionLogic;
}) => {
  const preload = useSidebarPreload(events, "notes");
  const button = (
    <LazyTooltip
      render={<span className="flex w-full min-w-0" />}
      portalContainer={actionTooltipPortalRoot}
      side="bottom"
      align="center"
      sideOffset={4}
      content={isViewerYoutubeInjection ? undefined : snapshotTooltip}
    >
      <ButtonComponent
        {...preload}
        variant="ghost"
        size="sm"
        className="group/timed-action w-full min-w-0"
        onClick={() => logic.takeSnapshot()}
        loading={takeSnapshotLoadState === "running"}
        disabled={isViewerYoutubeInjection}
      >
        {
          <>
            {<CameraIcon size="16px" className="shrink-0" />}
            <TimedActionLabel label="Snapshot" timestamp={currentTimestamp} />
          </>
        }
      </ButtonComponent>
    </LazyTooltip>
  );

  if (!isViewerYoutubeInjection) {
    return button;
  }

  return (
    <LazyTooltip
      render={button}
      portalContainer={actionTooltipPortalRoot}
      side="bottom"
      align="center"
      sideOffset={4}
      content={DESKTOP_READER_SNAPSHOT_TOOLTIP}
    />
  );
};

export const YoutubeDesktopSummarizeAction = ({
  events,
  summarizeTooltip,
  actionTooltipPortalRoot,
  logic,
}: {
  events: EventEmitter<ExtUIEvent>;
  summarizeTooltip: ReactNode;
  actionTooltipPortalRoot: HTMLElement | undefined;
  logic: YouTubeInjectionLogic;
}) => {
  const preload = useSidebarPreload(events, "chat");
  return (
    <LazyTooltip
      render={
        <ButtonComponent
          {...preload}
          variant="ghost"
          className="w-full min-w-0"
          size={"sm"}
          data-action-id="youtube-summarize"
          onClick={(event) =>
            logic.summarizeVideo({ adjustPrompt: event.shiftKey })
          }
        >
          <ScrollTextIcon size="16px" className="shrink-0" />
          <span className="truncate">Summarize</span>
        </ButtonComponent>
      }
      portalContainer={actionTooltipPortalRoot}
      side="bottom"
      align="center"
      sideOffset={4}
      content={summarizeTooltip}
    />
  );
};

/** Snapshot, Add Note and Summarize. Each takes an equal part of the row. */
export const YoutubeDesktopTimedActions = ({
  events,
  isViewerYoutubeInjection,
  snapshotTooltip,
  currentTimestamp,
  takeSnapshotLoadState,
  isEmbedAddNoteDisabled,
  addNoteTooltip,
  noteTimestamp,
  summarizeTooltip,
  actionTooltipPortalRoot,
  logic,
}: ComponentProps<typeof YoutubeDesktopSnapshotAction> &
  ComponentProps<typeof YoutubeDesktopSummarizeAction> &
  Omit<ComponentProps<typeof YoutubeAddNoteAction>, "label" | "isMobile">) => {
  const shared = { events, actionTooltipPortalRoot, logic };
  return (
    <>
      <div className="flex min-w-max flex-1">
        <YoutubeDesktopSnapshotAction
          {...shared}
          isViewerYoutubeInjection={isViewerYoutubeInjection}
          snapshotTooltip={snapshotTooltip}
          currentTimestamp={currentTimestamp}
          takeSnapshotLoadState={takeSnapshotLoadState}
        />
      </div>

      <div className="flex min-w-max flex-1">
        <YoutubeAddNoteAction
          {...shared}
          label="Add Note"
          isMobile={false}
          isEmbedAddNoteDisabled={isEmbedAddNoteDisabled}
          addNoteTooltip={addNoteTooltip}
          noteTimestamp={noteTimestamp}
        />
      </div>

      <div className="flex min-w-max flex-1">
        <YoutubeDesktopSummarizeAction
          {...shared}
          summarizeTooltip={summarizeTooltip}
        />
      </div>
    </>
  );
};
