import {
  Fragment,
  type AriaRole,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { IconSource } from "@/features/icons/types";
import { SourceIcon } from "@/features/core/ui/components/source-icon";
import { useOverlay } from "@/features/core/ui/components/overlay";
import { useLogic } from "@/features/core/logic/use-logic";
import { useFrontendApp } from "@/features/core/ui/frontend-app-context";
import { KeyDisplayLogic } from "@/features/core/ui/components/key-display/logic";
import { cn } from "@/features/core/ui/coss/lib/utils";
import {
  Menu,
  MenuIconItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  type MenuCreateHandle,
} from "@/features/core/ui/components/responsive-menu";
import { useResponsiveOverlay } from "@/features/core/ui/components/responsive-menu/surface";
import { Dialog, DialogPopup } from "@/features/core/ui/coss/dialog";

export type ListMenuItem = {
  content?: ReactNode;
  iconComponent?: ReactNode;
  id?: string;
  label: ReactNode;
  icon?: IconSource;
  ariaLabel?: string;
  title?: string;
  disabled?: boolean;
  selected?: boolean;
  testId?: string;
  role?: AriaRole;
  /** `destructive` rows come last, after a separator, as in the coss menu. */
  variant?: "default" | "destructive";
  hotkeys?: string[];
  /** An icon button in place of the hotkey while the row is hovered or focused. On phones, a row of its own. */
  secondaryAction?: {
    ariaLabel: string;
    icon: IconSource;
    isDisabled?: boolean;
    onClick: (event: MouseEvent<HTMLElement>) => void;
  };
  /** Loads the code behind the row while it is hovered or focused. */
  onPreload?: () => void;
  onClick: (event: MouseEvent<HTMLElement>) => void;
};

type ResultCardActionMenuHandle = ReturnType<typeof MenuCreateHandle>;

/**
 * The card owns the open state: an open request from the `MenuTrigger` goes
 * to `onOpen`, a close request to the overlay binding, which decides it.
 */
function routeOpenChange<Details>(
  onOpen: () => void,
  onOverlayOpenChange: (open: boolean, details: Details) => void,
) {
  return (open: boolean, details: Details) => {
    if (open) {
      onOpen();
      return;
    }
    onOverlayOpenChange(open, details);
  };
}

function formatShortcut(
  keys: string[] | undefined,
  hotkeyCodes: readonly string[],
  formattedKeys: readonly (string | undefined)[],
): string | null {
  if (keys == null || keys.length === 0) {
    return null;
  }
  const labels = keys.map((key) => formattedKeys[hotkeyCodes.indexOf(key)]);
  return labels.every((label) => label != null) ? labels.join("") : null;
}

/**
 * The action menu of a result card, opened by the card's detached
 * `MenuTrigger` through `handle`. The card mounts it on the trigger's first
 * hover or focus, so a card that was never hovered costs no overlay binding.
 */
export function ResultCardActionMenu({
  handle,
  isOpen,
  items,
  anchor,
  shadowRoot,
  onOpen,
  onClose,
}: {
  handle: ResultCardActionMenuHandle;
  isOpen: boolean;
  items: ListMenuItem[];
  anchor: HTMLElement | null;
  shadowRoot: ShadowRoot | undefined;
  onOpen: () => void;
  onClose: () => void;
}) {
  const hotkeyCodes = [...new Set(items.flatMap((item) => item.hotkeys ?? []))];
  const app = useFrontendApp();
  const { state: hotkeyLabels } = useLogic({
    LogicClass: KeyDisplayLogic,
    deps: { bgModules: app.api.background, logger: app.services.logger },
    inputs: { keys: hotkeyCodes },
  });
  const overlay = useResponsiveOverlay({
    kind: "menu",
    isOpen: isOpen,
    onClose,
    targetRef: anchor,
    placement: "top-end",
    offset: 6,
    portalContainer: shadowRoot ?? undefined,
  });
  const { isMobile } = overlay.rootProps;
  return (
    <Menu
      handle={handle}
      {...overlay.rootProps}
      onOpenChange={routeOpenChange(onOpen, overlay.rootProps.onOpenChange)}
      modal={false}
    >
      <MenuPopup
        anchor={anchor}
        {...overlay.positionProps}
        portalProps={overlay.portalProps}
        {...overlay.popupProps}
        {...overlay.focusProps}
        {...overlay.menuPopupProps}
        data-result-card-action-menu="true"
        // Wide enough for each label and its shortcut on one line.
        className="w-44 min-w-max"
      >
        {items.map((item, index) => {
          const shortcut = formatShortcut(
            item.hotkeys,
            hotkeyCodes,
            hotkeyLabels.formattedKeys,
          );
          const startsDestructiveGroup =
            item.variant === "destructive" &&
            index > 0 &&
            items[index - 1]?.variant !== "destructive";
          const secondaryAction = item.secondaryAction;
          const rowProps = {
            disabled: item.disabled,
            variant: item.variant,
            closeOnClick: false,
            "aria-label": item.ariaLabel,
            title: item.title,
            "data-testid": item.testId,
            className:
              secondaryAction != null && !isMobile ? "flex-1" : undefined,
            onPointerEnter: item.onPreload,
            onPointerDown: item.onPreload,
            onFocus: item.onPreload,
            onClick: item.onClick,
          };
          const rowContent = (
            <>
              {item.iconComponent ??
                (item.icon ? <SourceIcon icon={item.icon} /> : null)}
              {item.content ?? item.label}
              {shortcut != null ? (
                <MenuShortcut
                  className={cn(
                    secondaryAction != null &&
                      "group-hover/menu-row:hidden group-focus-within/menu-row:hidden",
                  )}
                >
                  {shortcut}
                </MenuShortcut>
              ) : null}
            </>
          );
          // One press runs it. In a submenu, the press closed the menu before the click, because the overlay takes a press in another popup as outside.
          const secondaryItem =
            secondaryAction != null ? (
              <MenuIconItem
                label={secondaryAction.ariaLabel}
                closeOnClick={false}
                disabled={secondaryAction.isDisabled}
                onClick={secondaryAction.onClick}
                className="hidden group-hover/menu-row:inline-flex group-focus-within/menu-row:inline-flex"
              >
                <SourceIcon icon={secondaryAction.icon} />
              </MenuIconItem>
            ) : null;
          return (
            <Fragment key={item.id ?? index}>
              {startsDestructiveGroup ? <MenuSeparator /> : null}
              {secondaryItem != null && !isMobile ? (
                <div className="group/menu-row flex items-center gap-1">
                  <MenuItem {...rowProps}>{rowContent}</MenuItem>
                  {secondaryItem}
                </div>
              ) : (
                <>
                  <MenuItem {...rowProps}>{rowContent}</MenuItem>
                  {secondaryItem}
                </>
              )}
            </Fragment>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}

/**
 * The result template editor dialog of a card, mounted only while it is open,
 * so a closed dialog costs no overlay binding.
 */
export function ResultCardTemplateEditorDialog({
  shadowRoot,
  onClose,
  children,
}: {
  shadowRoot: ShadowRoot | undefined;
  onClose: () => void;
  children: ReactNode;
}) {
  const overlay = useOverlay({
    kind: "dialog",
    isOpen: true,
    onClose,
    portalContainer: shadowRoot ?? undefined,
    documentSurface: shadowRoot ? "injected" : "owned",
  });
  return (
    <Dialog {...overlay.rootProps} {...overlay.modalProps}>
      <DialogPopup
        aria-label="Edit result template"
        portalProps={overlay.portalProps}
        {...overlay.popupProps}
        {...overlay.focusProps}
      >
        {children}
      </DialogPopup>
    </Dialog>
  );
}
