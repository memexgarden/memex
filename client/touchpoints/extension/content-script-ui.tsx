import type { InPageStandbyHandoff } from "@/features/in-page-ui/types";
import { mountBundledInPageUi } from "./content-script-bundled-ui";
import { attachInPageUi } from "./content-script-attached-ui";
import { main } from "./content-script-shared";

/** The full in-page UI for a page that shows the small app already. */
export { attachInPageUi };

// Loaded by the content-script.js loader. An ES module runs once per world, so
// the loader calls this export on every injection instead of relying on
// module evaluation.
export function startContentScript(
  standby?: InPageStandbyHandoff,
): Promise<void> {
  return main({
    mountUi: mountBundledInPageUi,
    standby,
  });
}
