import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import type { MediaTranscription } from "@app/common/features/media-transcription/types";
import { getTranscriptionUsageMicrosForDurationSeconds } from "@app/common/features/core/utils/billing/transcription-billing";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { attemptSync, DATABASE_RETRY } from "../../core/utils/attempt";
import {
  EntitlementsUnavailableError,
  SaveInsufficientCreditsError,
  type EntitlementsStorageInterface,
  type ReadPriceCatalog,
} from "../../entitlements/types";
import type { TranscribeMediaInput, TranscriptionsWorkflow } from "../types";

// Longest stated duration accepted for one request. Larger finite values would
// overflow the charge and the provider's millisecond limit.
const MAX_TRANSCRIBE_MEDIA_DURATION_SECONDS = 24 * 60 * 60;

interface TranscriptionsLogicProps {
  selfHosted: boolean;
  readCatalog: ReadPriceCatalog;
  reservations: Pick<
    EntitlementsStorageInterface,
    "reserveUsage" | "releaseUsageReservation" | "storeReservedTranscription"
  >;
  services: Pick<
    FunctionHandlerDeps["services"],
    "assemblyAI" | "backendSentry" | "logger" | "workOwnership"
  >;
  getServerTimestamp: FunctionHandlerDeps["getServerTimestamp"];
  clearUserCache: (userId: string) => void;
}

/** Checks a request before any credits are held for it. */
function readOrder(
  payload: TranscribeMediaInput,
  userId: string | null,
  centsPerHour: number,
  intervalSeconds: number,
) {
  const { audioUrl, audioBase64, metadata } = payload;
  if (!audioUrl && !audioBase64)
    throw new Error("audioUrl or audioBase64 is required");
  if (!userId) throw new Error("User must be authenticated");
  const maxDurationSeconds = metadata?.duration;
  if (
    typeof maxDurationSeconds !== "number" ||
    !Number.isFinite(maxDurationSeconds) ||
    maxDurationSeconds <= 0
  )
    throw new Error("metadata.duration is required");
  if (maxDurationSeconds > MAX_TRANSCRIBE_MEDIA_DURATION_SECONDS)
    throw new Error(
      `metadata.duration must be at most ${MAX_TRANSCRIBE_MEDIA_DURATION_SECONDS} seconds`,
    );
  const usageMicros = getTranscriptionUsageMicrosForDurationSeconds(
    maxDurationSeconds,
    { centsPerHour, intervalSeconds },
  );
  // The debit treats an unusable amount as free, so it has to be a real
  // positive amount before it gets there.
  if (!Number.isSafeInteger(usageMicros) || usageMicros <= 0)
    throw new Error("Transcription charge could not be calculated");
  if (audioUrl && !/^https?:$/.test(URL.parse(audioUrl)?.protocol ?? ""))
    throw new Error("Invalid audioUrl format");
  return {
    userId,
    maxDurationSeconds,
    usageMicros,
    audioUrl,
    audioBase64,
  };
}

export class TranscriptionsLogic
  extends Logic<TranscriptionsLogicProps, Record<string, never>>
  implements TranscriptionsWorkflow
{
  constructor(deps: TranscriptionsLogicProps) {
    super({ deps, initialState: {} });
  }

  /** A stop waits for a paid transcription, so that its text is not lost. */
  transcribeMedia(
    payload: TranscribeMediaInput,
    userId: string | null,
  ): Effect.Effect<MediaTranscription, unknown> {
    const { reservations, services } = this.deps;
    return Effect.gen({ self: this }, function* () {
      const { rates, version } = yield* this.deps.readCatalog(
        userId ?? undefined,
      );
      const centsPerHour =
        rates.transcriptionCentsPerHour[
          this.deps.selfHosted ? "selfHosted" : "hosted"
        ];
      const order = yield* attemptSync(() =>
        readOrder(payload, userId, centsPerHour, rates.transcriptionSeconds),
      );
      const limit = { maxDurationSeconds: order.maxDurationSeconds };
      const id = generateUUID();
      const transcribe = Effect.gen({ self: this }, function* () {
        const result = yield* order.audioUrl
          ? services.assemblyAI.transcribeAudioFile(order.audioUrl, limit)
          : services.assemblyAI.transcribeAudioBuffer(
              Buffer.from(order.audioBase64!, "base64"),
              limit,
            );
        if (!result) {
          return yield* Effect.fail(
            new Error("Transcription failed: No result returned"),
          );
        }
        const now = this.deps.getServerTimestamp();
        const transcription = {
          id,
          created_at: now,
          updated_at: now,
          transcript: result.transcript,
          transcriptText: result.transcriptText,
          metadata: payload.metadata!,
          identifiers: payload.identifiers || [],
        };
        const reason = yield* reservations
          .storeReservedTranscription({
            transcription,
            userId: order.userId,
            usageMicros: order.usageMicros,
            priceVersion: version,
          })
          .pipe(Effect.retry(DATABASE_RETRY));
        if (reason === "released") {
          return yield* Effect.fail(
            new Error("The held credits were released"),
          );
        }
        this.deps.clearUserCache(order.userId);
        if (reason.startsWith("missing_")) {
          services.backendSentry.captureException(
            new Error(`Transcription stored without a debit: ${reason}`),
            {
              context: "transcription-charge",
              extras: { userId: order.userId },
            },
          );
        }
        return transcription;
      });
      // The price of the stated duration is held before the provider is called,
      // and the provider stops transcribing there. Concurrent requests can't
      // spend past the balance, and a failure costs nothing.
      const work = this.reserve({
        reservationId: id,
        userId: order.userId,
        usageMicros: order.usageMicros,
      }).pipe(
        Effect.andThen(
          transcribe.pipe(
            Effect.catch((error) => {
              services.logger.error("Video transcription failed", { error });
              return Effect.fail(
                new Error(
                  `Transcription failed: ${error instanceof Error ? error.message : "Unknown error"}`,
                ),
              );
            }),
          ),
        ),
        // Also after a failed reservation, whose answer can be lost.
        Effect.onError(() => this.release(id)),
      );
      // The credits stay held until a balance check finds that this lock is gone
      // (private.held_usage_micros).
      return yield* services.workOwnership.hold(
        `usage-reservation:${id}`,
        work,
      );
    }).pipe(Effect.uninterruptible);
  }

  private reserve(
    params: Parameters<
      Pick<EntitlementsStorageInterface, "reserveUsage">["reserveUsage"]
    >[0],
  ): Effect.Effect<void, unknown> {
    return this.deps.reservations.reserveUsage(params).pipe(
      Effect.retry(DATABASE_RETRY),
      Effect.flatMap((reason) => {
        if (reason === "ok") return Effect.void;
        this.deps.services.logger.warn("Credits were not held", { reason });
        return Effect.fail(
          reason === "insufficient_usage_balance"
            ? new SaveInsufficientCreditsError()
            : new EntitlementsUnavailableError(),
        );
      }),
    );
  }

  /** The end of the lock also frees credits that this could not release. */
  private release(id: string): Effect.Effect<void> {
    return this.deps.reservations.releaseUsageReservation(id).pipe(
      Effect.retry(DATABASE_RETRY),
      Effect.catch((error) =>
        Effect.sync(() =>
          this.deps.services.logger.error("Could not release held credits", {
            error,
          }),
        ),
      ),
    );
  }
}
