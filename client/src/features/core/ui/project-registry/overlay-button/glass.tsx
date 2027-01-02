import type * as React from "react";
import { Button, type ButtonProps } from "@/features/core/ui/coss/button";
import { Group } from "@/features/core/ui/coss/group";
import { cn } from "@/features/core/ui/coss/lib/utils";
import {
  MOBILE_GLASS_BUTTON_CLASS,
  MOBILE_GLASS_SIZE_CLASS,
  MOBILE_GLASS_ROUND_CLASS,
  MOBILE_GLASS_SURFACE_CLASS,
  MOBILE_GLASS_HEIGHT_CLASS,
} from "@/features/core/ui/mobile-glass";

/**
 * `top-bar` and `bottom-bar` are the round 50px icon buttons of the
 * mobile bars. Inside a search group, `search` fills the remaining width
 * and `search-icon` draws a single action on the group's glass surface.
 * Other floating controls keep the stock Button size.
 */
type GlassButtonSize =
  | "top-bar"
  | "bottom-bar"
  | "compact-bottom-bar"
  | "search"
  | "search-icon"
  | "icon"
  | "sm"
  | "icon-sm"
  | "icon-xs"
  | "xs";

export interface GlassButtonProps extends Omit<
  ButtonProps,
  "variant" | "size"
> {
  size: GlassButtonSize;
  /** `destructive` keeps the round shape and size but drops the glass surface. */
  variant?: "outline" | "destructive";
}

const STOCK_SIZE = {
  "search-icon": "icon-xl",
  search: "default",
  "top-bar": "icon-xl",
  "bottom-bar": "icon-xl",
  "compact-bottom-bar": "icon-xl",
  icon: "icon",
  sm: "sm",
  "icon-sm": "icon-sm",
  "icon-xs": "icon-xs",
  xs: "xs",
} as const satisfies Record<GlassButtonSize, ButtonProps["size"]>;

const GLASS_CLASS: Record<GlassButtonSize, string> = {
  "search-icon": MOBILE_GLASS_ROUND_CLASS,
  search:
    "h-full min-w-0 flex-1 justify-start rounded-full pe-0 ps-3 font-normal text-muted-foreground/72",
  "top-bar": MOBILE_GLASS_BUTTON_CLASS,
  "bottom-bar": MOBILE_GLASS_BUTTON_CLASS,
  "compact-bottom-bar": cn(
    MOBILE_GLASS_BUTTON_CLASS,
    "@max-xs/phone-actions:size-11",
  ),
  icon: MOBILE_GLASS_SURFACE_CLASS,
  sm: MOBILE_GLASS_SURFACE_CLASS,
  "icon-sm": MOBILE_GLASS_SURFACE_CLASS,
  "icon-xs": MOBILE_GLASS_SURFACE_CLASS,
  xs: MOBILE_GLASS_SURFACE_CLASS,
};

const DESTRUCTIVE_CLASS: Record<GlassButtonSize, string> = {
  "search-icon": MOBILE_GLASS_ROUND_CLASS,
  search: MOBILE_GLASS_ROUND_CLASS,
  "top-bar": `${MOBILE_GLASS_ROUND_CLASS} ${MOBILE_GLASS_SIZE_CLASS}`,
  "bottom-bar": cn(MOBILE_GLASS_ROUND_CLASS, MOBILE_GLASS_SIZE_CLASS),
  "compact-bottom-bar": cn(
    MOBILE_GLASS_ROUND_CLASS,
    MOBILE_GLASS_SIZE_CLASS,
    "@max-xs/phone-actions:size-11",
  ),
  icon: MOBILE_GLASS_ROUND_CLASS,
  sm: MOBILE_GLASS_ROUND_CLASS,
  "icon-sm": MOBILE_GLASS_ROUND_CLASS,
  "icon-xs": MOBILE_GLASS_ROUND_CLASS,
  xs: MOBILE_GLASS_ROUND_CLASS,
};

/** A stock coss Button with the RX-06 round glass look of the mobile bars. Reviewed: RX-06 */
export function GlassButton({
  size,
  variant = "outline",
  className,
  ...props
}: GlassButtonProps): React.ReactElement {
  return (
    <Button
      {...props}
      variant={
        (size === "search" || size === "search-icon") && variant === "outline"
          ? "ghost"
          : variant
      }
      size={STOCK_SIZE[size]}
      className={cn(
        variant === "destructive" ? DESTRUCTIVE_CLASS[size] : GLASS_CLASS[size],
        className,
      )}
    />
  );
}

/** Defaults to the title pill. Switching between search and plain keeps the input mounted. */
export function GlassGroup({
  variant = "top-bar",
  className,
  ...props
}: React.ComponentProps<typeof Group> & {
  variant?: "plain" | "top-bar" | "search";
}): React.ReactElement {
  return (
    <Group
      {...props}
      className={cn(
        variant !== "plain" && MOBILE_GLASS_SURFACE_CLASS,
        variant !== "plain" && MOBILE_GLASS_HEIGHT_CLASS,
        variant === "top-bar" && "items-center justify-center border px-4",
        variant === "search" &&
          "items-center border text-base focus-within:border-ring",
        className,
      )}
    />
  );
}
