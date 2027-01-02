import { PlayIcon } from "@/features/icons/ui";
import { formatSecondsToHHMMSS } from "@app/common/features/core/utils/format-time";
import {
  MemexReferenceChipView,
  type MemexReferenceChipState,
} from "./reference-chip-view";

export function NoteTimeRange({
  id,
  videoTitle,
  start,
  end,
  state,
  tooltip,
  onSeek,
}: {
  id: string;
  videoTitle?: string;
  start: number;
  end: number;
  state: MemexReferenceChipState;
  tooltip: string;
  onSeek: (event: React.MouseEvent<HTMLElement>, time: number) => void;
}) {
  const startLabel = formatSecondsToHHMMSS(start);
  const endLabel = formatSecondsToHHMMSS(end);
  return (
    <span
      contentEditable={false}
      className="inline-flex max-w-full items-baseline me-1 gap-1 whitespace-nowrap *:first:me-0 *:last:gap-0"
    >
      <MemexReferenceChipView
        id={id}
        kind="youtube-segment"
        state={state}
        icon={<PlayIcon />}
        label={startLabel}
        accessibleLabel={`Jump to start time ${startLabel}`}
        tooltip={tooltip}
        onActivate={(event) => onSeek(event, start)}
      />
      <span aria-hidden="true" className="text-muted-foreground">
        –
      </span>
      <MemexReferenceChipView
        id={id}
        kind="youtube-segment"
        state={state}
        icon={<></>}
        label={videoTitle ? `${endLabel} ${videoTitle}` : endLabel}
        accessibleLabel={`Jump to end time ${endLabel}${videoTitle ? ` on ${videoTitle}` : ""}`}
        tooltip={tooltip}
        onActivate={(event) => onSeek(event, end)}
      />
    </span>
  );
}
