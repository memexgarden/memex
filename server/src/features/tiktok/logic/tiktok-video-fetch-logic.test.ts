import { Effect } from "effect";
import { expect, it } from "vitest";
import { TestTiktokService } from "../../core/tests/test-tiktok-service";
import { loadTiktokFixture } from "../testing/fixtures";
import type { TiktokVideoFetchDeps } from "../types";
import { TiktokVideoFetchLogic } from "./tiktok-video-fetch-logic";

it("names the video in the charge for its transcript", async () => {
  const { rawPayload, videoId } = loadTiktokFixture();
  const charges: unknown[] = [];
  const logic = new TiktokVideoFetchLogic({
    services: {
      tiktok: new TestTiktokService({ postsById: { [videoId]: rawPayload } }),
    } as unknown as TiktokVideoFetchDeps["services"],
    transcribeMediaUrl: ({ billing }) => {
      charges.push(billing);
      return Effect.succeed({ text: "Spoken" });
    },
  });

  await Effect.runPromise(
    logic.getTiktokVideoCoreData(videoId, { billingUserId: "payer" }),
  );

  expect(charges).toEqual([
    {
      userId: "payer",
      action: "tiktok_video_transcription",
      details: { tiktokId: videoId },
    },
  ]);
});
