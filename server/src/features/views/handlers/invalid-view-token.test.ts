import { beforeAll, expect, it } from "vitest";
import { CryptoService } from "@app/common/features/core/services/crypto-service";
import type { CreateViewOutput } from "@app/common/features/views/types";
import { hashSecretToken } from "@app/common/features/core/utils/secret-token";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { createSharingCaller } from "../../sharing/handlers/test-sharing-caller";
import {
  createView,
  createViewOptions,
  deleteView,
  deleteViewOptions,
  getView,
  getViewOptions,
} from "./index";

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  return () => backend.close();
});

/** Stores a share with its own token, and returns the token. */
async function createShare(
  type: "library_entry" | "view",
  accessMode: "public_link" | "granted",
) {
  const owner = await backend.createUser();
  const caller = createSharingCaller({ backend, userId: owner.id });
  const token = crypto.randomUUID();
  const addView = async () => {
    const { view } = (await caller.call(
      createView,
      {
        title: "Web pages",
        scope: {
          version: 1,
          expression: { type: "contentType", contentType: "web" },
        },
      },
      createViewOptions,
    )) as CreateViewOutput;
    return view.id;
  };
  const addPage = async () => {
    const id = crypto.randomUUID();
    await backend.db.query(
      `insert into public.content_entities (id, type, user_id, metadata)
       values ($1, 'web', $2, '{}')`,
      [id, owner.id],
    );
    return id;
  };
  const sharedId = await (type === "view" ? addView() : addPage());
  await backend.db.query(
    `insert into public.shared_resources
       (owner_user_id, resource_type, resource_id, view_id, access_mode,
        public_token, public_token_hash, metadata)
     values ($1, $2, $3, $4, $5, $6, $7, '{}')`,
    [
      owner.id,
      type,
      type === "view" ? null : sharedId,
      type === "view" ? sharedId : null,
      accessMode,
      token,
      await hashSecretToken(new CryptoService(globalThis.crypto), token),
    ],
  );
  const removeView = () =>
    caller.call(deleteView, { viewId: sharedId }, deleteViewOptions);
  return { token, sharedId, removeView };
}

const open = (token: string) =>
  createSharingCaller({ backend, userId: null }).call(
    getView,
    { token },
    getViewOptions,
  );

const INVALID = { httpStatus: 404, errorCode: "invalid_view_token" };

it("opens a public view with its own token only, until the view is deleted", async () => {
  const { token, sharedId, removeView } = await createShare(
    "view",
    "public_link",
  );

  expect(await open(token)).toMatchObject({ view: { id: sharedId } });
  await expect(open(crypto.randomUUID())).rejects.toMatchObject(INVALID);

  await removeView();
  await expect(open(token)).rejects.toMatchObject(INVALID);
});

it.each([
  ["a shared page", "library_entry", "public_link"],
  ["a private view", "view", "granted"],
] as const)(
  "says that a token of %s opens no view",
  async (_name, type, accessMode) => {
    const { token } = await createShare(type, accessMode);
    await expect(open(token)).rejects.toMatchObject(INVALID);
  },
);
