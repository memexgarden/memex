import type { LoadedTooltip } from "./types";

export const loadHighlightingTooltip = async (): Promise<LoadedTooltip> =>
  (await import("@/features/in-page-ui/ui/highlighting-tooltip"))
    .HighlightingTooltip;
