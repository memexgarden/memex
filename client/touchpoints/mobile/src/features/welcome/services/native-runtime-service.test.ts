import { describe, expect, it } from "vitest";
import { HOSTED_MEMEX_PUBLIC_ORIGIN } from "@app/common/features/self-hosting/types";
import {
  NativeRuntimeService,
  type NativeRuntimeEnvironment,
  type NativeRuntimeServiceDependencies,
} from "./native-runtime-service";

function createRuntime(
  environment: NativeRuntimeEnvironment,
  isDevelopment = false,
) {
  return new NativeRuntimeService({
    environment,
    platform: "ios",
    constants: {} as NativeRuntimeServiceDependencies["constants"],
    linking: { createURL: (path) => `memex://${path}` },
    getShareExtensionKey: () => "memexShareKey",
    isDevelopment,
  });
}

describe("NativeRuntimeService installed version", () => {
  const createUpdatedRuntime = (installedAppConfig: unknown) =>
    new NativeRuntimeService({
      environment: {},
      platform: "ios",
      constants: {
        expoConfig: { version: "2026.12.010" },
      } as NativeRuntimeServiceDependencies["constants"],
      installedAppConfig,
      linking: { createURL: (path) => `memex://${path}` },
      getShareExtensionKey: () => "memexShareKey",
      isDevelopment: false,
    });

  it.each([
    ["an object", { version: "2026.12.290616" }],
    ["JSON", JSON.stringify({ version: "2026.12.290616" })],
  ])("stays the store version after an update, read from %s", (_, config) => {
    const runtime = createUpdatedRuntime(config);
    expect(runtime.appVersion).toBe("2026.12.010");
    expect(runtime.installedAppVersion).toBe("2026.12.290616");
  });

  it.each([undefined, ""])(
    "is empty instead of the update's version when the app has %j",
    (config) => {
      expect(createUpdatedRuntime(config).installedAppVersion).toBe("");
    },
  );
});

describe("NativeRuntimeService build settings", () => {
  it("uses the hosted backend in a release without settings", () => {
    const runtime = createRuntime({});
    expect(runtime.shouldUseProductionBackend()).toBe(true);
    expect(runtime.getNativeMobilePublicOrigin()).toBe(
      HOSTED_MEMEX_PUBLIC_ORIGIN,
    );
    expect(runtime.getNativeMobilePublishableKey()).not.toBe("");
    expect(runtime.getNativeMobileGoogleWebClientId()).toBe("");
    expect(runtime.getMobileOAuthCallbackUrl()).toBe("memex://auth/callback");
  });

  it("lets the backend switch override the build type", () => {
    expect(
      createRuntime(
        { useProductionBackend: "1" },
        true,
      ).shouldUseProductionBackend(),
    ).toBe(true);
    expect(
      createRuntime({ useProductionBackend: "0" }).shouldUseProductionBackend(),
    ).toBe(false);
    expect(createRuntime({}, true).shouldUseProductionBackend()).toBe(false);
  });

  it.each(["localBackendHost", "publicLocalBackendHost"] as const)(
    "sends a development build to the computer in %s",
    (key) => {
      const runtime = createRuntime(
        { [key]: "192.168.1.20", useProductionBackend: "1" },
        true,
      );
      expect(runtime.shouldUseProductionBackend()).toBe(false);
      expect(new URL(runtime.getNativeMobileApiUrl()).hostname).toBe(
        "192.168.1.20",
      );
    },
  );

  it("uses the configured server, key, sign-in clients and callback", () => {
    const runtime = createRuntime({
      publicOrigin: " https://memex.example ",
      publishableKey: " key ",
      googleWebClientId: " web ",
      googleIosClientId: " ios ",
      oauthRedirectUrl: "https://elsewhere.example/auth/callback?from=app",
    });
    expect(runtime.getNativeMobilePublicOrigin()).toBe("https://memex.example");
    expect(runtime.getNativeMobilePublishableKey()).toBe("key");
    expect(runtime.getNativeMobileGoogleWebClientId()).toBe("web");
    expect(runtime.getNativeMobileGoogleIosClientId()).toBe("ios");
    expect(runtime.getMobileOAuthCallbackUrl()).toBe(
      "https://memex.example/auth/callback?from=app",
    );
  });

  it("opens the configured web app when the backend is local", () => {
    const runtime = createRuntime(
      { webAppOrigin: "http://192.168.1.20:4100" },
      true,
    );
    expect(new URL(runtime.getMobileWebAppUrl("/dashboard")).origin).toBe(
      "http://192.168.1.20:4100",
    );
  });
});
