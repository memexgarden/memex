import { lazySurface } from "@/features/core/ui/lazy-surface";

/** Only the floating sidebar can be dragged, so dnd-kit loads with that layout. */
export const FloatingSidebarDrag = lazySurface(() =>
  import("./floating-sidebar-drag").then(
    (module) => module.FloatingSidebarDrag,
  ),
);
