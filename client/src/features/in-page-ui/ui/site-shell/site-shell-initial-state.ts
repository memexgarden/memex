import { getBaseGlobalUIInitialState } from "@/features/global-ui-state/ui/global-ui-initial-state";
import {
  resolveUIThemePreference,
  type UIThemePreference,
} from "@/features/ui-theme/utils/ui-theme-bootstrap";
import type { SiteShellState } from "./types";

export const createInitialState = (
  themePreference: UIThemePreference,
): SiteShellState => ({
  ...getBaseGlobalUIInitialState({
    initialTheme: resolveUIThemePreference(themePreference),
    initialThemePreference: themePreference,
  }),
  tabId: null,
  tabLoadState: "pristine",
  csLoadState: "pristine",
  refreshState: "pristine",
  refreshError: null,
  pageReadyForStorageOps: false,
  shadowRoot: undefined,
  extensionInvalidated: false,
});
