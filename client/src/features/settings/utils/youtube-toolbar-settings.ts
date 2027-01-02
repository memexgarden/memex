import type { UserSettings } from "@app/common/features/users/types";

/**
 * The save stores only this field, so the caller needs no refresh of the settings
 * first. The toolbar can therefore be disabled while the AI runtime is offline.
 */
export function disableToolbar(settings: UserSettings): UserSettings {
  return {
    ...settings,
    inpageUi: settings.inpageUi.map((item) =>
      item.id === "youtubeToolbar" && item.config
        ? { ...item, config: { ...item.config, enabled: false } }
        : item,
    ),
  };
}
