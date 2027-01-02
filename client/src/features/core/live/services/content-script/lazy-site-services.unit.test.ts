// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.tiktok.com/foryou"}
import { expect, it, onTestFinished, vi } from "vitest";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import { setupMockChrome } from "@/features/app-runtime/utils/mock-chrome";
import { createPageStateAccountReader } from "@/features/core/utils/save-account";
import { createAppRuntimeConfig } from "../../create-app-runtime-config";
import { setupContentScriptServicesWithLazySiteLogic } from "./lazy-site-services";
import type { SiteContentScriptServices } from "./types";

const TIKTOK_URL = "https://www.tiktok.com/foryou";
const SITE_LOGICS = [
  "twitter",
  "xVideoSummary",
  "reddit",
  "tiktok",
  "facebook",
  "youtubeShorts",
  "instagram",
  "arxiv",
  "linkedin",
] as const satisfies (keyof SiteContentScriptServices)[];

/** Moves the test page, which jsdom does not let a script do. */
function openUrl(url: string) {
  const { jsdom } = globalThis as unknown as {
    jsdom: { reconfigure(settings: { url: string }): void };
  };
  jsdom.reconfigure({ url });
  onTestFinished(() => jsdom.reconfigure({ url: TIKTOK_URL }));
}

function setup() {
  const runtimeConfig = createAppRuntimeConfig();
  const emitDetached = vi.fn();
  const siteLogicLoad = Promise.withResolvers<void>();
  const webExtAPIs = setupMockChrome({
    tabId: 1,
    baseUrl: runtimeConfig.publicOrigin,
  });
  vi.stubGlobal("chrome", webExtAPIs);
  const deps = {
    window,
    document,
    webExtAPIs,
    bgModules: {
      errorHandling: { events: { emitDetached } },
    } as unknown as BackgroundModuleRemoteInterfaces,
    runtimeConfig,
    readSaveAccount: createPageStateAccountReader(() => null),
  };
  const services = setupContentScriptServicesWithLazySiteLogic(
    deps,
    siteLogicLoad.resolve,
  );
  return { services, emitDetached, siteLogicLoaded: siteLogicLoad.promise };
}

/** Opens the context menu of a video and returns the Memex items in it. */
async function openMenu(): Promise<number> {
  const menu = document.createElement("div");
  menu.className = "TUXPopover-content context-menu TUXMenu";
  document.body.append(menu);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return menu.querySelectorAll(".memex-tiktok-save-menu-item").length;
}

it("loads only the logic of the current site and stops it with the rest", async () => {
  const { services, emitDetached } = setup();
  await services.siteLogics.initialize();
  await vi.waitFor(() => expect(services.tiktok).toBeDefined());
  expect(services.linkedin).toBeUndefined();
  expect(services.arxiv).toBeUndefined();
  expect(services.xVideoSummary).toBeUndefined();
  expect(await openMenu()).toBe(1);

  await services.siteLogics.cleanup();
  expect(await openMenu()).toBe(0);

  const firstLogic = services.tiktok;
  await services.siteLogics.initialize();
  expect(await openMenu()).toBe(1);
  expect(services.tiktok).toBe(firstLogic);
  await services.siteLogics.cleanup();
  expect(emitDetached).not.toHaveBeenCalled();
});

it("does not start the logic that loads after the stop", async () => {
  const { services } = setup();
  await services.siteLogics.initialize();
  await services.siteLogics.cleanup();
  await vi.waitFor(() => expect(services.tiktok).toBeDefined());
  expect(await openMenu()).toBe(0);
});

it.each<[string, (typeof SITE_LOGICS)[number][]]>([
  ["https://example.com/", []],
  ["https://example.com/?from=reddit.com", []],
  ["https://notfacebook.com/", []],
  ["https://x.com/user/status/123", ["twitter", "xVideoSummary"]],
  ["https://mobile.twitter.com/home", ["twitter", "xVideoSummary"]],
  ["https://memex.garden/tutorial", ["twitter", "reddit"]],
  ["https://www.reddit.com/r/test", ["reddit"]],
  ["http://localhost:3000/", ["reddit"]],
  ["https://www.facebook.com/post", ["facebook"]],
  ["https://www.youtube.com/shorts/abc", ["youtubeShorts"]],
  ["https://www.instagram.com/p/abc", ["instagram"]],
  ["https://www.tiktok.com/foryou", ["tiktok"]],
  ["https://arxiv.org/abs/1706.03762", ["arxiv"]],
  ["https://www.linkedin.com/feed/", ["linkedin"]],
])("loads only the site logic of %s", async (url, expected) => {
  openUrl(url);
  const { services, siteLogicLoaded } = setup();
  onTestFinished(() => services.siteLogics.cleanup());
  await services.siteLogics.initialize();
  await siteLogicLoaded;
  expect(SITE_LOGICS.filter((name) => services[name])).toEqual(expected);
});
