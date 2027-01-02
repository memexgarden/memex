import { TypeIcon } from "@/features/icons/ui";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { BaseGlobalUILogicType } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { MenuItem } from "@/features/core/ui/components/responsive-menu";
import { Switch } from "@/features/core/ui/coss/switch";
import { MobileSheetButton } from "@/features/mobile-bottom-sheet/ui/sheet-button";
import {
  isLoadingSetting,
  SystemTooltipSettingLogic,
} from "./system-tooltip-setting-logic";

/** The menu row that turns the phone's own selection menu on. */
export function SystemTooltipSetting({
  inSheet,
  showIcon = true,
  savedChoice,
}: {
  inSheet: boolean;
  showIcon?: boolean;
  /** The saved choice, when the host already read it. */
  savedChoice?: boolean;
}) {
  const { bgModules, events } = useUIContext<BaseGlobalUILogicType>();
  const { logic, state } = useLogic({
    LogicClass: SystemTooltipSettingLogic,
    deps: { bgModules, events },
    initialInputs: { savedChoice },
  });
  const row = {
    role: "switch",
    "aria-checked": state.isEnabled,
    disabled: isLoadingSetting(state),
    onClick: () => void logic.toggle(),
    children: (
      <>
        {showIcon && (
          <TypeIcon size={inSheet ? 20 : undefined} className="shrink-0" />
        )}
        <span className="flex-1">Enable system tooltip</span>
        <Switch
          render={<span />}
          checked={state.isEnabled}
          readOnly
          tabIndex={-1}
          aria-hidden
          className="pointer-events-none"
        />
      </>
    ),
  };
  return inSheet ? (
    <MobileSheetButton {...row} />
  ) : (
    <MenuItem {...row} closeOnClick={false} />
  );
}
