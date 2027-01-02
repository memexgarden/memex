import { afterEach, expect, it, vi } from "vitest";
import { stalledFetch } from "~/features/core/tests/stalled-fetch";
import { NativeAppUpdateService } from "./native-app-update-service";

afterEach(() => {
  vi.useRealTimers();
});

it("ends a check for an app update that gets no answer", async () => {
  vi.useFakeTimers();
  const service = new NativeAppUpdateService({
    platform: "ios",
    currentVersion: "1.0.0",
    fetch: stalledFetch,
    isEnabled: true,
    iosBundleIdentifier: "test.memex",
    iosStoreUrl: "https://apps.apple.com/app",
    androidStoreUrl: "https://play.google.com/store",
  });
  const check = expect(service.checkForUpdate()).rejects.toThrow(
    "Apple app lookup timed out",
  );
  await vi.advanceTimersByTimeAsync(30_000);
  await check;
});
