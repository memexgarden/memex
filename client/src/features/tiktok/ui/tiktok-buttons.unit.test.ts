import { expect, it, onTestFinished, vi } from "vitest";
import { SETTINGS_CONFIG } from "@app/common/features/users/types";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import {
  TIKTOK_FEED,
  TIKTOK_MENU,
  TIKTOK_VIDEO,
} from "@/features/core/tests/test-site-pages";
import { createPageStateAccountReader } from "@/features/core/utils/save-account";
import {
  getNotice,
  pressNotice,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { TikTokContentScriptLogic } from "./tiktok-content-script-logic";

const FEED_URL = "https://www.tiktok.com/foryou";
const POPOVER = `<div class="TUXPopover-popover">${TIKTOK_MENU}</div>`;

const getItem = () =>
  document.querySelector<HTMLElement>(".memex-tiktok-save-menu-item");
const nextTask = () => new Promise((resolve) => setTimeout(resolve));
const openMenu = async () => {
  document.body.insertAdjacentHTML("beforeend", POPOVER);
  await vi.waitFor(() => expect(getItem()).toBeTruthy());
  return getItem()!;
};

/** An idle tab of TikTok, with a video of the feed. */
async function setupTikTok(
  enabledSaveTypes = SETTINGS_CONFIG.tiktokIntegration.config.enabledSaveTypes,
) {
  const page = await setupStandbyPage({ url: FEED_URL, html: TIKTOK_FEED });
  // The site changes its page with the constructors of its window.
  vi.stubGlobal("Element", window.Element);
  vi.stubGlobal("HTMLAnchorElement", window.HTMLAnchorElement);
  await page.waitForAnswer();
  const menu = await openMenu();
  expect(page.starts).toHaveLength(0);
  const receipt = { processingRequestId: "job-1" };
  const saveContentEntity = vi.fn().mockResolvedValue(receipt);
  const saveTikTokFromFeed = vi.fn().mockResolvedValue(receipt);
  const captured = vi.fn();
  const events = new EventEmitter<ExtUIEvent>();
  const notices: string[] = [];
  events.listen((event) => {
    if (event.type === "showSaveNotification") notices.push(event.status);
  });
  return {
    ...page,
    menu,
    captured,
    notices,
    saveContentEntity,
    saveTikTokFromFeed,
    /** The app is there. It gives its events after the start of the Logic. */
    startLogic: async () => {
      const logic = new TikTokContentScriptLogic({
        document,
        readSaveAccount: createPageStateAccountReader(() => ({ id: "user-1" })),
        bgModules: {
          errorHandling: { events: { emitDetached: captured } },
          onboarding: { trackAction: vi.fn().mockResolvedValue(undefined) },
          pageInteractions: { saveContentEntity, saveTikTokFromFeed },
          settings: {
            getSettingsForSettingsRoute: async () => ({
              ...SETTINGS_CONFIG,
              tiktokIntegration: {
                ...SETTINGS_CONFIG.tiktokIntegration,
                config: { enabledSaveTypes },
              },
            }),
          },
        },
        siteButtons: page.starts.at(-1)?.handoff.siteButtons,
      } as unknown as ConstructorParameters<
        typeof TikTokContentScriptLogic
      >[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      await nextTask();
      logic.attachEvents(events);
      return logic;
    },
  };
}

const like = () =>
  document.querySelector<HTMLElement>('[data-e2e="like-icon"]')!.click();

it("adds its item to a menu without an app", async () => {
  const { menu } = await setupTikTok();
  expect(menu.textContent).toBe("Save to Memex");
  expect(menu.getAttribute("role")).toBe("menuitem");
  expect(menu.tabIndex).toBe(0);
  expect(menu.querySelector("img")!.src).toContain("/public/files/icons/");
  expect(menu.parentElement!.lastElementChild).toBe(menu);
});

it("loads the app when the pointer rests on the item or presses it", async () => {
  const { menu, starts } = await setupTikTok();
  menu.dispatchEvent(new Event("pointerenter"));
  menu.dispatchEvent(new Event("pointerleave"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(starts).toHaveLength(0);
  menu.dispatchEvent(new Event("pointerdown"));
  expect(starts).toMatchObject([{ app: "site-shell" }]);
  expect(menu.textContent).toBe("Save to Memex");
});

it("closes the menu at a press, and saves its video once with the app", async () => {
  const site = await setupTikTok();
  site.menu.click();
  expect(document.querySelector(".TUXPopover-popover")).toBeNull();
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);
  // The person chose the video of that moment.
  document.body.innerHTML = "";
  await site.startLogic();
  await vi.waitFor(() => expect(site.notices).toEqual(["saving", "success"]));
  expect(site.saveContentEntity.mock.calls).toEqual([
    [
      {
        data: { url: TIKTOK_VIDEO },
        responseMode: "receipt",
        expectedUserId: "user-1",
      },
    ],
  ]);
});

it("saves a liked video once with the app, also after a scroll", async () => {
  const site = await setupTikTok();
  like();
  like();
  document.body.innerHTML = "";
  await site.startLogic();
  await vi.waitFor(() => expect(site.notices).toEqual(["saving", "success"]));
  expect(site.saveTikTokFromFeed.mock.calls).toEqual([
    [{ url: TIKTOK_VIDEO, saveType: "like", expectedUserId: "user-1" }],
  ]);
});

it("saves nothing for a like that the person turned off", async () => {
  const site = await setupTikTok(["bookmark"]);
  like();
  await site.startLogic();
  await nextTask();
  expect(site.saveTikTokFromFeed).not.toHaveBeenCalled();
  expect(site.notices).toEqual([]);
});

it("does not load the app when the person takes a like back", async () => {
  const site = await setupTikTok();
  document
    .querySelector('[data-e2e="like-icon"]')!
    .setAttribute("aria-pressed", "true");
  like();
  expect(site.starts).toHaveLength(0);
});

it("tells that the app failed to load, and saves once at the next try", async () => {
  const site = await setupTikTok();
  site.menu.click();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() =>
    expect(getNotice()?.textContent).toContain("Memex could not load."),
  );
  // The person can also try it from a new menu.
  (await openMenu()).click();
  expect(document.querySelector(".TUXPopover-popover")).toBeNull();
  expect(site.starts).toHaveLength(2);
  await site.startLogic();
  await vi.waitFor(() => expect(site.notices).toEqual(["saving", "success"]));
  expect(site.saveContentEntity).toHaveBeenCalledTimes(1);
});

it("saves a like at the next try of the message", async () => {
  const site = await setupTikTok();
  like();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() => expect(getNotice()).toBeTruthy());
  pressNotice("Try again");
  expect(site.starts).toHaveLength(2);
  await site.startLogic();
  await vi.waitFor(() =>
    expect(site.saveTikTokFromFeed).toHaveBeenCalledTimes(1),
  );
});

it("does not save for an account that signs in after the press", async () => {
  const site = await setupTikTok();
  site.menu.click();
  like();
  site.modules.auth.events.emitDetached({
    type: "authStateChanged",
    user: { id: "user-2" },
  } as never);
  await site.startLogic();
  await nextTask();
  expect(site.saveContentEntity).not.toHaveBeenCalled();
  expect(site.saveTikTokFromFeed).not.toHaveBeenCalled();
});

it("shows and reports a menu without a video, which stays open", async () => {
  const site = await setupTikTok();
  document.querySelector("a.link-a11y-focus")!.remove();
  site.menu.click();
  expect(site.menu.textContent).toBe("Error");
  expect(site.menu.isConnected).toBe(true);
  await site.startLogic();
  await vi.waitFor(() => expect(site.captured).toHaveBeenCalledTimes(1));
  expect(site.captured.mock.calls[0][0]).toMatchObject({
    error: { message: "Could not find TikTok video URL from context menu" },
    options: { context: "cs-tiktok-context-menu-save", errorClass: "red" },
  });
  expect(site.saveContentEntity).not.toHaveBeenCalled();
});

it("takes its item and its listeners away with the standby", async () => {
  const site = await setupTikTok();
  site.modules.settings.events.emitDetached({ type: "uninstall" });
  expect(getItem()).toBeNull();
  document.body.insertAdjacentHTML("beforeend", POPOVER);
  await nextTask();
  expect(getItem()).toBeNull();
  like();
  expect(site.starts).toHaveLength(0);
});
