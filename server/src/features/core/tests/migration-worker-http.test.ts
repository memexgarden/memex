import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import { Effect } from "effect";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createUserDataMigrationRunner } from "../../background-workers/workers/runners/user-data-migration";
import { stopTestMigrationWorker } from "../../memex-v1-migration/utils/test-migration-worker";
import { setUpV1Import } from "../../memex-v1-migration/utils/test-v1-import";
import { addLibrary } from "../../memex-v1-migration/utils/test-v1-library";
import {
  createMigrationRecoveryLogic,
  createMigrationWorkerAdmin,
} from "../live/create-migration-worker-admin";
import { createTestBackend } from "./api";

const realFetch = globalThis.fetch;

afterEach(async () => {
  await stopTestMigrationWorker();
  vi.unstubAllGlobals();
});

/** The HTTP server of the worker, and an import that waits for its start. */
async function startServer() {
  const app = await setUpV1Import(await createTestBackend());
  addLibrary(app);
  const runId = (await Effect.runPromise(app.start())).status!.runId;
  const token = randomUUID();
  const runner = createUserDataMigrationRunner({
    consoleLike: { log() {}, error() {} },
    createCollectionLogic: () => Effect.succeed(app.collection),
    recovery: createMigrationRecoveryLogic(),
    reportError: (error) => {
      throw error;
    },
    workOwnership: app.deps.services.workOwnership,
  });
  onTestFinished(() => runner.stop());
  const started: string[] = [];
  const { adminLogic, httpService } = createMigrationWorkerAdmin({
    runner: {
      startRun: (importId) => {
        started.push(importId);
        runner.startRun(importId);
      },
    },
    environment: { MIGRATION_WORKER_TOKEN: token },
  });
  const server = httpService.createServer((...request) =>
    adminLogic.startRun(...request),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  return {
    port,
    runId,
    token,
    ping: async () => (await realFetch(`${url}/ping`)).status,
    status: () => Effect.runPromise(app.status()),
    /** The imports that reached the runner. */
    started,
    post: async (
      body: string,
      suppliedToken = token,
      path = "/admin/run-migration",
    ) => {
      const response = await realFetch(`${url}${path}`, {
        method: "POST",
        headers: { "x-memex-migration-worker-token": suppliedToken },
        body,
      });
      return { status: response.status, body: await response.json() };
    },
  };
}

it("starts the import that a request with the token names", async () => {
  const server = await startServer();

  expect(await server.post(JSON.stringify({ runId: server.runId }))).toEqual({
    status: 202,
    body: { accepted: true },
  });
  await vi.waitFor(
    async () =>
      expect(await server.status()).toMatchObject({ stage: "saving" }),
    { timeout: 20_000 },
  );
}, 60_000);

it("refuses a request without the token, an import or a known route", async () => {
  const server = await startServer();
  const body = JSON.stringify({ runId: server.runId });

  expect(await server.post(body, randomUUID())).toEqual({
    status: 401,
    body: { error: "unauthorized" },
  });
  for (const withoutImport of ["", "{", "{}", '{"runId":" "}'])
    expect(await server.post(withoutImport)).toEqual({
      status: 400,
      body: { error: "missing_run_id" },
    });
  expect(await server.post(body, server.token, "/admin/other")).toEqual({
    status: 404,
    body: { error: "not_found" },
  });
  expect(server.started).toEqual([]);
}, 60_000);

it("goes on after a request with a body that is too large", async () => {
  const server = await startServer();

  // The worker stops to read, so the caller can lose the connection.
  await server
    .post(JSON.stringify({ runId: server.runId, more: "x".repeat(20_000) }))
    .catch(() => undefined);

  expect(await server.ping()).toBe(200);
  expect(server.started).toEqual([]);
}, 60_000);

it("goes on after a client that goes away in the middle of its body", async () => {
  const server = await startServer();

  const client = connect(server.port, "127.0.0.1");
  client.write(
    [
      "POST /admin/run-migration HTTP/1.1",
      "Host: worker",
      `x-memex-migration-worker-token: ${server.token}`,
      "Content-Length: 100",
      "",
      '{"runId":',
    ].join("\r\n"),
  );
  // The answer to a later request shows that the worker has the first part.
  await server.ping();
  client.destroy();
  await once(client, "close");

  expect(await server.ping()).toBe(200);
  expect(server.started).toEqual([]);
}, 60_000);
