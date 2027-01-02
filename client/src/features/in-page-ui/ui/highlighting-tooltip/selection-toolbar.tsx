import type { ComponentProps, ComponentType, ReactElement, Ref } from "react";
import { Button } from "@/features/core/ui/coss/button";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { Toolbar } from "@/features/core/ui/coss/toolbar";
import { EllipsisIcon, Trash2Icon } from "@/features/icons/ui";
import type { TooltipPlacementDirection } from "./floating-style-types";
import type {
  SelectionToolbarAction,
  SelectionToolbarButton,
  SelectionToolbarKind,
  SelectionToolbarPress,
} from "./selection-toolbar-types";

type TextButton = { action: SelectionToolbarAction; label: string };

const NEW_SELECTION_BUTTONS: TextButton[] = [
  { action: "highlight", label: "Highlight" },
  { action: "note", label: "Note" },
  { action: "ask", label: "Ask" },
];
const BUTTONS: Record<SelectionToolbarKind, TextButton[]> = {
  text: NEW_SELECTION_BUTTONS,
  "pdf-image": NEW_SELECTION_BUTTONS,
  drawing: [{ action: "note", label: "Add Note" }],
  highlight: [
    { action: "note", label: "Add Note" },
    { action: "ask", label: "Ask" },
  ],
};

/** Adds the hover hint of the action to the button that it renders. */
type ButtonHint = ComponentType<{
  action: SelectionToolbarAction;
  render: ReactElement;
  portalRoot?: HTMLElement;
}>;

interface SelectionToolbarProps extends Pick<
  ComponentProps<typeof Toolbar>,
  "ref" | "style" | "onPointerLeave" | "onBlur" | "onAnimationEnd" | "children"
> {
  kind: SelectionToolbarKind;
  canDelete: boolean;
  /** The colour value of the next highlight. Without it no colour shows. */
  color: string | undefined;
  isColorPickerOpen: boolean;
  /** The buttons that were pressed and wait for their part of Memex. */
  waiting: readonly SelectionToolbarButton[];
  /** Why the parts behind the buttons did not load. */
  loadError: string | null;
  onRetry(): void;
  onAction(action: SelectionToolbarAction, press: SelectionToolbarPress): void;
  onCopySelection?: () => void;
  copying?: boolean;
  onColor(): void;
  onMore(): void;
  colorButtonRef: Ref<HTMLButtonElement>;
  moreButtonRef: Ref<HTMLButtonElement>;
  Hint?: ButtonHint;
  /** Where the hints open. */
  portalRoot?: HTMLElement;
  /** Which side of the selection the toolbar sits on, for directional motion. */
  placement?: TooltipPlacementDirection;
  /** Plays the appear or disappear spring animation when set. */
  motionState?: "open" | "closing";
  /** Skips the enter animation when taking over an already-visible standby toolbar. */
  skipEnterAnimation?: boolean;
}

/**
 * The bar next to selected text, for every host. It holds only what the person
 * sees at once, so it can show before the rest of Memex loaded: no menu, no
 * hint, no logic and no shared state. Everything else is given to it.
 */
export function SelectionToolbar({
  kind,
  canDelete,
  color,
  isColorPickerOpen,
  waiting,
  loadError,
  onRetry,
  onAction,
  onCopySelection,
  copying,
  onColor,
  onMore,
  colorButtonRef,
  moreButtonRef,
  Hint,
  portalRoot,
  placement = "bottom",
  motionState,
  skipEnterAnimation,
  children,
  ...toolbarProps
}: SelectionToolbarProps) {
  const copyButton = kind === "text" && onCopySelection && (
    <Button
      size="xs"
      variant="ghost"
      disabled={copying}
      onClick={onCopySelection}
    >
      Copy
    </Button>
  );
  const pressed = (button: SelectionToolbarButton) =>
    waiting.includes(button) ? { "data-pressed": "", "aria-busy": true } : {};
  const withHint = (action: SelectionToolbarAction, button: ReactElement) =>
    Hint ? (
      <Hint
        key={action}
        action={action}
        render={button}
        portalRoot={portalRoot}
      />
    ) : (
      button
    );
  return (
    <Toolbar
      aria-label="Highlight selection actions"
      id="memex-tooltip"
      data-placement={placement}
      data-motion={motionState}
      data-skip-enter={skipEnterAnimation ? "true" : undefined}
      className={cn(
        "items-center",
        motionState === "closing"
          ? "pointer-events-none"
          : "pointer-events-auto",
      )}
      onMouseDown={(event) => {
        // Prevent selection from being lost when clicking on tooltip
        event.preventDefault();
        event.stopPropagation();
      }}
      {...toolbarProps}
    >
      {loadError != null ? (
        <>
          <span role="alert" className="px-2 text-xs">
            {loadError}
          </span>
          <Button size="xs" variant="ghost" onClick={onRetry}>
            {"Try again"}
          </Button>
          {copyButton}
        </>
      ) : (
        <>
          {color != null && (
            <Button
              ref={colorButtonRef}
              onClick={onColor}
              aria-pressed={isColorPickerOpen}
              aria-label="Open highlight colors"
              size="xs"
              variant="ghost"
              {...pressed("color")}
            >
              <span
                className="block rounded-full border"
                style={{ background: color, width: 12, height: 12 }}
              />
            </Button>
          )}
          {BUTTONS[kind].map(({ action, label }) =>
            withHint(
              action,
              <Button
                key={action}
                size="xs"
                variant="ghost"
                onClick={(event) =>
                  onAction(action, { shiftKey: event.shiftKey })
                }
                {...pressed(action)}
              >
                {label}
              </Button>,
            ),
          )}
          {copyButton}
          {canDelete &&
            withHint(
              "delete",
              <Button
                key="delete"
                size="xs"
                variant="ghost"
                aria-label="Delete highlight"
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onAction("delete", { shiftKey: event.shiftKey });
                }}
                onClick={(event) => {
                  // The keyboard sends a click without a mouse press.
                  if (event.detail === 0) {
                    event.stopPropagation();
                    onAction("delete", { shiftKey: event.shiftKey });
                  }
                }}
                {...pressed("delete")}
              >
                <Trash2Icon size="16px" className="shrink-0" />
              </Button>,
            )}
          <Button
            ref={moreButtonRef}
            size="xs"
            variant="ghost"
            aria-label="Open highlight tooltip options"
            onClick={(event) => {
              event.stopPropagation();
              onMore();
            }}
            {...pressed("more")}
          >
            <EllipsisIcon size="16px" className="shrink-0" />
          </Button>
        </>
      )}
      {children}
    </Toolbar>
  );
}
