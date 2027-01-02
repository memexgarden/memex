import { useSyncExternalStore, type ComponentProps } from "react";
import {
  subscribeToBrowserDeviceInfo,
  getBrowserDeviceInfoSnapshot,
  getDefaultBrowserDeviceInfo,
} from "@/features/core/ui/browser-device-info";
import { Button } from "@/features/core/ui/coss/button";
import { LazyTooltip } from "@/features/core/ui/components/lazy-tooltip";
import { MicIcon } from "@/features/icons/ui";

export const RecordingTrigger = ({
  disabled,
  isLoading,
  onIntent,
  onStart,
  size = "sm",
  tooltip = "Record a voice message",
}: {
  disabled: boolean;
  /** A press waits for the recorder. */
  isLoading: boolean;
  /** The pointer or the focus reached the button, so a press can follow. */
  onIntent: () => void;
  onStart: () => Promise<void>;
  size?: ComponentProps<typeof Button>["size"];
  tooltip?: string;
}) => {
  const tooltipDeviceInfo = useSyncExternalStore(
    subscribeToBrowserDeviceInfo,
    getBrowserDeviceInfoSnapshot,
    getDefaultBrowserDeviceInfo,
  );

  return (
    <LazyTooltip
      render={<span />}
      disabled={!tooltipDeviceInfo.shouldUseHoverInteractions}
      disableHoverablePopup
      delay={0}
      placement={"top"}
      offset={4}
      content={tooltip}
    >
      <Button
        variant="ghost"
        onPointerEnter={onIntent}
        onPointerDown={onIntent}
        onFocus={onIntent}
        onClick={() => void onStart()}
        disabled={disabled}
        loading={isLoading}
        aria-label={tooltip}
        size={size}
      >
        <MicIcon className="shrink-0" />
      </Button>
    </LazyTooltip>
  );
};
