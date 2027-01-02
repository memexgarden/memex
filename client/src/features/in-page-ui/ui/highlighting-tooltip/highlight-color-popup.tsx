import { KeyDisplay } from "@/features/core/ui/components/key-display";
import {
  useOverlay,
  type Placement,
} from "@/features/core/ui/components/overlay";
import { Button as ButtonComponent } from "@/features/core/ui/coss/button";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { Popover, PopoverPopup } from "@/features/core/ui/coss/popover";

export type HighlightColorPickerOption = {
  id: string;
  label: string;
  value: string;
};

export interface HighlightColorPopupProps {
  colors: HighlightColorPickerOption[];
  selectedColorId: number;
  isOpen: boolean;
  onClose: () => void;
  onSelectColor: (colorId: number) => void;
  onOpenSettings?: () => void;
  portalRoot?: HTMLElement;
  overlayId: string;
  placement?: Placement;
  /** The button that opened it. */
  anchor: HTMLButtonElement | null;
}

/** The list of highlight colours next to its button. */
export function HighlightColorPopup({
  colors,
  selectedColorId,
  isOpen,
  onClose,
  onSelectColor,
  onOpenSettings,
  portalRoot,
  overlayId,
  placement = "bottom-start",
  anchor,
}: HighlightColorPopupProps) {
  const popoverOverlay = useOverlay({
    kind: "popover",
    documentSurface: "injected",
    isOpen,
    onClose,
    targetRef: anchor,
    placement,
    offset: 5,
    overlayId,
    portalContainer: portalRoot,
  });
  if (!isOpen || !anchor) return null;
  return (
    <Popover {...popoverOverlay.rootProps} modal={false}>
      <PopoverPopup
        anchor={anchor}
        {...popoverOverlay.positionProps}
        portalProps={popoverOverlay.portalProps}
        {...popoverOverlay.popupProps}
        {...popoverOverlay.focusProps}
      >
        <div
          role="group"
          aria-label="Highlight colors"
          className={"flex flex-col p-2 gap-1 min-w-37.5 bg-background"}
        >
          {colors.map((color, index) => {
            const colorId = Number(color.id);
            const isSelected = colorId === selectedColorId;
            const keyNumber = index + 1;
            return (
              <ButtonComponent
                variant="secondary"
                size={"sm"}
                aria-pressed={isSelected}
                key={color.id}
                onMouseDown={(event) => {
                  event.stopPropagation();
                }}
                onMouseUp={(event) => {
                  event.stopPropagation();
                }}
                onClick={() => onSelectColor(colorId)}
                className={cn("w-full justify-start", undefined)}
              >
                {
                  <>
                    <div
                      className={cn(
                        "size-5 rounded-full border shrink-0",
                        undefined,
                      )}
                      style={{
                        background: color.value,
                      }}
                    />
                    <span>{color.label}</span>
                    {keyNumber <= 9 && (
                      <div className={"ml-auto flex items-center"}>
                        <KeyDisplay keys={[keyNumber.toString()]} />
                      </div>
                    )}
                  </>
                }
              </ButtonComponent>
            );
          })}
          {onOpenSettings && (
            <ButtonComponent
              variant="secondary"
              size={"sm"}
              onMouseDown={(event) => {
                event.stopPropagation();
              }}
              onClick={onOpenSettings}
            >
              {<>Settings</>}
            </ButtonComponent>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
