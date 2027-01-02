import {
  hydrateUserSettingsFromStorage,
  serializeUserSettingsForStorage,
} from "@app/common/features/core/utils/settings/user-settings-serialization";
import {
  SETTINGS_CONFIG,
  type UserSettings,
} from "@app/common/features/users/types";

/** Persisted setting IDs and the fields edited on this client. */
export type SettingsFields = Record<string, string[]>;

export function changedSettingsFields(
  before: UserSettings,
  after: UserSettings,
): SettingsFields {
  const previous = serializeUserSettingsForStorage(before);
  const fields: SettingsFields = {};
  for (const [id, config] of Object.entries(
    serializeUserSettingsForStorage(after),
  )) {
    const keys = Object.keys({ ...previous[id], ...config }).filter(
      (key) =>
        JSON.stringify(previous[id]?.[key]) !== JSON.stringify(config[key]),
    );
    if (keys.length) fields[id] = keys;
  }
  return fields;
}

/** Reapply just the edit on every storage retry and on readback. */
export function mergeSettingsFields(
  current: UserSettings,
  requested: UserSettings,
  fields: SettingsFields,
): UserSettings {
  const stored = serializeUserSettingsForStorage(current);
  const next = serializeUserSettingsForStorage(requested);
  for (const [id, keys] of Object.entries(fields)) {
    if (
      id === SETTINGS_CONFIG.productAnalytics.id ||
      !Object.hasOwn(stored, id)
    )
      continue;
    if (
      id === SETTINGS_CONFIG.mobileApp.id &&
      current.mobileApp.config.lastSeenAt != null
    )
      continue;
    const config = { ...stored[id] };
    for (const key of keys) {
      if (Object.hasOwn(next[id] ?? {}, key)) config[key] = next[id]![key];
      else delete config[key];
    }
    stored[id] = config;
  }
  return hydrateUserSettingsFromStorage(stored);
}
