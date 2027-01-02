import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import type { FullSidebar } from "./types";

/** Loads the sidebar and the capabilities that only its surfaces read. */
export async function loadFullSidebar(): Promise<FullSidebar> {
  const [{ Sidebar }, { createAppUICapabilities }] = await Promise.all([
    import("@/features/in-page-ui/ui/sidebar"),
    import("@/features/core/live/ui/app-ui-capabilities"),
  ]);
  return { Sidebar, uiCapabilities: createAppUICapabilities() };
}

/**
 * The full capabilities with the parts that the page already uses. Another
 * component in their place would mount an open overlay or a site tool again,
 * and end what a person does in it.
 */
export function upgradeUICapabilities(
  used: ExtUICapabilities,
  full: ExtUICapabilities,
): ExtUICapabilities {
  return Object.fromEntries(
    Object.entries(full).map(([group, parts]) => [
      group,
      { ...parts, ...used[group as keyof ExtUICapabilities] },
    ]),
  ) as ExtUICapabilities;
}
