import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import { createServer, request as sendRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import migration from "../../../../functions/self-serve-user-data-migration/index";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { createTestBackend } from "../../core/tests/api";

/**
 * A server before the data API that can keep a status read open. A table lock
 * would stop the other tests of the shared database too. Their waiting writes
 * take all connections of the data API, so the status read never starts.
 */
async function startGateway(origin: string) {
  const reached = Promise.withResolvers<void>();
  let isHolding = false;
  const gateway = createServer((incoming, response) => {
    const url = new URL(incoming.url ?? "/", origin);
    if (isHolding && url.search.includes("legacyFirebaseUid")) {
      reached.resolve();
      return;
    }
    const outgoing = sendRequest(
      url,
      {
        method: incoming.method,
        headers: { ...incoming.headers, host: url.host },
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    outgoing.on("error", () => response.destroy());
    incoming.pipe(outgoing);
  });
  onTestFinished(() => {
    gateway.close();
    gateway.closeAllConnections();
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const { port } = gateway.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    holdStatusReads: () => {
      isHolding = true;
      return reached.promise;
    },
  };
}

it("cancels only the status read when the caller leaves a running migration", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const gateway = await startGateway(backend.stack.apiUrl);
  process.env.MEMEX_API_URL = gateway.origin;
  process.env.MEMEX_ANON_KEY = backend.stack.publishableKey;
  const user = await backend.createUser();
  const { rows } = await backend.db.query(
    `insert into public.content_processing_requests
       (id, user_id, source, overall_status, original_payload, result_payload)
     values ($1, $2, 'save-content-bulk-import', 'running', '{}', $3) returning *`,
    [
      crypto.randomUUID(),
      user.id,
      { legacyFirebaseUid: crypto.randomUUID(), hold: "collecting" },
    ],
  );
  const status = (signal?: AbortSignal) =>
    migration(
      new Request(
        `${backend.stack.functionsUrl}/self-serve-user-data-migration`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${user.accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: "status" }),
          signal,
        },
      ),
    );

  let reads = 0;
  let transportError: unknown;
  function observe(message: unknown, channel: string | symbol) {
    const { request, error } = message as {
      request: { path: string };
      error?: unknown;
    };
    if (
      !request.path.includes("legacyFirebaseUid") ||
      !request.path.includes(user.id)
    )
      return;
    if (channel === "undici:request:create") reads++;
    else transportError = error;
  }
  subscribe("undici:request:create", observe);
  subscribe("undici:request:error", observe);
  onTestFinished(() => {
    unsubscribe("undici:request:create", observe);
    unsubscribe("undici:request:error", observe);
  });

  expect((await status(AbortSignal.abort())).status).toBe(499);
  expect(reads).toBe(0);
  const response = await status();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: { runId: rows[0].id, status: "running", stage: "collecting" },
  });
  expect(reads).toBe(1);

  const held = gateway.holdStatusReads();
  const controller = new AbortController();
  const pending = status(controller.signal);
  await held;
  expect(reads).toBe(2);
  controller.abort();
  await vi.waitFor(() => {
    expect(transportError).toMatchObject({ name: "AbortError" });
  });
  expect((await pending).status).toBe(499);

  const persisted = await backend.db.query(
    "select * from public.content_processing_requests where user_id = $1",
    [user.id],
  );
  expect(persisted.rows).toEqual(rows);
}, 30_000);
