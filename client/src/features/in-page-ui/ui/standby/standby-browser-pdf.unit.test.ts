import { expect, it, vi } from "vitest";
import { AUTO_MODE_STORAGE_KEY } from "../../storage/auto-mode-storage";
import {
  ALT,
  PAGE_URL,
  pressKeys,
  S,
  setupStandby,
} from "./test-in-page-standby";

const setupPdfPage = async () => {
  const app = await setupStandby({
    isBrowserPdf: true,
    prepare: (background) => background.savePage(PAGE_URL),
  });
  await vi.waitFor(() => expect(app.logic.state.settings).not.toBeNull());
  return app;
};

it("loads no UI and shows no corner button on a saved PDF of the browser", async () => {
  const { countStatusReads, logic, starts } = await setupPdfPage();
  window.dispatchEvent(new Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(starts).toHaveLength(0);
  expect(logic.state.isPageUnsaved).toBe(false);
  expect(countStatusReads()).toBe(0);
});

it("still loads the UI there for a shortcut", async () => {
  const { starts } = await setupPdfPage();
  pressKeys(ALT, S);
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("loads the UI there when the account needs it, so its shortcuts work", async () => {
  const { starts } = await setupStandby({
    isBrowserPdf: true,
    prepare: ({ services }) =>
      services.localStorage.setItem(AUTO_MODE_STORAGE_KEY, "true"),
  });
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});
