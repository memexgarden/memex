import { expect, it, onTestFinished } from "vitest";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { createOutbox } from "@/features/page-interactions/logic/test-save-outbox";
import { MOBILE_SYSTEM_TOOLTIP_KEY } from "../../types";
import { SystemTooltipSettingLogic } from "../sidebar/system-tooltip-setting-logic";
import { setupTooltipApp } from "./test-tooltip-app";

async function openReader() {
  const storage = createOutbox();
  const app = await setupTooltipApp({ localArea: storage.localArea });
  const { tooltip, globalLogic, bgModules } = app;
  tooltip.receiveInputs({
    renderMode: "mobile-browser",
    events: globalLogic.events,
    uiCapabilities: createAppUICapabilities(),
  });
  globalLogic.events.listen(tooltip.handleContentScriptEvent);
  await expect.poll(() => tooltip.state.systemTooltipEnabled).toBe(false);
  const openMenu = async () => {
    const setting = new SystemTooltipSettingLogic({
      bgModules,
      events: globalLogic.events,
    });
    onTestFinished(() => setting.cleanup());
    await setting.initialize();
    await expect.poll(() => setting.state.loadState).toBe("success");
    return setting;
  };
  const stored = () => storage.localEntry(MOBILE_SYSTEM_TOOLTIP_KEY);
  return { ...app, storage, stored, openMenu, setting: await openMenu() };
}

it("saves rapid choices in order after the menu closes, and the open page and the next menu follow", async () => {
  const { tooltip, setting, stored, openMenu } = await openReader();
  const choices = [setting.toggle(), setting.toggle(), setting.toggle()];
  expect(setting.state.isEnabled).toBe(true);
  await setting.cleanup();

  await Promise.all(choices);
  expect(await stored()).toBe("true");
  expect(tooltip.state.systemTooltipEnabled).toBe(true);
  expect((await openMenu()).state.isEnabled).toBe(true);
}, 30_000);

it("reports and rolls back a refused choice and saves a later one", async () => {
  const { tooltip, setting, storage, stored, errors, capturedContexts } =
    await openReader();
  await storage.localArea.set({ reserve: "x".repeat(256) });
  await storage.fillLocalStorage();
  await setting.toggle();
  expect(setting.state.isEnabled).toBe(false);
  expect(tooltip.state.systemTooltipEnabled).toBe(false);
  expect(await stored()).toBeUndefined();
  expect(errors).toContain("Could not save the system tooltip setting.");
  expect(capturedContexts()).toContain("sidebar:system-tooltip");

  await storage.localArea.remove("reserve");
  await setting.toggle();
  expect(await stored()).toBe("true");
  expect(tooltip.state.systemTooltipEnabled).toBe(true);
}, 30_000);

it("ignores a tap until the saved choice is known", async () => {
  const { bgModules, globalLogic, storage, stored } = await openReader();
  await storage.localArea.set({ [MOBILE_SYSTEM_TOOLTIP_KEY]: true });
  const setting = new SystemTooltipSettingLogic({
    bgModules,
    events: globalLogic.events,
  });
  onTestFinished(() => setting.cleanup());
  await setting.initialize();
  expect(await setting.toggle()).toBe(false);
  await expect.poll(() => setting.state.loadState).toBe("success");
  expect(setting.state.isEnabled).toBe(true);
  await setting.toggle();
  expect(await stored()).toBe("false");
}, 30_000);

it("switches at once from a choice that the toolbar already read", async () => {
  const { bgModules, globalLogic, tooltip, stored } = await openReader();
  const setting = new SystemTooltipSettingLogic({
    bgModules,
    events: globalLogic.events,
    initialInputs: { savedChoice: tooltip.state.systemTooltipEnabled },
  });
  onTestFinished(() => setting.cleanup());
  const saved = setting.toggle();
  expect(setting.state.isEnabled).toBe(true);
  await saved;
  expect(await stored()).toBe("true");
  expect(tooltip.state.systemTooltipEnabled).toBe(true);
}, 30_000);

it("follows a save that ends after the menu opened again", async () => {
  const { bgModules, globalLogic, setting } = await openReader();
  const reopened = new SystemTooltipSettingLogic({
    bgModules,
    events: globalLogic.events,
    initialInputs: { savedChoice: false },
  });
  onTestFinished(() => reopened.cleanup());
  await reopened.initialize();
  await setting.toggle();
  expect(reopened.state.isEnabled).toBe(true);
}, 30_000);

it("keeps a choice that arrives while the saved one still loads", async () => {
  const { bgModules, globalLogic } = await openReader();
  const setting = new SystemTooltipSettingLogic({
    bgModules,
    events: globalLogic.events,
  });
  onTestFinished(() => setting.cleanup());
  await setting.initialize();
  expect(setting.state.loadState).toBe("running");
  globalLogic.events.emitDetached({
    type: "systemTooltipChanged",
    enabled: true,
  });
  await expect.poll(() => setting.state.loadState).toBe("success");
  expect(setting.state.isEnabled).toBe(true);
}, 30_000);
