import { INSTAGRAM_VIDEO_MUTED_PREFERENCE_STORAGE_KEY } from "../types";

export interface InstagramVideoMutedPreferenceStorageInterface {
  getForTab(tabId: number): Promise<boolean | null>;
  setForTab(tabId: number, muted: boolean): Promise<void>;
}

export class InstagramVideoMutedPreferenceStorage implements InstagramVideoMutedPreferenceStorageInterface {
  constructor(
    private readonly deps: {
      scripting: Pick<typeof chrome.scripting, "executeScript">;
    },
  ) {}

  async getForTab(tabId: number): Promise<boolean | null> {
    try {
      const [result] = await this.deps.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        args: [INSTAGRAM_VIDEO_MUTED_PREFERENCE_STORAGE_KEY],
        func: (key?: string): boolean | null => {
          if (key === undefined) return null;
          try {
            const value = window.localStorage.getItem(key);
            return value === "true" ? true : value === "false" ? false : null;
          } catch {
            return null;
          }
        },
      });
      return typeof result?.result === "boolean" ? result.result : null;
    } catch {
      return null;
    }
  }

  async setForTab(tabId: number, muted: boolean): Promise<void> {
    const [result] = await this.deps.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [INSTAGRAM_VIDEO_MUTED_PREFERENCE_STORAGE_KEY, muted],
      func: (key?: string, value?: boolean) => {
        if (key === undefined || value === undefined) return false;
        window.localStorage.setItem(key, String(value));
        return true;
      },
    });
    if (result?.result !== true) {
      throw new Error("Could not save the Instagram mute preference");
    }
  }
}
