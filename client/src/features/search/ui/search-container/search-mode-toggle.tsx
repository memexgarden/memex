import type { SearchLogicState } from "./search-logic-types";
import { SearchModeToggleLogic } from "./search-mode-toggle-logic";
import { useLogic } from "@/features/core/logic/use-logic";
import { LazyTooltip } from "@/features/core/ui/components/lazy-tooltip";
import { useOverlay } from "@/features/core/ui/components/overlay";
import { useResponsiveOverlay } from "@/features/core/ui/components/responsive-menu/surface";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@/features/core/ui/components/responsive-select";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { Spinner } from "@/features/core/ui/coss/spinner";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/features/core/ui/coss/toggle-group";
import {
  Tooltip,
  TooltipPopup,
  TooltipProvider,
  TooltipTrigger,
} from "@/features/core/ui/coss/tooltip";
import { CheckIcon } from "@/features/icons/ui";
import {
  askLibraryOption,
  librarySearchOptions,
  pageSearchOption,
} from "@/features/search/ui/mobile-search-box/search-mode-options";
import { SourceIcon } from "@/features/core/ui/components/source-icon";

export const SearchModeToggle = ({
  mode,
  disabled,
  iconOnly = false,
  showTriggerIcon = true,
  inline = false,
  dropdown = false,
  dropdownTarget,
  isDropdownOpen,
  onDropdownTargetChange,
  onDropdownOpenChange,
  onDropdownSurfaceElementChange,
  onModeChange,
  canSearchCurrentPage = false,
  isPageScopeSelected = false,
  onSelectPageScope,
  onAskSelected,
  askInCurrentChat = false,
}: {
  mode: SearchLogicState["searchMode"];
  disabled?: boolean;
  iconOnly?: boolean;
  showTriggerIcon?: boolean;
  inline?: boolean;
  dropdown?: boolean;
  dropdownTarget?: HTMLElement | null;
  isDropdownOpen?: boolean;
  onDropdownTargetChange?: (element: HTMLElement | null) => void;
  onDropdownOpenChange?: (isOpen: boolean) => void;
  onDropdownSurfaceElementChange?: (element: HTMLElement | null) => void;
  onModeChange: (mode: SearchLogicState["searchMode"]) => void;
  canSearchCurrentPage?: boolean;
  isPageScopeSelected?: boolean;
  onSelectPageScope?: () => void;
  onAskSelected?: () => boolean | void | Promise<boolean | void>;
  askInCurrentChat?: boolean;
}) => {
  const { logic: modeToggleLogic, state: modeToggleState } = useLogic({
    LogicClass: SearchModeToggleLogic,
    deps: {},
    inputs: { mode, onModeChange, onSelectPageScope, onAskSelected },
  });
  const askAgentLaunchStatus = modeToggleState.askAgentLaunchStatus;
  const pageOption =
    canSearchCurrentPage && onSelectPageScope != null ? pageSearchOption : null;
  const modeOptions = librarySearchOptions;
  const currentModeOption =
    modeOptions.find((option) => option.value === mode) ?? modeOptions[0];
  const askOption =
    onAskSelected == null
      ? null
      : {
          ...askLibraryOption,
          tooltip:
            askAgentLaunchStatus == null ? (
              askInCurrentChat ? (
                "Add search results to the current chat"
              ) : (
                "Chat with search results"
              )
            ) : (
              <span
                className={cn(
                  "flex",
                  "items-center",
                  "justify-center",
                  "min-w-44",
                  "px-1",
                  "gap-1.5",
                  undefined,
                )}
              >
                <span
                  className={cn(
                    "inline-flex",
                    "items-center",
                    "justify-center",
                    "w-5",
                    "h-5",
                    undefined,
                  )}
                >
                  {askAgentLaunchStatus === "opening" ? (
                    <Spinner role={"status"} aria-label={"Loading"} />
                  ) : (
                    <CheckIcon size="20px" className="shrink-0" />
                  )}
                </span>
                {askInCurrentChat
                  ? askAgentLaunchStatus === "opening"
                    ? "Adding to chat"
                    : "Added to chat"
                  : askAgentLaunchStatus === "opening"
                    ? "Opening Agent"
                    : "Agent Opened"}
              </span>
            ),
          tooltipPlacement: "bottom" as const,
          tooltipOffsetPx: 8,
          tooltipForceOpen: askAgentLaunchStatus != null,
          onMouseLeave: modeToggleLogic.clearAskAgentLaunchTooltip,
        };
  const dropdownOptions = [
    ...(pageOption == null ? [] : [pageOption]),
    ...modeOptions,
    ...(askOption == null ? [] : [askOption]),
  ];
  const selectedDropdownValue =
    isPageScopeSelected && pageOption != null ? "page" : mode;
  const currentDropdownOption =
    isPageScopeSelected && pageOption != null ? pageOption : currentModeOption;
  const modeTooltipOverlay = useOverlay({
    kind: "tooltip",
    closeOnClickOutside: false,
  });
  const searchOverlay6 = useResponsiveOverlay({
    kind: "select",
    isOpen: !!(
      dropdown &&
      onDropdownOpenChange != null &&
      isDropdownOpen === true &&
      dropdownTarget != null
    ),
    onClose: () => onDropdownOpenChange?.(false),
    onOpenChange: onDropdownOpenChange,
    targetRef: dropdownTarget,
    placement: "bottom-end",
    offset: 4,
    portalContainer: undefined,
  });
  if (dropdown && onDropdownOpenChange != null) {
    return (
      <Select
        {...searchOverlay6.rootProps}
        {...searchOverlay6.modalProps}
        items={dropdownOptions}
        value={selectedDropdownValue}
        disabled={disabled}
        onValueChange={modeToggleLogic.selectDropdownValue}
      >
        <SelectTrigger
          ref={onDropdownTargetChange}
          aria-label={"Search mode"}
          className={cn(
            "w-fit min-w-0 shrink-0",
            !inline && "absolute top-1/2 right-1 -translate-y-1/2",
          )}
        >
          {showTriggerIcon && <SourceIcon icon={currentDropdownOption.icon} />}
          <SelectValue>{currentDropdownOption.label}</SelectValue>
        </SelectTrigger>
        <SelectPopup
          {...searchOverlay6.positionProps}
          portalProps={searchOverlay6.portalProps}
          {...searchOverlay6.popupProps}
          {...searchOverlay6.focusProps}
          alignItemWithTrigger={false}
          aria-label="Search mode"
          onSurfaceElementChange={onDropdownSurfaceElementChange}
        >
          {dropdownOptions.map((option) => (
            <LazyTooltip
              key={option.value}
              placement="right"
              offset={4}
              content={option.tooltip}
              render={
                <SelectItem
                  value={option.value}
                  aria-label={option.ariaLabel}
                />
              }
            >
              <span className="flex items-start gap-4">
                <span className="flex h-lh items-center">
                  <SourceIcon icon={option.icon} />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span>{option.menuLabel}</span>
                  <span className="text-muted-foreground text-sm sm:text-xs">
                    {option.description}
                  </span>
                </span>
              </span>
            </LazyTooltip>
          ))}
        </SelectPopup>
      </Select>
    );
  }
  return (
    <ToggleGroup
      value={[mode]}
      size="sm"
      aria-label={"Search mode"}
      className={cn(
        !inline &&
          "[div[data-search-input-frame]_&]:absolute [div[data-search-input-frame]_&]:top-1/2 [div[data-search-input-frame]_&]:right-1 [div[data-search-input-frame]_&]:-translate-y-1/2",
        iconOnly ? "min-w-18" : onAskSelected != null ? "min-w-43" : "min-w-32",
        undefined,
      )}
    >
      {[...modeOptions, ...(askOption != null ? [askOption] : [])].map(
        (option) => (
          <TooltipProvider key={option.value}>
            <Tooltip
              open={
                modeToggleState.forcedTooltipValue === option.value ||
                (option.value === "ask" && askAgentLaunchStatus != null)
                  ? true
                  : undefined
              }
            >
              <TooltipTrigger
                render={
                  <ToggleGroupItem
                    value={option.value}
                    pressed={option.value === mode}
                    aria-pressed={option.value === mode}
                    aria-label={option.ariaLabel}
                    disabled={disabled}
                    onPointerDown={(event) =>
                      modeToggleLogic.setPointerType(event.pointerType)
                    }
                    onMouseLeave={
                      option.value === "ask"
                        ? modeToggleLogic.clearAskAgentLaunchTooltip
                        : undefined
                    }
                    onClick={() =>
                      modeToggleLogic.clickModeOption(option.value)
                    }
                  >
                    {option.icon && <SourceIcon icon={option.icon} />}
                    {iconOnly ? null : option.label}
                  </ToggleGroupItem>
                }
              />
              <TooltipPopup
                portalProps={modeTooltipOverlay.portalProps}
                side="bottom"
                sideOffset={8}
              >
                {option.tooltip}
              </TooltipPopup>
            </Tooltip>
          </TooltipProvider>
        ),
      )}
    </ToggleGroup>
  );
};
