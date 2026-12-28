import { expect, it, vi } from "vitest";
import {
  setCurrentPageUrl,
  setupContentScriptLogicTest,
} from "@/features/global-ui-state/ui/test-fixtures/content-script-harness";
import { PAGE_URL } from "@/features/in-page-ui/ui/standby/test-in-page-standby";
import { setupHeldStatusRead } from "./test-held-standby-status";

it("stops the status read that the UI took over when the page changes", async () => {
  const { firstUser, logic, modules, showUi, starts } =
    await setupHeldStatusRead();
  const { takePageStatus } = starts[0].handoff;
  const taken = vi.fn(takePageStatus);
  const ui = await setupContentScriptLogicTest({
    url: PAGE_URL,
    modules,
    user: firstUser,
    initialize: false,
    initialInputs: { takePageStatus: taken },
  });
  void ui.logic.initialize();
  await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
  showUi();
  await logic.cleanup();

  window.history.pushState(null, "", "/wiki/Memex");
  const url = window.location.href;
  setCurrentPageUrl(url);
  await ui.logic.remoteInterface.navigation.handleUrlChanged({ url });
  await expect(taken.mock.results[0].value).rejects.toMatchObject({
    name: "AbortError",
  });
});
