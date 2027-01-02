import type { UserSettings } from "@app/common/features/users/types";
import {
  sanitizeUserSettingsForProfileCache,
  serializeUserSettingsForStorage,
} from "@app/common/features/core/utils/settings/user-settings-serialization";
import { mergeSettingsFields, type SettingsFields } from "./settings-fields";
import { joinSavedSettings } from "./joined-settings";

function arePersistedSettingsEqual(
  left: UserSettings | null | undefined,
  right: UserSettings | null | undefined,
): boolean {
  return (
    JSON.stringify(serializeUserSettingsForStorage(left)) ===
    JSON.stringify(serializeUserSettingsForStorage(right))
  );
}

export function readBackSettings({
  stored,
  requestedSettings,
  cachedSettings,
  verifyReadback,
  fields,
}: {
  stored: UserSettings | null;
  requestedSettings: UserSettings;
  cachedSettings: UserSettings | undefined;
  verifyReadback?: boolean;
  fields?: SettingsFields;
}): UserSettings {
  if (!stored) {
    throw new Error("Settings save failed: no persisted settings found");
  }
  // Sanitizing re-serializes the settings, which omits runtime connections.
  const savedSettings = sanitizeUserSettingsForProfileCache(stored);
  if (
    verifyReadback &&
    !arePersistedSettingsEqual(
      sanitizeUserSettingsForProfileCache({
        ...(fields
          ? mergeSettingsFields(stored, requestedSettings, fields)
          : requestedSettings),
        // This save never changes the answer about usage data.
        productAnalytics: savedSettings.productAnalytics,
      }),
      savedSettings,
    )
  ) {
    throw new Error(
      "Settings save failed: persisted settings do not match requested update",
    );
  }
  return joinSavedSettings({
    savedSettings,
    requestedSettings,
    cachedSettings,
  });
}
