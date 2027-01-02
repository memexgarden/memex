import { describe, expect, it } from "vitest";
import {
  hydrateUserSettingsFromStorage,
  sanitizeUserSettingsForProfileCache,
  serializeUserSettingsForStorage,
} from "@app/common/features/core/utils/settings/user-settings-serialization";
import {
  SETTINGS_CONFIG,
  type UserSettings,
} from "@app/common/features/users/types";
import { readBackSettings } from "./persisted-settings";
import { backfillSettings, buildSettingsConfig } from "./settings-backfill";

const REMOVED_ID = "toggleAudioRecording";
const SEARCH = { enabled: true, shortcut: ["alt", "j"] };
const ADD_TAG = { enabled: false, shortcut: ["alt", "t"] };

/** The settings of a person who also changed two other shortcuts. */
function storedByAnOlderVersion(removed: object) {
  const byKey = {
    ...serializeUserSettingsForStorage(hydrateUserSettingsFromStorage(null)),
    search: SEARCH,
    addTag: ADD_TAG,
  };
  const wholeRow = hydrateUserSettingsFromStorage(byKey);
  wholeRow.shortcuts.actions.push({
    id: REMOVED_ID,
    label: "Start or stop recording",
    description: "",
    config: removed,
  } as never);
  return { byKey: { ...byKey, [REMOVED_ID]: removed }, wholeRow };
}

const getConfigs = (settings: UserSettings) =>
  Object.fromEntries(
    settings.shortcuts.actions.map(({ id, config }) => [id, config]),
  );

describe.each([
  { enabled: true, shortcut: ["alt", "r"] },
  { enabled: true, shortcut: ["ctrl", "9"] },
  { enabled: false, shortcut: ["alt", "r"] },
])("a stored voice shortcut $shortcut, enabled: $enabled", (removed) => {
  const expected = {
    ...getConfigs(SETTINGS_CONFIG as never),
    search: SEARCH,
    addTag: ADD_TAG,
  };

  it.each(["byKey", "wholeRow"] as const)(
    "is left out and the other shortcuts stay: %s",
    (shape) => {
      const stored = storedByAnOlderVersion(removed)[shape] as UserSettings;

      const loaded = hydrateUserSettingsFromStorage(stored);
      expect(getConfigs(loaded)).toEqual(expected);
      expect(getConfigs(sanitizeUserSettingsForProfileCache(stored))).toEqual(
        expected,
      );
      expect(getConfigs(backfillSettings(loaded))).toEqual(expected);

      const saved = serializeUserSettingsForStorage(loaded);
      expect(saved).toMatchObject({ search: SEARCH, addTag: ADD_TAG });
      expect(saved).not.toHaveProperty(REMOVED_ID);
      const readBack = readBackSettings({
        stored: hydrateUserSettingsFromStorage(saved),
        requestedSettings: loaded,
        cachedSettings: undefined,
        verifyReadback: true,
      });
      expect(getConfigs(readBack)).toEqual(expected);
    },
  );

  it("is left out of a cached whole row", () => {
    const { wholeRow } = storedByAnOlderVersion(removed);

    expect(getConfigs(backfillSettings(wholeRow))).toEqual(expected);
    expect(buildSettingsConfig(wholeRow)).not.toHaveProperty(REMOVED_ID);
  });
});
