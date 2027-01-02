// @vitest-environment jsdom
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { setupMockChrome } from "@/features/app-runtime/utils/mock-chrome";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import { VoiceCaptureBusyError } from "@/features/voice-input/utils/voice-capture-busy-error";
import { createAppRuntimeConfig } from "../../create-app-runtime-config";
import type { UIServices } from "./types";
import { buildUIServices } from "./ui-services";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const runtimeConfig = createAppRuntimeConfig();
  const services: UIServices = buildUIServices({
    window,
    document,
    webExtAPIs: setupMockChrome({
      tabId: 1,
      baseUrl: runtimeConfig.publicOrigin,
    }),
    bgModules: {} as BackgroundModuleRemoteInterfaces,
    runtimeConfig,
    getServices: () => services,
  });
  // The person did not answer the prompt of the browser yet.
  const getUserMedia = vi.fn(() => new Promise<MediaStream>(() => {}));
  vi.stubGlobal(
    "navigator",
    Object.assign(Object.create(navigator), { mediaDevices: { getUserMedia } }),
  );
  return { services, getUserMedia };
}

const recording = { sampleIntervalMs: 100, onSample: () => {} };

it("does not turn the microphone on after a release that came before the recorder", async () => {
  const { services, getUserMedia } = setup();
  const start = Effect.runPromise(
    Effect.flip(services.voiceCapture.start(recording)),
  );
  services.voiceCapture.release();
  expect(await start).toMatchObject({ name: "AbortError" });
  expect(getUserMedia).not.toHaveBeenCalled();
});

it("uses one recorder for all calls", async () => {
  const { services, getUserMedia } = setup();
  const owner = new AbortController();
  const { voiceCapture } = services;
  const first = Effect.runPromiseExit(voiceCapture.start(recording), {
    signal: owner.signal,
  });
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  expect(
    await Effect.runPromise(Effect.flip(voiceCapture.start(recording))),
  ).toBeInstanceOf(VoiceCaptureBusyError);
  owner.abort();
  await first;
});

it("sends the Kindle import over the bridge when the extension is not real", () => {
  const { services } = setup();
  expect(services.kindleImportBridge.canUseDirectExtensionRuntime()).toBe(
    false,
  );
});
