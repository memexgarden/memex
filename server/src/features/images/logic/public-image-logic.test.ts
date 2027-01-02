/** Who can open a stored image. Storage, database and object store are real. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { CryptoService } from "@app/common/features/core/services/crypto-service";
import { hashSecretToken } from "@app/common/features/core/utils/secret-token";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import { expect, it, onTestFinished } from "vitest";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";
import { createTestBackendServices } from "../../core/tests/test-services";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { SharingStorage } from "../../sharing/storage/sharing-storage";
import { ImagesStorage } from "../storage/images-storage";
import { PublicImageLogic } from "./public-image-logic";

const image = readFileSync(
  new URL(
    "../../tiktok/testing/post-detail-7603570874620382478.avatar-medium.jpg",
    import.meta.url,
  ),
);

async function setUp() {
  const database = await openIsolatedDatabase();
  onTestFinished(() => database.close());
  const { db, objects, query } = database;
  // The storage gateway makes this bucket at its start.
  await query(
    "insert into storage.buckets (id, name, public) values ($1, $1, false)",
    ["images"],
  );
  const owner = await database.createUser();
  const guest = await database.createUser();
  const images = new ImagesStorage({ db, ...objects });

  return {
    owner,
    guest,
    /** An uploaded file of the owner, behind a share link. */
    share: async (options: { type?: string; accessMode?: string } = {}) => {
      const contentId = randomUUID();
      const token = randomUUID();
      await query(
        `insert into public.content_entities (id, type, user_id, metadata)
         values ($1, $2, $3, '{}')`,
        [contentId, options.type ?? "image", owner],
      );
      await query(
        `insert into public.user_content_entities (user_id, content_id)
         values ($1, $2)`,
        [owner, contentId],
      );
      await images.uploadImageAsset({
        storagePath: `images/${owner}/${contentId}`,
        bytes: image,
        contentType: "image/jpeg",
      });
      await query(
        `insert into public.shared_resources
           (id, owner_user_id, resource_type, resource_id, access_mode,
            public_token, public_token_hash, metadata)
         values ($1, $2, 'library_entry', $3, $4, $5, $6, '{}')`,
        [
          randomUUID(),
          owner,
          contentId,
          options.accessMode ?? "public_link",
          token,
          await hashSecretToken(new CryptoService(globalThis.crypto), token),
        ],
      );
      return { contentId, token };
    },
    open: (path: string, userId: string | null = null) =>
      runBoundaryEffect(
        new PublicImageLogic({
          request: new Request(`http://127.0.0.1/public-image/${path}`),
          userId,
          storage: {
            images,
            pageInteractions: new PageInteractionsStorage({ storage: db }),
            sharing: new SharingStorage({ db }),
          },
          services: createTestBackendServices({ db }),
        }).execute(),
      ),
  };
}

it("opens a shared image without an account and keeps it out of caches", async () => {
  const { open, share } = await setUp();
  const { token } = await share();
  const response = await open(`image/${token}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(image);
});

it("refuses a link that is unknown, only for invited people or not of an image", async () => {
  const { open, share } = await setUp();
  const invited = await share({ accessMode: "granted" });
  const page = await share({ type: "web" });
  for (const token of ["unknown", invited.token, page.token]) {
    expect((await open(`image/${token}`)).status).toBe(404);
  }
});

it("opens an uploaded image by its address only for its owner", async () => {
  const { guest, open, owner, share } = await setUp();
  const { contentId } = await share();
  const path = `images/${owner}/${contentId}`;
  expect((await open(path, owner)).status).toBe(200);
  expect((await open(path, guest)).status).toBe(404);
  expect((await open(path)).status).toBe(404);
});
