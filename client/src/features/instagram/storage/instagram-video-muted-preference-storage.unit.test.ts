// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://www.instagram.com/"}
import { afterEach, expect, it } from "vitest";
import { INSTAGRAM_VIDEO_MUTED_PREFERENCE_STORAGE_KEY } from "../types";
import { InstagramVideoMutedPreferenceStorage } from "./instagram-video-muted-preference-storage";

afterEach(() => window.localStorage.clear());

it("reads and writes the mute preference in the selected tab's main world", async () => {
  const tabId = 7;
  const storage = new InstagramVideoMutedPreferenceStorage({
    scripting: {
      async executeScript({
        target,
        world,
        func,
        args,
      }: chrome.scripting.ScriptInjection) {
        expect(target).toEqual({ tabId });
        expect(world).toBe("MAIN");
        if (!func || !args) throw new Error("Missing preference script");
        const result: unknown = Reflect.apply(func, undefined, args);
        return [{ frameId: 0, documentId: "instagram", result }];
      },
    },
  });
  expect(await storage.getForTab(tabId)).toBeNull();
  for (const muted of [true, false]) {
    await storage.setForTab(tabId, muted);
    expect(
      window.localStorage.getItem(INSTAGRAM_VIDEO_MUTED_PREFERENCE_STORAGE_KEY),
    ).toBe(String(muted));
    expect(await storage.getForTab(tabId)).toBe(muted);
  }
});
