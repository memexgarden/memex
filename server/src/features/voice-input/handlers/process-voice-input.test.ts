import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { VoiceInputLogic } from "../logic/voice-input-logic";
import { processVoiceInputFunction } from "./process-voice-input";

const recording = {
  userActionId: "voice-1",
  modelSelection: { kind: "auto" },
  audioBase64: Buffer.from("audio").toString("base64"),
  mimeType: "audio/webm",
  cleanup: false,
};

it.each([
  [{ audioBase64: undefined }, "audioBase64 must be a string"],
  [{ audioBase64: 12 }, "audioBase64 must be a string"],
  [{ mimeType: null }, "mimeType must be a string"],
  [{ selectedText: ["text"] }, "selectedText must be a string"],
  [{ audioBase64: " " }, "Voice recording is empty."],
  [{ mimeType: "video/mp4" }, "Voice recording must be an audio file."],
])("refuses a recording with %j as wrong input", async (fields, message) => {
  const transcribeMediaBytes = vi.fn();
  const logic = new VoiceInputLogic({
    services: { mediaTranscription: { transcribeMediaBytes } as never },
    executeProviderRuntimeTask: vi.fn(),
  });
  const deps = {
    userId: "reader",
    voiceInputWorkflow: logic,
  } as unknown as FunctionHandlerDeps;

  const error = await Effect.runPromise(
    Effect.flip(
      Effect.suspend(() =>
        processVoiceInputFunction({ ...recording, ...fields } as never, deps),
      ),
    ),
  );

  expect(error).toMatchObject({ httpStatus: 400, message });
  expect(transcribeMediaBytes).not.toHaveBeenCalled();
});
