import { Button } from "@/features/core/ui/coss/button";
import { MessagePanel } from "@/features/core/ui/components/message-panel";
import {
  Alert,
  AlertTitle,
  AlertDescription,
  AlertAction,
} from "@/features/core/ui/coss/alert";
import {
  AudioLinesIcon,
  CoinsIcon,
  TriangleAlertIcon,
} from "@/features/icons/ui";
import type { TaskState } from "@app/common/features/core/logic/logic";
import { getAudioTranscriptionCostLabel } from "../utils/transcription-labels";

export function TranscriptionOffer({
  duration,
  rates,
  selfHosted,
  loadState,
  retry,
  loading,
  error,
  onGenerate,
}: {
  duration: number | undefined;
  rates?: Parameters<typeof getAudioTranscriptionCostLabel>[1];
  selfHosted?: boolean;
  loadState: TaskState;
  retry: () => void;
  loading: boolean;
  error: string | null;
  onGenerate: () => void;
}) {
  if (rates && loadState !== "success") {
    return (
      <>
        {loadState === "error" && (
          <Alert variant="error">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertTitle>Couldn’t refresh the transcription price</AlertTitle>
            <AlertDescription>
              Showing the last available quote.
            </AlertDescription>
            <AlertAction>
              <Button size="sm" variant="outline" onClick={retry}>
                Try again
              </Button>
            </AlertAction>
          </Alert>
        )}
        <MessagePanel
          size="compact"
          icon={<AudioLinesIcon className="shrink-0" />}
          title="No transcript"
          subtitle={
            <>
              Last transcription price{" "}
              <CoinsIcon className="inline size-4" aria-hidden="true" />{" "}
              {getAudioTranscriptionCostLabel(duration, rates, selfHosted)}
            </>
          }
        />
      </>
    );
  }
  if (!rates) {
    const failed = loadState === "error" || loadState === "success";
    return (
      <MessagePanel
        size="compact"
        icon={<AudioLinesIcon className="shrink-0" />}
        title="No transcript"
        subtitle={
          failed
            ? "Transcription price unavailable."
            : "Checking transcription price…"
        }
        primaryAction={
          failed ? { label: "Try again", onClick: retry } : undefined
        }
      />
    );
  }
  return (
    <MessagePanel
      size="compact"
      icon={<AudioLinesIcon className="shrink-0" />}
      title="No transcript"
      subtitle="This video has no transcript. Generate from audio."
      primaryAction={{
        label: (
          <>
            Generate Transcript
            <CoinsIcon aria-hidden="true" />
            {getAudioTranscriptionCostLabel(duration, rates, selfHosted)}
          </>
        ),
        loading,
        onClick: onGenerate,
      }}
    >
      {error != null ? (
        <Alert variant={"error"}>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </MessagePanel>
  );
}
