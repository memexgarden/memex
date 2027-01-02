import { Effect } from "effect";
import type { UIServices, UIServicesDeps } from "./types";
import { VideoService } from "@/features/video/services/video-service";
import type { VoiceCaptureServiceInterface } from "@/features/voice-input/types";
import { getFunctionsUrl, getApiUrl } from "@/features/core/utils/api-url";
import { getImportBridgeDeps } from "./import-bridge-deps";
import { buildSharedUIServices } from "./shared-ui-services";

const loadService = <Service>(load: () => Promise<Service>) =>
  Effect.tryPromise({ try: load, catch: (error) => error as Error });

/** Services that most pages never use load at their first call. */
export function buildUIServices(deps: UIServicesDeps): UIServices {
  const sharedServices = buildSharedUIServices(deps);
  return {
    ...sharedServices,
    video: new VideoService(),
    pdfSource: createPdfSource(),
    audioExtraction: createAudioExtraction({
      bgModules: deps.bgModules,
      logger: sharedServices.logger,
    }),
    kindleImportBridge: createKindleImportBridge(
      getImportBridgeDeps(sharedServices.webExtension),
    ),
    voiceCapture: createVoiceCapture(),
  };
}

function createPdfSource(): UIServices["pdfSource"] {
  const fetchImpl = globalThis.fetch.bind(globalThis);
  const load = async () => {
    const { PdfSourceService } =
      await import("@/features/content-viewer/services/pdf-source-service");
    return new PdfSourceService({
      fetch: fetchImpl,
      functionsUrl: getFunctionsUrl(),
      apiUrl: getApiUrl(),
    });
  };
  return {
    fetchPdfSource: (...args) =>
      Effect.flatMap(loadService(load), (service) =>
        service.fetchPdfSource(...args),
      ),
  };
}

function createAudioExtraction(
  deps: Pick<UIServicesDeps, "bgModules"> & Pick<UIServices, "logger">,
): UIServices["audioExtraction"] {
  const load = async () => {
    const { AudioExtractionService } =
      await import("@/features/media-transcription/services/audio-extraction-service");
    return new AudioExtractionService(deps);
  };
  return {
    getServerTranscriptionUrl: (...args) =>
      Effect.flatMap(loadService(load), (service) =>
        service.getServerTranscriptionUrl(...args),
      ),
    extractAudioFromVideo: (...args) =>
      Effect.flatMap(loadService(load), (service) =>
        service.extractAudioFromVideo(...args),
      ),
  };
}

function createKindleImportBridge(
  deps: ReturnType<typeof getImportBridgeDeps>,
): UIServices["kindleImportBridge"] {
  const load = async () => {
    const { KindleImportBridgeService } =
      await import("@/features/kindle-import/services/kindle-import-bridge-service");
    return new KindleImportBridgeService(deps);
  };
  return {
    // It answers at once, so it cannot wait for the service.
    canUseDirectExtensionRuntime: () =>
      deps.hasRuntimeId({ excludedIds: ["memex-mock-extension-id"] }),
    sendStartLoginCommand: (input) =>
      Effect.flatMap(loadService(load), (service) =>
        service.sendStartLoginCommand(input),
      ),
    sendForceSyncCommand: (input) =>
      Effect.flatMap(loadService(load), (service) =>
        service.sendForceSyncCommand(input),
      ),
  };
}

function createVoiceCapture(): UIServices["voiceCapture"] {
  let recorder: VoiceCaptureServiceInterface | undefined;
  let releaseCount = 0;
  // One recorder, because it holds the microphone from the start to the stop.
  const load = async () => {
    const { VoiceCaptureService } =
      await import("@/features/voice-input/services/voice-capture-service");
    return (recorder ??= new VoiceCaptureService());
  };
  return {
    hasMicrophoneAccess: () => navigator.mediaDevices?.getUserMedia != null,
    hasRecordingSupport: () => typeof MediaRecorder !== "undefined",
    start: (params) =>
      Effect.gen(function* () {
        const count = releaseCount;
        const service = yield* loadService(load);
        // A release before the load must not leave the microphone on.
        if (count !== releaseCount) {
          return yield* Effect.fail(
            new DOMException("Recording was canceled.", "AbortError"),
          );
        }
        yield* service.start(params);
      }),
    stop: () => Effect.flatMap(loadService(load), (service) => service.stop()),
    release: () => {
      releaseCount += 1;
      recorder?.release();
    },
  };
}
