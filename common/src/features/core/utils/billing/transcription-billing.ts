import { USAGE_MICROS_PER_CREDIT } from "@app/common/features/usage-pricing/types";
import type {
  TranscriptionProvider,
  TranscriptionQuality,
} from "@app/common/features/transcription/types";

export type TranscriptionBillingOptions = {
  centsPerHour: number;
  intervalSeconds: number;
};

export function getTranscriptionProviderForQuality(
  quality: TranscriptionQuality,
  options?: { speakerId?: boolean } | null,
): TranscriptionProvider {
  if (quality === "premium") {
    return "elevenlabs";
  }

  if (quality === "standard" || options?.speakerId === true) {
    return "xai";
  }

  return "groq";
}

export function getTranscriptionUsageMicrosPerHour(
  options: TranscriptionBillingOptions,
): number {
  return options.centsPerHour * USAGE_MICROS_PER_CREDIT;
}

export function getTranscriptionUsageMicrosForDurationSeconds(
  durationSeconds: number,
  options: TranscriptionBillingOptions,
): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 0;
  }

  const usageMicrosPerHour = getTranscriptionUsageMicrosPerHour(options);
  const interval = options.intervalSeconds;
  const billedBlocks = Math.ceil(durationSeconds / interval);

  // Divide only once, after multiplying, to match PostgreSQL's numeric ceil.
  const blocksPerHour = 3600 / interval;
  return Math.ceil((billedBlocks * usageMicrosPerHour) / blocksPerHour);
}
