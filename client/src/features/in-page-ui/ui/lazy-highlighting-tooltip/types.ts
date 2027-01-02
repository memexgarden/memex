import type { SidebarRuntimeRenderMode } from "../sidebar-runtime/types";
import type { Props as TooltipProps } from "../highlighting-tooltip";

export type LoadedTooltip =
  typeof import("../highlighting-tooltip").HighlightingTooltip;

export interface LazyHighlightingTooltipProps extends Pick<
  TooltipProps,
  "portalRoot" | "isSidebarReady" | "onToolbarReady" | "onToolbarShown"
> {
  renderMode?: SidebarRuntimeRenderMode;
  loadTooltip?: () => Promise<LoadedTooltip>;
}
