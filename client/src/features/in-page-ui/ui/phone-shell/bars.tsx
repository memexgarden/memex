import type React from "react";
import { useLogic } from "@/features/core/logic/use-logic";
import { filledCommentClass } from "@/features/icons/ui/filled-comment";
import { ScrollAreaPrimitive } from "@/features/core/ui/coss/scroll-area";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { MOBILE_GLASS_ICON_CLASS } from "@/features/core/ui/mobile-glass";
import {
  GlassButton,
  GlassGroup,
} from "@/features/core/ui/project-registry/overlay-button/glass";
import { ChevronLeftIcon, EllipsisIcon } from "@/features/icons/ui";
import type { IconSource } from "@/features/icons/types";
import { PhoneShellBarsLogic } from "./phone-shell-bars-logic";
import type { PhoneShellActionId, PhoneShellHostAdapter } from "./types";

export interface PhoneShellActionConfig {
  icon: IconSource;
  iconFilled?: boolean;
  label: string;
  ariaLabel?: string;
  active?: boolean;
  isDisabled?: boolean;
  loading?: boolean;
  onClick: React.MouseEventHandler;
}

export interface PhoneShellBarsProps {
  topBarRef?: React.Ref<HTMLElement>;
  searchControl?: React.ReactNode;
  keyboardInset?: number;
  adapter: Pick<
    PhoneShellHostAdapter,
    "title" | "canGoBack" | "onBack" | "actionIds" | "barsPlacement"
  >;
  actionConfigs: Partial<Record<PhoneShellActionId, PhoneShellActionConfig>>;
  isMenuSheetOpen?: boolean;
  onToggleMenuSheet: (triggerViewportY: number | null) => void;
  /**
   * Optional icon renderer for hosts whose actions may use string icon keys
   * (which need the icon provider). Lucide icons render directly without it.
   */
  renderIcon?: (action: PhoneShellActionConfig) => React.ReactNode;
}

interface ResolvedPhoneShellAction extends PhoneShellActionConfig {
  id: PhoneShellActionId;
}

function renderDefaultActionIcon(
  action: PhoneShellActionConfig,
): React.ReactNode {
  if (typeof action.icon === "string") {
    return null;
  }
  const Glyph = action.icon;
  return (
    <Glyph
      aria-hidden="true"
      className={cn(
        "shrink-0",
        MOBILE_GLASS_ICON_CLASS,
        filledCommentClass(Glyph, action.iconFilled),
      )}
      fill={action.iconFilled === true ? "currentColor" : "none"}
    />
  );
}

/**
 * The shared phone frame's floating glass top bar (Back, title pill, "…") and
 * bottom bar. Rendered by `PhoneShell` when `barsPlacement` is `'shell'`, and
 * directly by hosts that paint only the bars (the mobile in-app browser's
 * website view) so the bars stay free of bottom-sheet dependencies.
 */
export function PhoneShellBars(props: PhoneShellBarsProps) {
  const {
    topBarRef,
    adapter,
    actionConfigs,
    isMenuSheetOpen = false,
    onToggleMenuSheet,
    renderIcon,
  } = props;

  const { logic } = useLogic({
    LogicClass: PhoneShellBarsLogic,
    deps: {},
    inputs: {
      onBack: adapter.onBack,
      onToggleMenuSheet,
    },
  });

  if ((adapter.barsPlacement ?? "shell") === "none") {
    return null;
  }

  const title = adapter.title?.trim() || null;
  const footerActions: ResolvedPhoneShellAction[] = adapter.actionIds.flatMap(
    (actionId): ResolvedPhoneShellAction[] => {
      const config = actionConfigs[actionId];
      if (config == null) {
        return [];
      }
      return [{ ...config, id: actionId }];
    },
  );

  const searchControl = footerActions.some(({ id }) => id === "search")
    ? props.searchControl
    : null;
  const denseRow = !searchControl && footerActions.length === 6;
  const buttons = footerActions
    .filter(({ id }) => !searchControl || id !== "search")
    .map((action) => (
      <GlassButton
        key={action.id}
        size={denseRow ? "compact-bottom-bar" : "bottom-bar"}
        loading={action.loading}
        aria-label={action.ariaLabel ?? action.label}
        aria-description={
          action.id === "notes" && action.iconFilled !== undefined
            ? action.iconFilled
              ? "Has notes"
              : "No notes"
            : undefined
        }
        aria-pressed={action.active === undefined ? undefined : action.active}
        data-pressed={action.active === true ? "" : undefined}
        disabled={action.isDisabled}
        onClick={(event) => logic.handleActionClick(event, action.onClick)}
      >
        {renderIcon != null
          ? renderIcon(action)
          : renderDefaultActionIcon(action)}
      </GlassButton>
    ));

  return (
    <>
      <nav
        ref={topBarRef}
        aria-label="Page navigation"
        data-testid="mobile-browser-top-bar"
        className={
          "pointer-events-none fixed left-0 right-0 top-(--phone-shell-top-inset) z-1001 flex items-center justify-between gap-2 px-3 py-2"
        }
        style={
          {
            "--phone-shell-top-inset": "env(safe-area-inset-top, 0px)",
          } as React.CSSProperties
        }
      >
        {/* Each group takes the taps on its buttons, also on a disabled one, so none reaches the page. */}
        <div className={"pointer-events-auto flex shrink-0 items-center gap-2"}>
          <GlassButton
            size="top-bar"
            aria-label="Back"
            disabled={!adapter.canGoBack}
            onClick={logic.handleBackClick}
          >
            <ChevronLeftIcon className={MOBILE_GLASS_ICON_CLASS} />
          </GlassButton>
        </div>
        {title != null ? (
          <GlassGroup
            data-testid="phone-shell-title-pill"
            title={title}
            className="pointer-events-auto w-full min-w-0 flex-1"
          >
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {title}
            </span>
          </GlassGroup>
        ) : null}
        <div className={"pointer-events-auto flex shrink-0 items-center gap-2"}>
          <GlassButton
            size="top-bar"
            aria-label="More"
            aria-expanded={isMenuSheetOpen}
            onClick={logic.handleMenuToggleClick}
          >
            <EllipsisIcon className={MOBILE_GLASS_ICON_CLASS} />
          </GlassButton>
        </div>
      </nav>
      {footerActions.length > 0 ? (
        <nav
          aria-label="Page actions"
          data-testid="mobile-browser-footer"
          className={
            "pointer-events-none fixed bottom-(--phone-shell-bottom-inset) left-0 right-0 z-1001 flex flex-col items-center gap-2 px-3 py-2"
          }
          style={
            {
              "--phone-shell-bottom-inset": props.keyboardInset
                ? `${props.keyboardInset}px`
                : "var(--memex-native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))",
            } as React.CSSProperties
          }
        >
          <div
            className={
              searchControl
                ? "pointer-events-auto flex w-full max-w-md items-center gap-2"
                : denseRow
                  ? "pointer-events-auto @container/phone-actions flex w-full max-w-90 items-center justify-between"
                  : adapter.actionIds.includes("transcript") &&
                      footerActions.length > 4
                    ? "pointer-events-auto flex w-full max-w-sm items-center justify-evenly"
                    : "pointer-events-auto flex items-center justify-center gap-3"
            }
          >
            {searchControl && buttons.length > 0 ? (
              <ScrollAreaPrimitive.Root className="group -mx-3 -my-2 min-w-0 flex-1">
                <ScrollAreaPrimitive.Viewport className="scroll-px-3 overscroll-x-contain not-data-has-overflow-x:overflow-visible!">
                  <ScrollAreaPrimitive.Content>
                    {/* The search box takes the room that the buttons leave. Below its smallest width the whole row scrolls, up to the edges of the screen. */}
                    <div className="flex items-center gap-2 px-3 py-2">
                      <div
                        role="group"
                        aria-label="Reader tools"
                        className="flex shrink-0 items-center gap-2"
                      >
                        {buttons}
                      </div>
                      <div className="flex w-44 shrink-0 grow">
                        {searchControl}
                      </div>
                    </div>
                  </ScrollAreaPrimitive.Content>
                </ScrollAreaPrimitive.Viewport>
                {/* A mask on the viewport would prevent the glass buttons from blurring the article. */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 hidden w-10 bg-linear-to-r from-(--memex-page-background,var(--background)) to-transparent group-data-overflow-x-start:block"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 right-0 hidden w-10 bg-linear-to-l from-(--memex-page-background,var(--background)) to-transparent group-data-overflow-x-end:block"
                />
              </ScrollAreaPrimitive.Root>
            ) : (
              searchControl || buttons
            )}
          </div>
        </nav>
      ) : null}
    </>
  );
}
