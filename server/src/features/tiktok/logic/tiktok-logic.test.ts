import { randomInt } from "node:crypto";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import type { TiktokContentEntity } from "@app/common/features/page-interactions/types";
import {
  createEnrichment,
  type SavedContent,
} from "../../content-enrichment/logic/test-paid-enrichment";
import { createTestBackend } from "../../core/tests/api";
import { TestTiktokService } from "../../core/tests/test-tiktok-service";
import { settleEnrichment } from "../../social-content/utils/test-settle-enrichment";
import { loadTiktokFixture } from "../testing/fixtures";
import {
  getTiktokAvatarAssetPath,
  getTiktokMediaAssetPath,
} from "../utils/asset-paths";
import { TiktokSaveLogic } from "./tiktok-save-logic";

/** The recorded video, under an ID and an author that no other test uses. */
async function saveVideo(services: SavedContent["services"] = {}) {
  const { avatarBytes, mockedPayload } = loadTiktokFixture();
  const { itemStruct } = mockedPayload.itemInfo;
  itemStruct.id = String(randomInt(1e9, 1e12));
  itemStruct.author.uniqueId = `author_${itemStruct.id}`;
  const tiktok = { fetchPostDetail: async () => mockedPayload };
  const saved = await Effect.runPromise(
    new TiktokSaveLogic({
      tiktok: new TestTiktokService(tiktok),
    }).getTiktokVideoCoreData(itemStruct.id),
  );
  const { id: _id, type, external_id: externalId, ...metadata } = saved;

  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const item = await createEnrichment({
    backend,
    saved: {
      type,
      externalId,
      metadata,
      overrides: { tiktok },
      services: {
        social: {
          fetchRemoteImageAsset: () =>
            Effect.succeed({ bytes: avatarBytes, contentType: "image/jpeg" }),
        },
        ...services,
      },
    },
    faults: {},
  });
  const readVideo = async () => {
    const stored = (await item.readRow()).metadata as unknown;
    const { author: storedAuthor, media } = stored as TiktokContentEntity;
    const [entry] = media;
    return {
      author: storedAuthor,
      coverId: entry?.type === "video" ? entry.thumbnail?.asset_id : undefined,
    };
  };
  return {
    ...item,
    backend,
    avatarPath: getTiktokAvatarAssetPath(itemStruct.author.uniqueId),
    savedAuthor: metadata.author,
    readVideo,
    enrich: async () =>
      settleEnrichment(
        await item.deps.tiktokEnrichmentWorkflow.enrichTiktokContent(
          { entity_id: item.id, waitForEnrichment: true },
          item.deps.userId,
        ),
      ),
  };
}

it("publishes the avatar path of a stored avatar", async () => {
  const video = await saveVideo();

  const { required, background } = await video.enrich();

  // The avatar is not in storage yet when the caller gets the first answer.
  expect(required?.entity).not.toHaveProperty("author.avatarImg");
  expect(background).toMatchObject({ success: true, updated: true });
  expect(background).not.toHaveProperty("recoverableError");
  const { author, coverId } = await video.readVideo();
  expect(author).toEqual({ ...video.savedAuthor, avatarImg: video.avatarPath });
  expect(await video.hasImage(video.avatarPath)).toBe(true);
  expect(await video.hasImage(getTiktokMediaAssetPath(coverId!))).toBe(true);
}, 60_000);

it("reports a failed avatar and keeps the address of the source", async () => {
  const video = await saveVideo({
    social: {
      fetchRemoteImageAsset: () => Effect.fail(new Error("no avatar")),
    },
  });

  const { background } = await video.enrich();

  expect(background).toMatchObject({
    success: true,
    recoverableError: {
      stage: "tiktok-media-enrichment",
      message: "Failed to upload TikTok avatar: no avatar",
    },
  });
  const { author, coverId } = await video.readVideo();
  expect(author).toEqual(video.savedAuthor);
  expect(await video.hasImage(video.avatarPath)).toBe(false);
  expect(await video.hasImage(getTiktokMediaAssetPath(coverId!))).toBe(true);
  expect(video.reports()).toEqual(["async-enrichment:tiktok:upload-avatar"]);
}, 60_000);

it("gives an older cover without an ID the ID of its video", async () => {
  const video = await saveVideo();
  await video.enrich();
  expect((await video.readVideo()).coverId).not.toBe(video.id);
  await video.backend.db.query(
    `update public.content_entities
        set metadata = metadata #- '{media,0,thumbnail,asset_id}'
      where id = $1`,
    [video.id],
  );

  await video.enrich();

  expect(await video.readVideo()).toMatchObject({ coverId: video.id });
  expect(await video.hasImage(getTiktokMediaAssetPath(video.id))).toBe(true);
}, 60_000);
