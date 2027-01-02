import { Effect } from "effect";
import { expect, it } from "vitest";
import { enrichLinkedInVideoTranscripts } from "./linkedin-video-transcripts";

type Params = Parameters<typeof enrichLinkedInVideoTranscripts>[0];

it("names the post and the video in a charge, not their addresses", async () => {
  const charges: unknown[] = [];
  await Effect.runPromise(
    enrichLinkedInVideoTranscripts({
      backendSentry: {} as Params["backendSentry"],
      request: {
        userId: "payer",
        transcribeMedia: async ({ billing }: { billing?: unknown }) => {
          charges.push(billing);
          return null;
        },
      } as unknown as Params["request"],
      entityId: "post-row",
      media: [
        {
          type: "video",
          original_url: "https://dms.licdn.com/video.mp4",
          thumbnail: {
            type: "image",
            original_url: "https://media.licdn.com/cover.jpg",
          },
        },
      ],
    }),
  );

  expect(charges).toEqual([
    {
      userId: "payer",
      action: "linkedin_initial_transcription",
      details: { contentEntityId: "post-row", mediaIndex: 0 },
    },
  ]);
});
