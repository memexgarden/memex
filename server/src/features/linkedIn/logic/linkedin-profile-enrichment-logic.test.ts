import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { createEnrichment } from "../../content-enrichment/logic/test-paid-enrichment";
import { createTestBackend } from "../../core/tests/api";
import { loadTiktokFixture } from "../../tiktok/testing/fixtures";
import { extractLinkedInPostSaveDataFromHtml } from "../handlers/get-linkedin-post-data";
import {
  LINKEDIN_DIMA_DURAH_POST_URL,
  loadLinkedInDimaDurahPostHtmlFixture,
} from "../testing/fixtures";
import {
  getLinkedInProfileAvatarAssetPath,
  getLinkedInProfileBannerAssetPath,
} from "../utils/image-assets";

const { avatarBytes } = loadTiktokFixture();
const { entity: post, profile: author } = extractLinkedInPostSaveDataFromHtml({
  url: LINKEDIN_DIMA_DURAH_POST_URL,
  html: loadLinkedInDimaDurahPostHtmlFixture(),
});
// No profile is recorded with a banner. The image of the post stands in.
const [avatarUrl, bannerUrl] = [author, post].map(
  (entity) => entity?.media?.[0]?.original_url,
);

/** A stored profile. The image server refuses the addresses in `refused`. */
async function saveProfile(refused: Set<unknown>) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const profile = await createEnrichment({
    backend,
    saved: {
      type: "linkedinProfile",
      isShared: true,
      metadata: {
        media: [
          { type: "avatar", original_url: avatarUrl },
          { type: "banner", original_url: bannerUrl },
        ],
      },
      services: {
        social: {
          fetchRemoteImageAsset: (url) =>
            refused.has(url)
              ? Effect.fail(new Error("gone"))
              : Effect.succeed({
                  bytes: avatarBytes,
                  contentType: "image/jpeg",
                }),
        },
      },
    },
    faults: {},
  });
  return {
    enrich: () =>
      profile.deps.contentEnrichmentWorkflow.enrichLinkedInProfileContent(
        { entity_id: profile.id },
        profile.deps,
      ),
    storedImages: async () => ({
      avatar: await profile.hasImage(
        getLinkedInProfileAvatarAssetPath(profile.id),
      ),
      banner: await profile.hasImage(
        getLinkedInProfileBannerAssetPath(profile.id),
      ),
    }),
  };
}

it("says that the images are missing when each upload fails", async () => {
  const { enrich, storedImages } = await saveProfile(
    new Set([avatarUrl, bannerUrl]),
  );
  const message =
    "Failed to store LinkedIn avatar: gone; Failed to store LinkedIn banner: gone";

  expect(await enrich()).toEqual({
    success: true,
    updated: false,
    message,
    recoverableError: { stage: "linkedin-profile-media-enrichment", message },
  });

  expect(await storedImages()).toEqual({ avatar: false, banner: false });
}, 60_000);

it("keeps the stored image when only the other upload fails", async () => {
  const refused = new Set([bannerUrl]);
  const { enrich, storedImages } = await saveProfile(refused);

  expect(await enrich()).toMatchObject({
    updated: true,
    recoverableError: { message: "Failed to store LinkedIn banner: gone" },
  });

  // The next run needs only the banner. After that, nothing is left to do.
  refused.clear();
  refused.add(avatarUrl);
  const second = await enrich();
  expect(second).toMatchObject({ updated: true });
  expect(second).not.toHaveProperty("recoverableError");
  expect(await enrich()).toEqual({
    success: true,
    updated: false,
    message: "No-op: linkedin profile media already enriched",
  });
  expect(await storedImages()).toEqual({ avatar: true, banner: true });
}, 60_000);
