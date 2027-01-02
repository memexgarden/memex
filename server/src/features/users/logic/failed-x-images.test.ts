/**
 * Images of an X profile that the image store refuses, on the isolated
 * backend. X and its image servers are test doubles.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { ObjectStorageService } from "@app/common/features/object-storage/services/object-storage-service";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { parseTwitterProfilePayload } from "../../social-content/utils/parse-twitter-profile-payload";
import { UsersService } from "../services/users-service";
import {
  getMemexUserAvatarAssetPath,
  getMemexUserBannerAssetPath,
} from "../utils/user-avatar-url";

/** The smallest PNG: one transparent pixel. */
const OWN_IMAGE =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const recorded = parseTwitterProfilePayload(
  JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        "../../twitter/testing/profile-andrewyang.json",
      ),
      "utf8",
    ),
  ),
);
const imageUrl = (type: string) =>
  recorded.media.find((entry) => entry.type === type)!.original_url!;

it("keeps the active avatar and banner when the images from X are not stored", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const user = await backend.createUser();
  const images = new ObjectStorageService({
    publicOrigin: backend.stack.baseUrl,
    serviceKey: backend.stack.serviceRoleKey,
    fetch,
  });
  const paths = [
    getMemexUserAvatarAssetPath(user.id),
    getMemexUserBannerAssetPath(user.id),
  ];
  const readImages = () =>
    Promise.all(
      paths.map(async (path) => {
        const { data, error } = await images.download({
          bucket: "images",
          path,
        });
        if (error) throw error;
        return Buffer.from(await data.arrayBuffer()).toString("base64");
      }),
    );
  for (const name of ["upload-user-avatar", "upload-user-banner"]) {
    const uploaded = await backend.callFunction(name, {
      as: user,
      body: { bytesBase64: OWN_IMAGE, mimeType: "image/png" },
    });
    expect(uploaded.status).toBe(200);
  }
  await backend.db.query(
    "update public.user_profiles set picture = $2 where id = $1",
    [user.id, `${backend.stack.baseUrl}/own-avatar`],
  );
  expect(await readImages()).toEqual([OWN_IMAGE, OWN_IMAGE]);

  const downloads: string[] = [];
  const logger = new MemoryLoggerService();
  const { usersWorkflow } = setupDatabaseDeps({
    services: {
      ...createTestBackendServices({
        overrides: {
          twitter: {
            // One X user belongs to one account.
            fetchPublicXUserProfileByUsername: async () => ({
              id: user.id,
              name: recorded.author_name,
              username: recorded.author_handle,
              description: recorded.description,
              profileImageUrl: imageUrl("avatar"),
              profileBannerUrl: imageUrl("banner"),
            }),
          },
        },
      }),
      logger,
      users: new UsersService({
        // The store refuses bytes that are not an image.
        fetch: async (url) => {
          downloads.push(String(url));
          return new Response("Over capacity", {
            headers: { "content-type": "image/png" },
          });
        },
      }),
    },
  });

  await runBoundaryEffect(
    usersWorkflow.xProfileSetup.apply({
      userId: user.id,
      twitterHandle: recorded.author_handle,
    }),
  );

  expect(downloads).toHaveLength(2);
  expect(
    logger.entries
      .filter(({ level }) => level === "error")
      .map(({ message }) => message),
  ).toEqual([
    "Failed to store X profile image as user avatar",
    "Failed to store X profile banner as user banner",
  ]);
  expect(await readImages()).toEqual([OWN_IMAGE, OWN_IMAGE]);
  const { rows } = await backend.db.query(
    `select account.picture, account.twitter_user_id, profile.bio
       from public.user_profiles account
       join public.user_public_profiles profile on profile.user_id = account.id
      where account.id = $1`,
    [user.id],
  );
  expect(rows).toEqual([
    {
      picture: `${backend.stack.baseUrl}/own-avatar`,
      twitter_user_id: user.id,
      bio: recorded.description,
    },
  ]);
});
