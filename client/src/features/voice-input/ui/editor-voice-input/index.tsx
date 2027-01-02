import { useSyncExternalStore } from "react";
import {
  subscribeToBrowserDeviceInfo,
  getBrowserDeviceInfoSnapshot,
  getDefaultBrowserDeviceInfo,
} from "@/features/core/ui/browser-device-info";
import { Alert } from "@/features/core/ui/coss/alert";
import { Spinner } from "@/features/core/ui/coss/spinner";
import { Button } from "@/features/core/ui/coss/button";
import { cn } from "@/features/core/ui/coss/lib/utils";
import type {
  EditorVoiceInputController,
  EditorVoiceInputLogicState,
} from "../../types";
import { LazyTooltip } from "@/features/core/ui/components/lazy-tooltip";
import {
  ArrowRightIcon,
  PencilIcon,
  SquareIcon,
  XIcon,
} from "@/features/icons/ui";

export { EditorVoiceInputPlugin } from "./editor-voice-input-plugin";
function formatVoiceRecordingDuration(durationMs: number): string {
  const durationSeconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(durationSeconds / 60);
  const seconds = durationSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}
export const EditorVoiceInputFooter = ({
  logic,
  voiceInputLogic,
  allowSend = false,
}: {
  logic: EditorVoiceInputLogicState;
  voiceInputLogic: EditorVoiceInputController;
  allowSend?: boolean;
}) => {
  const tooltipDeviceInfo = useSyncExternalStore(
    subscribeToBrowserDeviceInfo,
    getBrowserDeviceInfoSnapshot,
    getDefaultBrowserDeviceInfo,
  );

  if (logic.isRecording) {
    return (
      <div
        className={cn("flex items-center gap-1 w-full min-w-0", undefined)}
        style={undefined}
      >
        <>
          <span
            aria-label={`Recording for ${formatVoiceRecordingDuration(logic.durationMs)}`}
            className={cn(
              "flex-none min-w-8 text-muted-foreground text-xs tabular-nums",
              undefined,
            )}
            style={undefined}
          >
            <>{formatVoiceRecordingDuration(logic.durationMs)}</>
          </span>
          <div
            aria-label={"Recording audio waveform"}
            className={cn(
              "relative flex-1 min-w-0 h-8 overflow-hidden",
              undefined,
            )}
            style={undefined}
          >
            <>
              <span
                className={cn(
                  "absolute inset-y-0 right-0 flex items-center w-max gap-1",
                  undefined,
                )}
                style={undefined}
              >
                <>
                  {(logic.samples.length
                    ? logic.samples
                    : [0.16, 0.28, 0.16]
                  ).map((sample, index) => (
                    <span
                      key={index}
                      className={cn(
                        "grow-0 shrink-0 basis-1 min-h-1 bg-primary",
                        undefined,
                      )}
                      style={{
                        height: Math.max(16, sample * 100) + "%",
                      }}
                    />
                  ))}
                </>
              </span>
            </>
          </div>
          <LazyTooltip
            delay={0}
            closeDelay={0}
            render={
              <Button
                variant="ghost"
                onClick={() => void voiceInputLogic.stopRecording("stop")}
                aria-label={"Stop recording and transcribe"}
                size={"sm"}
              >
                <SquareIcon className="shrink-0" fill="currentColor" />
              </Button>
            }
            disabled={!tooltipDeviceInfo.shouldUseHoverInteractions}
            disableHoverablePopup
            placement={"top"}
            offset={4}
            content={"Stop recording and transcribe"}
          />
          <LazyTooltip
            delay={0}
            closeDelay={0}
            render={
              <Button
                variant="ghost"
                onClick={() => void voiceInputLogic.stopRecording("rewrite")}
                aria-label={"Transcribe and clean up"}
                size={"sm"}
              >
                <PencilIcon className="shrink-0" />
              </Button>
            }
            disabled={!tooltipDeviceInfo.shouldUseHoverInteractions}
            disableHoverablePopup
            placement={"top"}
            offset={4}
            content={"Transcribe and clean up"}
          />
          {allowSend ? (
            <LazyTooltip
              delay={0}
              closeDelay={0}
              render={
                <Button
                  variant="default"
                  onClick={() => void voiceInputLogic.stopRecording("send")}
                  aria-label={"Transcribe and send"}
                  size={"sm"}
                >
                  <ArrowRightIcon className="shrink-0" />
                </Button>
              }
              disabled={!tooltipDeviceInfo.shouldUseHoverInteractions}
              disableHoverablePopup
              placement={"top"}
              offset={4}
              content={"Transcribe and send"}
            />
          ) : null}
        </>
      </div>
    );
  }
  if (logic.processingStage != null) {
    return (
      <Alert
        className={cn("flex items-center w-full min-w-0 min-h-8", undefined)}
        style={undefined}
        role={"status"}
      >
        <>
          <Spinner role={"status"} aria-label={"Loading"} />
          <span className="flex-1 min-w-0">
            {logic.processingStage === "transcribing"
              ? "Transcribing audio…"
              : "Transcribing and cleaning up…"}
          </span>
        </>
      </Alert>
    );
  }
  if (logic.error != null) {
    return (
      <Alert
        className={cn("flex items-center w-full min-w-0 min-h-8", undefined)}
        style={undefined}
        variant={"error"}
        role={"alert"}
      >
        <>
          <span className="flex-1 min-w-0">{logic.error}</span>
          <Button
            variant="ghost"
            onClick={voiceInputLogic.dismissError}
            aria-label={"Dismiss voice error"}
            size={"xs"}
          >
            <XIcon className="shrink-0" />
          </Button>
        </>
      </Alert>
    );
  }
  return null;
};
