import type { ProductAnalyticsEventName } from "@app/common/features/product-analytics/types";

const EVENT_NAMES: Record<ProductAnalyticsEventName, true> = {
  setup_screen_viewed: true,
  setup_finished: true,
  install_clicked: true,
  install_popup_blocked: true,
  tutorial_step_completed: true,
  agent_setup_opened: true,
  item_saved: true,
  search_run: true,
  error_happened: true,
  consent_granted: true,
  extension_installed: true,
  extension_action: true,
};

export function isProductAnalyticsEventName(name: string): boolean {
  return Object.hasOwn(EVENT_NAMES, name);
}
