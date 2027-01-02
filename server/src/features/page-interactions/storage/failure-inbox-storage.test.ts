import { createClient } from "@supabase/supabase-js";
import { withMemexApiRequests } from "@app/common/features/core/utils/instance/api-client-fetch";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import type { BackendDatabase } from "../../core/database/database";
import { createTestBackend } from "../../core/tests/api";
import { holdRequests } from "../../core/tests/held-request";
import { upsertFailureInboxEntry } from "./failure-inbox-storage";

it("keeps one entry when two failures of an address are stored at the same time", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const { stack } = backend;
  const url = `https://example.com/${crypto.randomUUID()}`;
  onTestFinished(async () => {
    await backend.serviceClient
      .from("user_failed_url_inbox")
      .delete()
      .eq("normalized_url", url);
  });
  const store = (fetch: typeof globalThis.fetch, failure_message: string) =>
    Effect.runPromise(
      upsertFailureInboxEntry(
        createClient<BackendDatabase>(stack.baseUrl, stack.serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: { fetch: withMemexApiRequests(fetch, [stack.baseUrl]) },
        }),
        {
          user_id: null,
          url,
          normalized_url: url,
          content_type: "web",
          source: "save-content-entity",
          failure_message,
        },
      ),
    );
  const insert = holdRequests(({ method }) => method === "POST");

  // The slow failure saw no entry, and the other one stores its entry first.
  const slow = store(insert.fetch, "slow");
  await insert.reached;
  await store(fetch, "fast");
  insert.release();
  await slow;

  const { rows } = await backend.db.query(
    `select failure_message from public.user_failed_url_inbox
      where normalized_url = $1`,
    [url],
  );
  expect(rows).toEqual([{ failure_message: "slow" }]);
});
