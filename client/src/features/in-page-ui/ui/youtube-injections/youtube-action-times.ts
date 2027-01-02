import { formatYoutubeSelectionRange } from "./youtube-injection-helpers";
import { formatVideoTimestampForDuration } from "../video-range-selector/playback-time";

export function getYoutubeActionTimes({
  timelineSelection,
  videoTime,
  videoDuration,
}: {
  timelineSelection: number[];
  videoTime: number;
  videoDuration: number;
}) {
  const [selectedStart, selectedEnd] = timelineSelection;
  const currentTimestamp = formatVideoTimestampForDuration(
    videoTime,
    videoDuration,
  );
  const selectedTime = (percent: number) =>
    formatVideoTimestampForDuration(
      (percent / 100) * videoDuration,
      videoDuration,
    );
  const noteTimestamp =
    selectedStart == null
      ? currentTimestamp
      : selectedEnd == null
        ? selectedTime(selectedStart)
        : `${selectedTime(selectedStart)} – ${selectedTime(selectedEnd)}`;
  const addNoteTooltip =
    formatYoutubeSelectionRange({
      action: "Add note",
      videoDuration,
      selectedStart,
      selectedEnd,
      includeTimestamp: true,
    }) ?? `Add note at ${currentTimestamp}`;
  const snapshotTooltip = `Capture the current frame at ${currentTimestamp}`;
  const summarizeScopeTooltip =
    formatYoutubeSelectionRange({
      action: "Summarize",
      videoDuration,
      selectedStart,
      selectedEnd,
    }) ?? "Summarize entire video";
  return {
    currentTimestamp,
    noteTimestamp,
    addNoteTooltip,
    snapshotTooltip,
    summarizeScopeTooltip,
  };
}
