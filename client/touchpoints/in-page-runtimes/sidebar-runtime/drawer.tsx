// Stage 2 of the mobile page helper: the page tools. The core stage
// (`core.tsx`) imports it lazily, so its chunks hold only what the core does
// not. It runs the global UI logic in page helper mode (no session, state
// pushed from the sidebar view), the saved highlights, the selection tooltip,
// the save notification, the YouTube tools and the site buttons. The sidebar
// itself is the sidebar view; this stage neither bundles nor renders it.
import { Effect } from "effect";
import { MOBILE_SIDEBAR_INLINE_ICONS } from "virtual:memex-mobile-sidebar-inline-icons";
import { HighlightingTooltip } from "@/features/in-page-ui/ui/highlighting-tooltip";
import { createContainerInShadowRoot } from "@/features/in-page-ui/ui/shadow-dom-container";
import { mountPageHelperToolsEffect } from "../page-helper/mount-page-tools";
import { getMemexBaseUrl } from "@/features/core/utils/memex-url-utils";
import {
  getErrorMessage,
  mobileMountCss,
  SIDEBAR_RUNTIME_TAB_ID,
  type MobileRuntimeGlobal,
} from "./runtime-globals";
import type { SidebarRuntimeStage1Handoff } from "./stage-handoff";

// The id the page's own UI code looks for (`overlay/environment.ts`).
const PAGE_TOOLS_HOST_ELEMENT_ID = "memex-in-page-ui-host";
const PAGE_TOOLS_CONTAINER_ELEMENT_ID = "memex-in-page-ui-container";

export function bootPageHelperTools(
  global: MobileRuntimeGlobal,
  stage1: SidebarRuntimeStage1Handoff,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const previousHostId = stage1.shadowMount.host.id;
    const baseUrl = yield* Effect.try({
      try: getMemexBaseUrl,
      catch: (error) => error,
    });
    yield* mountPageHelperToolsEffect({
      transport: stage1.transport,
      errorHandling: stage1.errorHandling,
      pageHelperHost: stage1.pageHelperHost,
      sidebar: stage1.sidebar,
      renderMode: "mobile-browser",
      // The first selection must work without another download from the app.
      SelectionTooltip: HighlightingTooltip,
      baseUrl,
      tabId: SIDEBAR_RUNTIME_TAB_ID,
      inlineIcons: MOBILE_SIDEBAR_INLINE_ICONS,
      isCurrent: () => global.__memexSidebarRuntimeStage1 === stage1,
      unmountContentScript: () => {
        void global.__memex_cleanup?.();
      },
      createMount: () => {
        stage1.shadowMount.host.id = PAGE_TOOLS_HOST_ELEMENT_ID;
        return createContainerInShadowRoot({
          mount: stage1.shadowMount,
          containerElementId: PAGE_TOOLS_CONTAINER_ELEMENT_ID,
          containerElementCss: mobileMountCss,
        });
      },
      removeMount: (mount) => {
        mount.container.remove();
        stage1.shadowMount.host.id = previousHostId;
        stage1.pageTools = null;
      },
      onMount: (tools) => {
        stage1.pageTools = tools;
      },
    });
    if (stage1.pageTools) stage1.pageToolsStatus = "mounted";
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        stage1.pageToolsStatus = "idle";
        stage1.errorHandling.captureError(error, {
          context: `mobile-page-helper:page-tools-boot: ${getErrorMessage(error)}`,
          errorClass: "red",
        });
      }),
    ),
  );
}
