import { expect, it, vi } from "vitest";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import {
  openSidebarView,
  PAGE_URL,
} from "./test-fixtures/mobile-sidebar-page-harness";

it("looks the page up again when the view closed during the first lookup", async () => {
  const shared = await setupSharedReadApp();
  const { app, globalLogic, logic, reports } = await openSidebarView(shared);
  const page = { url: PAGE_URL, documentKey: "document-1" };
  const firstLookup = shared.holdNext("content_entities");
  app.openPage(page);
  await firstLookup.reached;

  await logic.cleanup();
  await logic.initialize();
  app.openPage(page);

  // The first lookup still has no answer.
  await vi.waitFor(
    () => expect(globalLogic.state.pageReadyForStorageOps).toBe(true),
    { timeout: 10_000 },
  );
  expect(globalLogic.state.currentContentEntity).toBeDefined();
  await expect(
    app.callFromPage("pageInteractions", "generateContentId"),
  ).resolves.toEqual(expect.any(String));
  expect(reports()).toEqual([]);
}, 30_000);
