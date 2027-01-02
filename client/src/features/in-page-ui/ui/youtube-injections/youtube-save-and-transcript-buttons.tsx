import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { useSidebarPreload } from "@/features/core/live/ui/use-sidebar-preload";
import { Button as ButtonComponent } from "@/features/core/ui/coss/button";
import { BookOpenIcon, HeartIcon } from "@/features/icons/ui";
import type { YouTubeInjectionLogic } from "./youtube-injection-logic";

export const YoutubeTranscriptButton = ({
  events,
  variant,
  isMobileInjection,
  logic,
}: {
  events: EventEmitter<ExtUIEvent>;
  variant: "default" | "ghost";
  isMobileInjection: boolean;
  logic: YouTubeInjectionLogic;
}) => {
  const preload = useSidebarPreload(events, "transcript");
  return (
    <ButtonComponent
      {...preload}
      variant={variant}
      className={isMobileInjection ? undefined : "w-full min-w-0"}
      size={"sm"}
      onClick={() => logic.openTranscriptInSidebar()}
    >
      {
        <>
          {<BookOpenIcon size="16px" className="shrink-0" />}
          {"Transcript"}
        </>
      }
    </ButtonComponent>
  );
};

export const YoutubeSaveVideoButton = ({
  isSaved,
  logic,
}: {
  isSaved: boolean;
  logic: YouTubeInjectionLogic;
}) => (
  <ButtonComponent
    variant="ghost"
    className="min-w-0 flex-1"
    aria-label={isSaved ? "Saved" : "Save Video"}
    size={"sm"}
    onClick={() => logic.saveVideo()}
    aria-pressed={isSaved}
  >
    {
      <>
        {isSaved ? (
          <HeartIcon size="16px" className="shrink-0" fill="currentColor" />
        ) : (
          <HeartIcon size="16px" className="shrink-0" />
        )}
        {isSaved ? "Saved" : "Save"}
      </>
    }
  </ButtonComponent>
);
