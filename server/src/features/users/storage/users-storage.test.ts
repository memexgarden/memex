import { Effect } from "effect";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { openObjectStorage } from "../../core/live/object-storage";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { loadTiktokFixture } from "../../tiktok/testing/fixtures";
import { UsersStorage } from "./users-storage";

const { avatarBytes, originCoverBytes } = loadTiktokFixture();

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
});

afterAll(() => backend.close());

function openImages(publicOrigin = backend.stack.baseUrl) {
  const { objectStorage } = openObjectStorage({
    publicOrigin,
    serviceKey: backend.stack.serviceRoleKey,
    fetch,
  });
  const users = new UsersStorage({
    downloadObject: (params) => objectStorage.download(params),
    uploadObject: (params) => objectStorage.upload(params),
  });
  return { objectStorage, users };
}

/** Paths of a new account. Their images are gone after the test. */
async function createPaths() {
  const { id } = await backend.createUser({ initialize: false });
  const avatar = `images/avatars/memex/${id}/avatar`;
  const paths = [avatar, `${avatar}_1`, `${avatar}_2`] as const;
  onTestFinished(async () => {
    await openImages().objectStorage.remove({
      bucket: "images",
      paths: [...paths],
    });
  });
  return paths;
}

describe("UsersStorage user images", () => {
  it("uploads, replaces, finds and copies an image", async () => {
    const { objectStorage, users } = openImages();
    const [from, to, missing] = await createPaths();
    const upload = (bytes: Uint8Array) =>
      Effect.runPromise(
        users.uploadUserImageAsset({
          path: from,
          bytes,
          contentType: "image/jpeg",
        }),
      );

    await upload(originCoverBytes);
    await upload(avatarBytes);
    await Effect.runPromise(users.copyUserImageAsset(from, to));

    for (const path of [from, to]) {
      const { data } = await objectStorage.download({ bucket: "images", path });
      expect(data?.type).toBe("image/jpeg");
      expect(Buffer.from(await data!.arrayBuffer())).toEqual(avatarBytes);
    }
    expect(await Effect.runPromise(users.hasUserImageAsset(to))).toBe(true);
    expect(await Effect.runPromise(users.hasUserImageAsset(missing))).toBe(
      false,
    );
  });

  it("throws the errors of the object store, except a missing image", async () => {
    const [from, to] = await createPaths();

    // Nothing listens on this port.
    const offline = openImages("http://127.0.0.1:1");
    await expect(
      Effect.runPromise(offline.users.hasUserImageAsset(from)),
    ).rejects.toThrow("fetch failed");
    await expect(
      Effect.runPromise(openImages().users.copyUserImageAsset(from, to)),
    ).rejects.toMatchObject({ code: "NoSuchKey" });
  });
});
