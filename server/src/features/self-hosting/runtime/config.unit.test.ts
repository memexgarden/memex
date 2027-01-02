import { expect, it } from "vitest";
import { loadSelfHostedServerConfig } from "./config";

const loadConfig = (overrides: Record<string, string | undefined> = {}) =>
  loadSelfHostedServerConfig({
    MEMEX_INSTANCE_ID: "11111111-1111-4111-8111-111111111111",
    MEMEX_PUBLIC_ORIGIN: "https://memex.example.com",
    MEMEX_SERVER_VERSION: "1.0.0",
    MEMEX_MIN_EXTENSION_VERSION: "1.0.0",
    MEMEX_PUBLISHABLE_KEY: "mx_publishable_test_key",
    MEMEX_API_URL: "http://127.0.0.1:1",
    MEMEX_SERVICE_ROLE_KEY: "test-service-role-key",
    PROVIDER_RUNTIME_URL: "http://127.0.0.1:1",
    MEMEX_TRANSCRIPTION_RUNTIME_URL: "http://127.0.0.1:1",
    ...overrides,
  });

const announcesUsageData = (MEMEX_USAGE_DATA_ENABLED?: string) =>
  loadConfig({ MEMEX_USAGE_DATA_ENABLED }).discovery.capabilities.usageData;

it("takes part in usage data until the owner of the server says no", () => {
  expect(announcesUsageData()).toBe(true);
  expect(announcesUsageData("false")).toBe(false);
});

it.each([undefined, "1.0.0", "null", ""])(
  "ignores legacy MEMEX_MAX_EXTENSION_VERSION=%j and advertises null",
  (MEMEX_MAX_EXTENSION_VERSION) => {
    const config = loadConfig({ MEMEX_MAX_EXTENSION_VERSION });
    expect(config.discovery.maxExtensionVersion).toBeNull();
  },
);
