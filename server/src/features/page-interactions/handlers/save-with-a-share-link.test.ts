/**
 * Backend entry: `save-content-entity`. A save that names a share link runs
 * with the link, but its stored request keeps only the ID of the share. A
 * retry uses the access that the link gave to the account.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  acceptSaves,
  addItem,
  createAccount,
  linksOf,
  note,
  query,
  REFUSAL,
  startBackend,
  stopBackend,
  type Account,
} from "./test-save-targets";

vi.setConfig({ testTimeout: 60_000 });
beforeAll(() => startBackend(), 180_000);
afterAll(stopBackend);

type StoredRequest = { id: string; payload: Record<string, unknown> };

const readRequests = (account: Account) =>
  query<StoredRequest>(
    `select id, original_payload as payload
       from public.content_processing_requests
      where user_id = $1 and source = 'save-content-entity'`,
    [account.id],
  );

const failRequest = (id: string) =>
  query(
    `update public.content_processing_requests
        set overall_status = 'failed', current_stage = 'fetch',
            fetch_status = 'failed', last_error_stage = 'fetch'
      where id = $1`,
    [id],
  );

async function sharePdf(sharedBy?: Account) {
  const owner = sharedBy ?? (await createAccount());
  const pdfId = await addItem(owner, "pdf", { title: "A paper" });
  const shared = await owner.call("ensure-shared-library-entry-link", {
    contentId: pdfId,
    accessMode: "public_link",
  });
  expect(shared.status, JSON.stringify(shared.body)).toBe(200);
  const { publicToken, sharedResourceId } = shared.body as {
    publicToken: string;
    sharedResourceId: string;
  };
  return { pdfId, publicToken, sharedResourceId };
}

it.each([
  ["a save", {}],
  ["a save that answers with a receipt", { responseMode: "receipt" }],
])("stores the share and not its link: %s", async (_name, fields) => {
  const user = await createAccount();
  const { pdfId, publicToken, sharedResourceId } = await sharePdf();
  const save = note(pdfId, { publicToken, ...fields });

  await acceptSaves(async () => {
    const saved = await user.call("save-content-entity", save);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  });

  expect(await linksOf(save.data.id)).toContain(pdfId);
  const requests = await readRequests(user);
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests)).not.toContain(publicToken);
  expect(requests[0]!.payload.grantedShareId).toBe(sharedResourceId);
});

it("queues an import with the shares of its links, not the links", async () => {
  const user = await createAccount();
  const { publicToken, sharedResourceId } = await sharePdf();
  const items = Array.from({ length: 6 }, (_, index) => ({
    data: { url: `https://example.com/bread-${index}` },
    ...(index > 0 ? { publicToken } : {}),
  }));

  const queued = await user.call("save-content-entity", { items });

  expect(queued.status, JSON.stringify(queued.body)).toBe(200);
  const stored = await query<StoredRequest & { source: string }>(
    `select id, source, original_payload as payload
       from public.content_processing_requests where user_id = $1`,
    [user.id],
  );
  expect(JSON.stringify(stored)).not.toContain(publicToken);
  const shareByUrl = stored
    .filter(({ source }) => source === "save-content-bulk-import-item")
    .map(({ payload }) => [
      (payload.data as { url: string }).url,
      payload.grantedShareId,
    ]);
  expect(Object.fromEntries(shareByUrl)).toEqual(
    Object.fromEntries(
      items.map(({ data }, index) => [
        data.url,
        index > 0 ? sharedResourceId : undefined,
      ]),
    ),
  );
  expect(shareByUrl).toHaveLength(items.length);
});

it("retries with the access of the account, and refuses after it ended", async () => {
  const user = await createAccount();
  const { pdfId, publicToken, sharedResourceId } = await sharePdf();
  const save = note(pdfId, { publicToken });
  await acceptSaves(async () => {
    const saved = await user.call("save-content-entity", save);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  });
  const [request] = await readRequests(user);
  // Without the note, only the share opens the PDF.
  await query("delete from public.content_entities where id = $1", [
    save.data.id,
  ]);
  const retry = async () => {
    await failRequest(request!.id);
    return user.call("save-content-entity", {
      action: "retryFailedSaveContentProcessingRequest",
      processingRequestId: request!.id,
    });
  };

  await acceptSaves(async () => {
    const retried = await retry();
    expect(retried.status, JSON.stringify(retried.body)).toBe(200);
  });
  expect(await linksOf(save.data.id)).toContain(pdfId);

  await query("delete from public.content_entities where id = $1", [
    save.data.id,
  ]);
  await query(
    `update public.shared_resource_grants set revoked_at = now()
      where shared_resource_id = $1 and grantee_user_id = $2`,
    [sharedResourceId, user.id],
  );
  expect(await retry()).toEqual({
    ...REFUSAL,
    body: { ...REFUSAL.body, processingRequestId: request!.id },
  });
});

it.each([
  ["a save", {}],
  ["a save that answers with a receipt", { responseMode: "receipt" }],
])(
  "links the note of a removed person through a public link: %s",
  async (_name, fields) => {
    const owner = await createAccount();
    const user = await createAccount();
    const { pdfId, publicToken, sharedResourceId } = await sharePdf(owner);
    const saveNote = async (extra: object) => {
      const save = note(pdfId, { publicToken, ...extra });
      await acceptSaves(async () => {
        const saved = await user.call("save-content-entity", save);
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      });
      return save.data.id;
    };
    await saveNote({});
    const removed = await owner.call("delete-shared-resource-grant", {
      sharedResourceId,
      granteeUserId: user.id,
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);

    expect(await linksOf(await saveNote(fields))).toContain(pdfId);
    expect(JSON.stringify(await readRequests(user))).not.toContain(publicToken);
  },
);
