import { expect, test } from "vitest";
import {
  hydrateUserSettingsFromStorage,
  serializeUserSettingsForStorage,
} from "./user-settings-serialization";
import { SETTINGS_CONFIG } from "../../../users/types";

const readBack = (stored: unknown) =>
  hydrateUserSettingsFromStorage({ productAnalytics: stored }).productAnalytics
    .config;

test("a stored choice comes back", () => {
  const config = {
    consent: "granted",
    decidedAt: "2027-01-31T12:00:00.000Z",
    deletionKey: "5e".repeat(32),
  } as const;
  const stored = serializeUserSettingsForStorage({
    ...SETTINGS_CONFIG,
    productAnalytics: { ...SETTINGS_CONFIG.productAnalytics, config },
  });
  expect(
    hydrateUserSettingsFromStorage(stored).productAnalytics.config,
  ).toEqual(config);
});

test("anything else that is stored is not a yes", () => {
  expect(readBack({ consent: "granted" }).consent).toBe("granted");
  for (const stored of [undefined, {}, { consent: true }, { consent: "yes" }])
    expect(readBack(stored).consent).toBeNull();
});
