import { beforeAll, expect, it } from "vitest";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { createSharingCaller } from "../../sharing/handlers/test-sharing-caller";
import { isOpenThroughShare } from "./save-target-access";

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  return () => backend.close();
});

/** A shared chat that quotes one of the two PDFs of its owner. */
async function createSharedChat() {
  const owner = await backend.createUser();
  const reader = await backend.createUser();
  const addItem = async (type: string) => {
    const id = crypto.randomUUID();
    await backend.db.query(
      `insert into public.content_entities (id, type, user_id, metadata)
       values ($1, $2, $3, '{}')`,
      [id, type, owner.id],
    );
    return id;
  };
  const chatId = await addItem("chatThread");
  const quotedPdfId = await addItem("pdf");
  const otherPdfId = await addItem("pdf");
  await backend.db.query(
    `insert into public.content_entities_relationships (source_id, target_id)
     values ($1, $2)`,
    [chatId, quotedPdfId],
  );
  const shareId = crypto.randomUUID();
  await backend.db.query(
    `insert into public.shared_resources
       (id, owner_user_id, resource_type, resource_id, access_mode, metadata)
     values ($1, $2, 'library_entry', $3, 'granted', '{}')`,
    [shareId, owner.id, chatId],
  );
  /** Whether a retry of the save of the reader may link to this item. */
  const isOpen = (contentId: string) =>
    createSharingCaller({ backend, userId: reader.id }).call(
      (check: object, deps: FunctionHandlerDeps) =>
        isOpenThroughShare(
          { ...check, deps, userId: reader.id } as never,
          contentId,
        ),
      { payload: { data: { type: "annotation" }, grantedShareId: shareId } },
      { requiresAuth: true },
    );
  return { reader, shareId, quotedPdfId, otherPdfId, isOpen };
}

it("opens only the items of a shared chat for a retry, while the grant lasts", async () => {
  const { reader, shareId, quotedPdfId, otherPdfId, isOpen } =
    await createSharedChat();
  expect(await isOpen(quotedPdfId)).toBe(false);

  await backend.db.query(
    `insert into public.shared_resource_grants
       (shared_resource_id, grantee_user_id, role) values ($1, $2, 'writer')`,
    [shareId, reader.id],
  );
  expect(await isOpen(quotedPdfId)).toBe(true);
  expect(await isOpen(otherPdfId)).toBe(false);

  await backend.db.query(
    `update public.shared_resource_grants set revoked_at = now()
      where shared_resource_id = $1`,
    [shareId],
  );
  expect(await isOpen(quotedPdfId)).toBe(false);
});
