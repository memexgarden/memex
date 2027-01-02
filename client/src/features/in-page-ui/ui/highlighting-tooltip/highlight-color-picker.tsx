import { Button as ButtonComponent } from "@/features/core/ui/coss/button";
import { cn } from "@/features/core/ui/coss/lib/utils";

import { useLogic } from "@/features/core/logic/use-logic";

import { HighlightColorPickerLogic } from "./highlight-color-picker-logic";
import {
  HighlightColorPopup,
  type HighlightColorPopupProps,
} from "./highlight-color-popup";

export type HighlightColorPickerProps = Omit<
  HighlightColorPopupProps,
  "anchor"
> & {
  onToggle: () => void;
  ariaLabel?: string;
  swatchSizePx?: number;
};

export const HighlightColorPicker = ({
  onToggle,
  ariaLabel = "Open highlight colors",
  swatchSizePx = 12,
  ...popupProps
}: HighlightColorPickerProps) => {
  const { colors, selectedColorId, isOpen } = popupProps;
  const {
    logic: { setButtonElement },
    state: { buttonElement },
  } = useLogic({ LogicClass: HighlightColorPickerLogic, deps: {} });
  const selectedColor =
    colors.find((color) => Number(color.id) === selectedColorId) ?? colors[0];

  if (!selectedColor) {
    return null;
  }

  return (
    <>
      <ButtonComponent
        ref={setButtonElement}
        onClick={onToggle}
        aria-pressed={isOpen}
        aria-label={ariaLabel}
        size={"xs"}
        variant="ghost"
      >
        {
          <span
            className={cn("block rounded-full border", undefined)}
            style={{
              background: selectedColor.value,
              width: swatchSizePx,
              height: swatchSizePx,
            }}
          />
        }
      </ButtonComponent>
      <HighlightColorPopup {...popupProps} anchor={buttonElement} />
    </>
  );
};
