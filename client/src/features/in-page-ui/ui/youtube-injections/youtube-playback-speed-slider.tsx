import { cn } from "@/features/core/ui/coss/lib/utils";
import { Slider } from "@/features/core/ui/coss/slider";
import { Button as ButtonComponent } from "@/features/core/ui/coss/button";
import { MinusIcon, PlusIcon } from "@/features/icons/ui";
import {
  MAX_PLAYBACK_SPEED,
  MIN_PLAYBACK_SPEED,
  PLAYBACK_SPEED_STEP,
} from "./constants";
import { formatPlaybackSpeed } from "./youtube-playback-speed-controls";

export const PlaybackSpeedSlider = ({
  isMobileInjection,
  playbackSpeed,
  setPlaybackSpeed,
}: {
  isMobileInjection: boolean;
  playbackSpeed: number;
  setPlaybackSpeed: (speed: number) => void;
}) => (
  <div
    className={cn(
      `min-h-12 box-border flex items-center gap-2 py-2 px-4 bg-background ${(isMobileInjection ? "mobile" : "popout") === "mobile" ? "border-b" : "border-b-0"}`,
    )}
  >
    <ButtonComponent
      variant="ghost"
      size="icon-sm"
      className="shrink-0"
      aria-label={"Decrease speed"}
      onClick={() => setPlaybackSpeed(playbackSpeed - PLAYBACK_SPEED_STEP)}
      disabled={playbackSpeed <= MIN_PLAYBACK_SPEED}
    >
      {<MinusIcon size="16px" className="shrink-0" />}
    </ButtonComponent>
    <Slider
      min={MIN_PLAYBACK_SPEED}
      max={MAX_PLAYBACK_SPEED}
      step={PLAYBACK_SPEED_STEP}
      value={playbackSpeed}
      onValueChange={(value) =>
        setPlaybackSpeed(typeof value === "number" ? value : value[0])
      }
      className="flex-1 w-full min-w-0"
    ></Slider>
    <ButtonComponent
      variant="ghost"
      size="icon-sm"
      className="shrink-0"
      aria-label={"Increase speed"}
      onClick={() => setPlaybackSpeed(playbackSpeed + PLAYBACK_SPEED_STEP)}
      disabled={playbackSpeed >= MAX_PLAYBACK_SPEED}
    >
      {<PlusIcon size="16px" className="shrink-0" />}
    </ButtonComponent>
    <span className="w-10.5 min-w-10.5 shrink-0 text-xs font-semibold text-muted-foreground text-right">
      {formatPlaybackSpeed(playbackSpeed)}x
    </span>
  </div>
);
