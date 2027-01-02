import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { onTestFinished } from "vitest";
import { getContentProcessingOwnershipKey } from "../utils/content-processing-ownership";
import type { TestBackend } from "./api";

/**
 * Lets a test hold its requests before it stores them, so that the workers of
 * the test stack do not take them from the queue. Code in the test process can
 * still hold them too.
 */
export async function createRequestHolder(backend: TestBackend) {
  const client = new Client({ connectionString: backend.stack.databaseUrl });
  await client.connect();
  onTestFinished(() => client.end());
  return async (requestId: string) => {
    await client.query(
      "select pg_advisory_lock_shared(hashtextextended($1, 0))",
      [getContentProcessingOwnershipKey(requestId)],
    );
  };
}

/** The ID for one request that the test stores after this. */
export async function createHeldRequestId(
  backend: TestBackend,
): Promise<string> {
  const requestId = randomUUID();
  const hold = await createRequestHolder(backend);
  await hold(requestId);
  return requestId;
}
