// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { preloadSidebarDashboard } from "./dashboard-surface";
import { createSidebar, type SidebarInputs } from "./test-sidebar";

vi.mock("./dashboard-surface", () => ({ preloadSidebarDashboard: vi.fn() }));

beforeEach(() => {
  vi.mocked(preloadSidebarDashboard).mockClear();
});

async function openRibbon(inputs?: SidebarInputs) {
  const sidebar = createSidebar(inputs);
  await sidebar.logic.initialize();
  await sidebar.logic.setMode("ribbon");
  return {
    errorHandling: sidebar.bgModules.errorHandling,
    preloadSettings: sidebar.uiCapabilities.dashboard.preloadSettings,
  };
}

it("loads no view and no settings with the actions on a website", async () => {
  const { errorHandling, preloadSettings } = await openRibbon();
  expect(preloadSidebarDashboard).toHaveBeenCalledExactlyOnceWith(
    errorHandling,
    "in-page",
  );
  expect(preloadSettings).not.toHaveBeenCalled();
});

it("loads all views and the settings with the actions in Obsidian", async () => {
  const { errorHandling, preloadSettings } = await openRibbon({
    hostEnvironment: "obsidian",
  });
  expect(preloadSidebarDashboard).toHaveBeenCalledExactlyOnceWith(
    errorHandling,
  );
  expect(preloadSettings).toHaveBeenCalledExactlyOnceWith(errorHandling);
});
