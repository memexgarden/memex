import type { Effect } from "effect";
import type {
  TranscriptionQuality,
  ElevenLabsCredentialStatus,
} from "@app/common/features/transcription/types";

export type ManageElevenLabsKeyInput =
  { action: "get" } | { action: "save"; apiKey: string } | { action: "remove" };

export interface ManageElevenLabsKeyOutput {
  credential: ElevenLabsCredentialStatus;
}

/** The price of a finished transcript, for a caller that debits it later. */
export interface TranscriptDebit {
  userId: string;
  usageMicros: number;
  priceVersion: string;
}

interface TranscriptionCompletion {
  transcribedDurationSeconds?: number | null;
}

export type TranscriptionCharge = {
  // Set when premium transcription runs on the user's own ElevenLabs key.
  elevenLabsApiKey?: string;
  // Call once the transcript exists. Charges the longer of the duration
  // known up front and the duration that was actually transcribed.
  complete(completion?: TranscriptionCompletion): Effect.Effect<void, unknown>;
  // The same charge for a caller that debits it with its own write. Null when
  // there is nothing to pay.
  getDebit(completion?: TranscriptionCompletion): TranscriptDebit | null;
};

export interface PrepareTranscriptionChargeInput {
  transcriptionQuality: TranscriptionQuality;
  speakerId?: boolean;
  userId: string | null;
  durationSeconds: number | null | undefined;
  action: string;
  details?: Record<string, unknown>;
}

export interface TranscriptionWorkflow {
  prepareTranscriptionCharge(
    input: PrepareTranscriptionChargeInput,
  ): Effect.Effect<TranscriptionCharge, unknown>;
  manageElevenLabsKey(
    userId: string,
    input: ManageElevenLabsKeyInput,
  ): Promise<ManageElevenLabsKeyOutput>;
}
