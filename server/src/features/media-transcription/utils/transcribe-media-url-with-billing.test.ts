import { Effect } from "effect";
import { expect, it } from "vitest";
import type { MediaTranscriptionDeps } from "../types";
import { transcribeMediaUrlWithBilling } from "./transcribe-media-url-with-billing";

it("charges for a transcript without storing the address of its media", async () => {
  const charges: { details?: Record<string, unknown> }[] = [];
  const deps = {
    storage: {},
    db: {},
    mediaTranscriptionTimingLogs: false,
    services: {
      mediaTranscription: {
        transcribeMediaUrl: () =>
          Effect.succeed({ segments: [{ start: 0, end: 2, text: "Spoken" }] }),
      },
    },
    mediaEnrichmentWorkflow: {
      prepareTranscriptionCharge: (charge: (typeof charges)[number]) => {
        charges.push(charge);
        return Effect.succeed({ complete: () => Effect.void });
      },
    },
  } as unknown as MediaTranscriptionDeps;

  await Effect.runPromise(
    transcribeMediaUrlWithBilling({
      deps,
      url: "https://media.example/private.mp4?signature=secret",
      billing: {
        userId: "payer",
        action: "media_transcription",
        details: { contentEntityId: "video-row" },
      },
    }),
  );

  expect(charges.map((charge) => charge.details)).toEqual([
    { contentEntityId: "video-row" },
  ]);
});
