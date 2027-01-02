import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import type { Props as SidebarProps } from "../sidebar";

export interface InPageSidebarProps extends Omit<SidebarProps, "globalLogic"> {
  globalLogic: SidebarProps["globalLogic"] & {
    setUiCapabilities(uiCapabilities: ExtUICapabilities): void;
  };
  /** A sidebar that loads on demand brings the full capabilities with it. */
  onFullCapabilitiesLoaded?: (uiCapabilities: ExtUICapabilities) => void;
}

export interface FullSidebar {
  Sidebar: typeof import("../sidebar").Sidebar;
  uiCapabilities: ExtUICapabilities;
}
