import type { ComponentProps, ReactNode, RefObject } from "react";
import type { MemexEditorRef } from "@/features/editor/types";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import { useLogic } from "@/features/core/logic/use-logic";
import { ComposerActionGroup } from "@/features/core/ui/coss/composer";
import type { Button } from "@/features/core/ui/coss/button";
import type {
  EditorVoiceInputController,
  EditorVoiceInputLogicState,
} from "../types";
import { RecordingTrigger } from "./recording-trigger";
import { LazyVoiceRecordingLogic } from "./lazy-voice-recording-logic";
import { VoiceRecorderLoadLogic } from "./voice-recorder-load-logic";

type TriggerSize = ComponentProps<typeof Button>["size"];

const StartError = ({ message }: { message: string | null }) =>
  message && (
    <span role="alert" className="min-w-0 text-destructive-foreground text-xs">
      {message}
    </span>
  );

/** The microphone button of a chat composer, whose Logic owns the recording. */
export const EditorVoiceInputTrigger = ({
  logic,
  voiceInputLogic,
  size,
  tooltip,
}: {
  logic: EditorVoiceInputLogicState;
  voiceInputLogic: EditorVoiceInputController;
  size?: TriggerSize;
  tooltip?: string;
}) => {
  const { bgModules } = useUIContext();
  const { logic: loadLogic, state: load } = useLogic({
    LogicClass: VoiceRecorderLoadLogic,
    deps: { bgModules },
    inputs: { startRecording: voiceInputLogic.startRecording },
  });
  return (
    <>
      <StartError message={load.startError} />
      <RecordingTrigger
        disabled={logic.isDisabled}
        isLoading={load.startState === "running"}
        onIntent={loadLogic.preload}
        onStart={loadLogic.start}
        size={size}
        tooltip={tooltip}
      />
    </>
  );
};

function useNoteVoiceRecording(editorRef: RefObject<MemexEditorRef | null>) {
  const { services, bgModules, globalLogic } = useUIContext();
  const inputs: ConstructorParameters<
    typeof LazyVoiceRecordingLogic
  >[0]["initialInputs"] = {
    voiceCaptureService: services.voiceCapture,
    mediaTranscription: bgModules.mediaTranscription,
    browserFile: services.browserFile,
    editorRef,
    modelSelection: { kind: "auto" },
  };
  return useLogic({
    LogicClass: LazyVoiceRecordingLogic,
    deps: { globalReader: globalLogic.reader, bgModules },
    inputs,
  });
}

/** The recording button, or the recorder's footer while it is expanded. */
const NoteVoiceControl = ({
  logic,
  state,
  size,
  tooltip,
}: {
  logic: LazyVoiceRecordingLogic;
  state: Readonly<LazyVoiceRecordingLogic["state"]>;
  size?: TriggerSize;
  tooltip?: string;
}) => {
  const { recording, controller, footer: Footer } = state;
  return (
    <>
      <StartError message={state.startRecordingError} />
      {recording?.isExpanded && Footer && controller ? (
        <Footer logic={recording} voiceInputLogic={controller} />
      ) : (
        <RecordingTrigger
          disabled={recording?.isDisabled === true}
          isLoading={state.startRecordingState === "running"}
          onIntent={logic.preloadRecorder}
          onStart={logic.startRecording}
          size={size}
          tooltip={tooltip}
        />
      )}
    </>
  );
};

/**
 * The voice input of a note editor. The caller places the control: the
 * recording button, or the footer while the voice input is expanded.
 */
export const EditorVoiceInput = ({
  editorRef,
  triggerSize,
  triggerTooltip,
  children,
}: {
  editorRef: RefObject<MemexEditorRef | null>;
  triggerSize?: TriggerSize;
  triggerTooltip?: string;
  children: (voiceInput: {
    isExpanded: boolean;
    control: ReactNode;
  }) => ReactNode;
}) => {
  const { logic, state } = useNoteVoiceRecording(editorRef);
  return children({
    isExpanded: state.recording?.isExpanded === true,
    control: (
      <NoteVoiceControl
        logic={logic}
        state={state}
        size={triggerSize}
        tooltip={triggerTooltip}
      />
    ),
  });
};

export function AnnotationVoiceInput({
  editorRef,
  children,
}: {
  editorRef: RefObject<MemexEditorRef | null>;
  children: ReactNode;
}) {
  const { logic, state } = useNoteVoiceRecording(editorRef);
  const isExpanded = state.recording?.isExpanded === true;
  return (
    <>
      <ComposerActionGroup className={isExpanded ? "flex-1" : undefined}>
        <NoteVoiceControl
          logic={logic}
          state={state}
          size="sm"
          tooltip="Dictate annotation"
        />
      </ComposerActionGroup>
      {!isExpanded && children}
    </>
  );
}
