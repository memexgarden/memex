/** Which shares answer a request for the source of a PDF. */
import { beforeAll, expect, it } from "vitest";
import { CryptoService } from "@app/common/features/core/services/crypto-service";
import type { CreateViewOutput } from "@app/common/features/views/types";
import { hashSecretToken } from "@app/common/features/core/utils/secret-token";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { createSharingCaller } from "../../sharing/handlers/test-sharing-caller";
import { createView, createViewOptions } from "../../views/handlers/index";
import {
  getPdfViewerSource,
  getPdfViewerSourceOptions,
} from "./get-pdf-viewer-source";

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  return () => backend.close();
});

/** A shared view or search of an owner who has one PDF. */
async function createShare(
  type: "view" | "search_scope",
  accessMode: "granted" | "public_link",
) {
  const owner = await backend.createUser();
  const guest = await backend.createUser();
  const pdfId = crypto.randomUUID();
  await backend.db.query(
    `insert into public.content_entities (id, type, user_id, metadata)
     values ($1, 'pdf', $2, '{}')`,
    [pdfId, owner.id],
  );
  let viewId: string | null = null;
  if (type === "view") {
    const { view } = (await createSharingCaller({
      backend,
      userId: owner.id,
    }).call(
      createView,
      {
        title: "Papers",
        scope: {
          version: 1,
          expression: { type: "contentType", contentType: "pdf" },
        },
      },
      createViewOptions,
    )) as CreateViewOutput;
    viewId = view.id;
  }
  const sharedResourceId = crypto.randomUUID();
  const publicToken = crypto.randomUUID();
  await backend.db.query(
    `insert into public.shared_resources
       (id, owner_user_id, resource_type, view_id, access_mode,
        public_token, public_token_hash, metadata)
     values ($1, $2, $3, $4, $5, $6, $7, '{}')`,
    [
      sharedResourceId,
      owner.id,
      type,
      viewId,
      accessMode,
      publicToken,
      await hashSecretToken(new CryptoService(globalThis.crypto), publicToken),
    ],
  );
  const readAs = (
    userId: string | null,
    share: { publicToken?: string; sharedResourceId?: string },
  ) =>
    createSharingCaller({ backend, userId }).call(
      getPdfViewerSource,
      { contentId: pdfId, ...share },
      getPdfViewerSourceOptions,
    );
  return { owner, guest, sharedResourceId, publicToken, readAs };
}

const NO_SOURCE = { sourceUrl: null };
const REFUSAL = "Shared library entry not found";

it("has no source for a public link of a search", async () => {
  const { publicToken, readAs } = await createShare(
    "search_scope",
    "public_link",
  );
  expect(await readAs(null, { publicToken })).toEqual(NO_SOURCE);
});

it("has no source for a public view, also for a visitor", async () => {
  const { sharedResourceId, readAs } = await createShare("view", "public_link");
  expect(await readAs(null, { sharedResourceId })).toEqual(NO_SOURCE);
});

it("has no source for a private view, and refuses who has no grant", async () => {
  const { owner, guest, sharedResourceId, readAs } = await createShare(
    "view",
    "granted",
  );
  const share = { sharedResourceId };
  expect(await readAs(owner.id, share)).toEqual(NO_SOURCE);
  await expect(readAs(guest.id, share)).rejects.toThrow(REFUSAL);

  await backend.db.query(
    `insert into public.shared_resource_grants
       (shared_resource_id, grantee_user_id, role) values ($1, $2, 'viewer')`,
    [sharedResourceId, guest.id],
  );
  expect(await readAs(guest.id, share)).toEqual(NO_SOURCE);

  await backend.db.query(
    `update public.shared_resource_grants set revoked_at = now()
      where shared_resource_id = $1`,
    [sharedResourceId],
  );
  await expect(readAs(guest.id, share)).rejects.toThrow(REFUSAL);
});

it("gives the same refusal for a share that does not exist", async () => {
  const { guest, readAs } = await createShare("view", "granted");
  await expect(
    readAs(guest.id, { sharedResourceId: crypto.randomUUID() }),
  ).rejects.toThrow(REFUSAL);
});
