import { createLazyUIModule } from "@/features/core/live/ui/lazy-ui-modules";

/** What the buttons and the keys of the selection toolbar do. */
export const lazyTooltipActions = createLazyUIModule(
  "in-page-ui/ui/highlighting-tooltip/tooltip-actions.ts",
  () => import("./tooltip-actions"),
);

/** The menus, the hover hints and the undo notice of the selection toolbar. */
export const lazyToolbarParts = createLazyUIModule(
  "in-page-ui/ui/highlighting-tooltip/selection-toolbar-parts.tsx",
  () => import("./selection-toolbar-parts"),
);
