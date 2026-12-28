import { expect, it, onTestFinished, vi } from "vitest";
import type { ContentScriptGlobalUILogic } from "@/features/global-ui-state/ui/content-script-global-ui-logic";
import { setupStandby } from "@/features/in-page-ui/ui/standby/test-in-page-standby";
import { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import { createRpcServer } from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { main } from "./content-script-shared";

// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

it("replays the first click only when the sidebar listens, also when it mounts last", async () => {
  const standby = await setupStandby();
  const { logic, received, starts } = standby;
  await vi.waitFor(() => expect(logic.state.isPageUnsaved).toBe(true));
  logic.openActions();
  const [{ handoff }] = starts;
  // The UI makes its own connection to the background.
  const background = new WebExtensionRpcTransport({});
  const stopServer = createRpcServer(background, {
    ...standby.modules,
    inPageStandby: standby.inPageStandby,
  });
  onTestFinished(() => {
    stopServer();
    background.destroy();
  });
  const host = globalThis as Partial<Record<"__memex_cleanup", () => void>>;
  onTestFinished(() => host.__memex_cleanup?.());

  let globalLogic!: ContentScriptGlobalUILogic;
  let handleSidebarReady: (() => void) | undefined;
  const start = main({
    standby: handoff,
    mountUi: async (context) => {
      ({ globalLogic, onSidebarReady: handleSidebarReady } = context);
      return { dispose: async () => {} };
    },
  });
  await vi.waitFor(() =>
    expect(globalLogic?.state).toMatchObject({
      loadState: "success",
      csLoadState: "success",
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(logic.state.isUiReady).toBe(false);

  globalLogic.events.listen((event) => void received.push(event));
  handleSidebarReady?.();
  await start;
  expect(logic.state.isUiReady).toBe(true);
  expect(received).toEqual([{ type: "sidebarOpen", mode: "ribbon" }]);
});
