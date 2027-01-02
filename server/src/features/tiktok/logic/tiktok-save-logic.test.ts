import { Effect } from "effect";
import { expect, it } from "vitest";
import { TestTiktokService } from "../../core/tests/test-tiktok-service";
import { loadTiktokFixture } from "../testing/fixtures";
import { TiktokSaveLogic } from "./tiktok-save-logic";

it("fails with an error that the save can handle when TikTok gives no playable video URL", async () => {
  const tiktok = new TestTiktokService({
    postsById: {
      "1": {
        itemInfo: {
          itemStruct: {
            video: { originCover: "https://example.com/cover.jpg" },
          },
        },
      },
    },
  });

  const handled = await Effect.runPromise(
    new TiktokSaveLogic({ tiktok })
      .getTiktokVideoCoreData("1")
      .pipe(Effect.catch((error) => Effect.succeed(error))),
  );

  expect(handled).toEqual(
    new Error("TikTok API response missing playable video URL"),
  );
});

it("gives the cover of a first save the ID that its upload needs", async () => {
  const { rawPayload, videoId } = loadTiktokFixture();
  const logic = new TiktokSaveLogic({
    tiktok: new TestTiktokService({ postsById: { [videoId]: rawPayload } }),
  });

  const saved = await Effect.runPromise(logic.getTiktokVideoCoreData(videoId));
  expect(saved.media).toMatchObject([{ thumbnail: { asset_id: saved.id } }]);

  const [video] = saved.media;
  const savedAgain = await Effect.runPromise(
    logic.getTiktokVideoCoreData(videoId, {
      existingEntity: {
        media: [
          {
            ...video,
            type: "video",
            thumbnail: { type: "image", asset_id: "older-cover" },
          },
        ],
      },
    }),
  );
  expect(savedAgain.media).toMatchObject([
    { thumbnail: { asset_id: "older-cover" } },
  ]);
});
