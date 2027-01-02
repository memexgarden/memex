import { expect, it, vi } from "vitest";
import { AUTO_MODE_STORAGE_KEY } from "@/features/in-page-ui/storage/auto-mode-storage";
import {
  moveToCorner,
  PAGE_URL,
  pressAlt,
  settle,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";

const setupPdfPage = () =>
  setupStandbyPage({
    isBrowserPdf: true,
    prepare: (app) => app.savePage(PAGE_URL),
  });

it("loads no UI on a PDF of the browser, also when it is saved", async () => {
  const { starts, waitForAnswer, countAddedElements } = await setupPdfPage();
  await waitForAnswer();
  moveToCorner();
  await settle();
  expect(starts).toHaveLength(0);
  expect(countAddedElements()).toBe(0);
});

it("still loads the UI there for a shortcut", async () => {
  const { starts, waitForAnswer } = await setupPdfPage();
  await waitForAnswer();
  pressAlt("S");
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("loads the UI there for an account that needs it, because only the UI knows its shortcuts", async () => {
  const { starts } = await setupStandbyPage({
    isBrowserPdf: true,
    prepare: ({ services }) =>
      services.localStorage.setItem(AUTO_MODE_STORAGE_KEY, "true"),
  });
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});
