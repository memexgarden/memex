import type { ComponentProps } from "react";
import type { TakeHeldVideoMenuUse } from "@/features/media-transcription/ui/video-action-menu/hold-video-menu-requests";
import { LazyVideoActionMenu } from "@/features/media-transcription/ui/video-action-menu/lazy-video-action-menu";
import { VideoTranscription } from "@/features/media-transcription/ui/video-actionbutton";

/**
 * The menu of the video buttons, and what answers the buttons. The buttons can
 * stand on the page before both. A press from that time waits, and the menu
 * takes it here.
 */
export function SiteVideoActions({
  context,
  hasTranscripts,
  takeHeldMenuUse,
}: {
  context: ComponentProps<typeof VideoTranscription>;
  /** X brings its own video button, which opens the same menu. */
  hasTranscripts: boolean;
  takeHeldMenuUse: TakeHeldVideoMenuUse;
}) {
  return (
    <>
      <LazyVideoActionMenu takeHeldUse={takeHeldMenuUse} />
      {hasTranscripts ? <VideoTranscription {...context} /> : null}
    </>
  );
}
