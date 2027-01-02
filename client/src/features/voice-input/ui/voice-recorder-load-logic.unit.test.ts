import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { lazyEditorVoiceInput } from "@/features/core/live/ui/lazy-ui-modules";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import { VoiceRecorderLoadLogic } from "./voice-recorder-load-logic";

type Recorder = Awaited<ReturnType<typeof lazyEditorVoiceInput.load>>;

afterEach(() => vi.restoreAllMocks());

async function createMicrophone() {
  const events = new EventEmitter<ErrorHandlingBackgroundEvent>();
  const reports: ErrorHandlingBackgroundEvent[] = [];
  events.listen((event) => {
    reports.push(event);
  });
  let loaded: Recorder | null = null;
  vi.spyOn(lazyEditorVoiceInput, "getLoaded").mockImplementation(() => loaded);
  const load = vi.spyOn(lazyEditorVoiceInput, "load");
  const startRecording = vi.fn(async () => {});
  const logic = new VoiceRecorderLoadLogic({
    bgModules: { errorHandling: { events } },
    initialInputs: { startRecording },
  });
  await logic.initialize();
  onTestFinished(() => logic.cleanup());
  const finishLoad = () => {
    loaded = {} as Recorder;
    return loaded;
  };
  return { logic, load, startRecording, finishLoad, reports };
}

it("records once after a press that came before the recorder was loaded", async () => {
  const { logic, load, startRecording, finishLoad } = await createMicrophone();
  const loading = Promise.withResolvers<Recorder>();
  load.mockReturnValue(loading.promise);
  const presses = [logic.start(), logic.start()];
  expect(startRecording).not.toHaveBeenCalled();
  loading.resolve(finishLoad());
  await Promise.all(presses);
  expect(startRecording).toHaveBeenCalledOnce();
});

it("shows and reports a failed load, and the next press tries again", async () => {
  const { logic, load, startRecording, finishLoad, reports } =
    await createMicrophone();
  const error = new Error("The chunk is gone");
  load.mockRejectedValueOnce(error);
  await logic.start();
  expect(startRecording).not.toHaveBeenCalled();
  expect(logic.state.startError).toBe(error.message);
  expect(reports).toMatchObject([
    { type: "captureError", options: { context: "voice-input:load-recorder" } },
  ]);

  load.mockImplementationOnce(async () => finishLoad());
  await logic.start();
  expect(startRecording).toHaveBeenCalledOnce();
  expect(logic.state.startError).toBeNull();
});
