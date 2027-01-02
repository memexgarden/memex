import { expect } from "e2e";
import type { BackendProbe, TestAccount } from "./fixtures-backend.ts";

interface LibraryEntry {
  content_id: string;
}
interface SavedEntity {
  id: string;
  type: string;
  metadata: { url?: string; title?: string; normalized_url?: string };
}
interface ProcessingRequest {
  id: string;
  content_entity_id: string | null;
  fetch_status: string;
  original_payload: { data?: { url?: string } };
}

export async function libraryEntries(
  backend: BackendProbe,
  account: TestAccount,
) {
  return backend.rows<LibraryEntry>(account, "user_content_entities");
}

async function savedEntities(backend: BackendProbe, account: TestAccount) {
  const entries = await libraryEntries(backend, account);
  if (entries.length === 0) return [];
  return backend.rows<SavedEntity>(account, "content_entities", {
    id: `in.(${entries.map((entry) => entry.content_id).join(",")})`,
  });
}

export async function processingRequests(
  backend: BackendProbe,
  account: TestAccount,
) {
  return backend.rows<ProcessingRequest>(
    account,
    "content_processing_requests",
    { parent_request_id: "is.null" },
  );
}

/** Waits until the account's library holds `count` entries, then returns its entities. */
export async function waitForLibrary(
  backend: BackendProbe,
  account: TestAccount,
  count: number,
): Promise<SavedEntity[]> {
  await expect
    .poll(async () => (await libraryEntries(backend, account)).length, {
      timeout: 90_000,
    })
    .toBe(count);
  return savedEntities(backend, account);
}
