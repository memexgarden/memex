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
  onStart,
  size = "sm",
  tooltip = "Record a voice message",
}: {
  disabled: boolean;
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
        onClick={() => void onStart()}
        disabled={disabled}
        aria-label={tooltip}
        size={size}
      >
        <MicIcon className="shrink-0" />
      </Button>
    </LazyTooltip>
  );
};
