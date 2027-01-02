import { web } from "@e2e-dev/web";
import { defineEngine, type VideoSegment } from "e2e/engine";
import { extensionChrome } from "./chrome-provider.ts";
import type { ExtensionNamespace } from "./namespace.ts";

export interface ExtensionEngineFixtures {
  extensionVideo: { finishBeforeRestart(): Promise<void> };
}

export function extensionEngine(namespace: ExtensionNamespace) {
  const {
    artifacts,
    capabilities: _capabilities,
    ...engine
  } = web({
    browser: extensionChrome(namespace),
  });
  const startVideo = artifacts?.startVideo;
  const stopVideo = artifacts?.stopVideo;
  if (!artifacts || !startVideo || !stopVideo) {
    throw new Error("The extension engine requires video recording support");
  }

  let recording: "active" | readonly VideoSegment[] | undefined;
  return defineEngine({
    ...engine,
    async startAttempt(context) {
      recording = undefined;
      await engine.startAttempt?.(context);
    },
    artifacts: {
      ...artifacts,
      startVideo(operation) {
        recording = "active";
        return startVideo(operation);
      },
      async stopVideo(operation) {
        const current = recording;
        recording = undefined;
        return current && current !== "active" ? current : stopVideo(operation);
      },
    },
    fixtures: {
      ...engine.fixtures,
      extensionVideo(context) {
        return context.fixture(
          "extensionVideo",
          {
            async finishBeforeRestart() {
              // The recorder belongs to the original Chrome process. Save its
              // segments while CDP is live so the runner can collect them later.
              if (recording === "active") {
                recording = await stopVideo(context.operation());
              }
            },
          },
          { finishBeforeRestart: { kind: "resource" } },
        );
      },
    },
  });
}
