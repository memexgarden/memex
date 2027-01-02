// @vitest-environment happy-dom
import { expect, it } from "vitest";
import type { AiRuntimeSubscriptionCeremony } from "../services/types";
import {
  CAPTURED_CEREMONY_ID,
  makeJsonResponse,
  sampleCeremony,
  sampleConnection,
  setupLazyRpcHarness,
  waitFor,
} from "../logic/test-provider-runtime-rpc-harness";
import { connectProviderSubscription } from "./connect-provider-subscription";

const CEREMONY_PATH = `/connections/subscription/${CAPTURED_CEREMONY_ID}`;

function setup() {
  const { rpcClient, calls } = setupLazyRpcHarness();
  const updates: AiRuntimeSubscriptionCeremony["status"][] = [];
  const reports: string[] = [];
  const operation = connectProviderSubscription({
    aiExecutions: rpcClient.aiExecutions,
    provider: "claude",
    onCeremonyUpdate: ({ status }) => updates.push(status),
    reportError: (_error, context) => reports.push(context),
  });
  async function request(method: string, path: string) {
    const find = () =>
      calls.findLast(
        (call) => call.method === method && call.url.endsWith(path),
      );
    await waitFor(() => !!find(), `${method} ${path}`);
    return find()!;
  }
  async function startSignIn() {
    (await request("GET", "/connections")).resolve(
      makeJsonResponse({ connections: [] }),
    );
    return request("POST", "/connections/subscription/start");
  }
  async function openStream() {
    (await startSignIn()).resolve(
      makeJsonResponse({ ceremony: sampleCeremony() }),
    );
    return request("GET", CEREMONY_PATH);
  }
  return {
    operation,
    calls,
    updates,
    reports,
    request,
    startSignIn,
    openStream,
  };
}

function streamOf(ceremony: AiRuntimeSubscriptionCeremony): Response {
  return new Response(`${JSON.stringify(ceremony)}\n`, {
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

it("releases the open sign-in stream when the caller cancels", async () => {
  const t = setup();
  const stream = await t.openStream();
  let released = false;
  stream.resolve(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(`${JSON.stringify(sampleCeremony())}\n`),
          );
        },
        cancel() {
          released = true;
        },
      }),
    ),
  );
  await waitFor(() => t.updates.length === 2, "first stream update");
  t.operation.cancel();
  t.operation.cancel();
  await waitFor(() => stream.signal?.aborted === true, "stream abort");
  expect(await t.operation.result).toBeNull();
  await t.request("POST", `${CEREMONY_PATH}/cancel`);
  await waitFor(() => released, "stream body release");
  expect(t.calls.filter(({ url }) => url.endsWith("/cancel"))).toHaveLength(1);
  expect(t.updates).toHaveLength(2);
});

it("stops waiting for saved connections when the caller cancels", async () => {
  const t = setup();
  const list = await t.request("GET", "/connections");
  t.operation.cancel();
  await waitFor(() => list.signal?.aborted === true, "connection list abort");
  expect(await t.operation.result).toBeNull();
  expect(t.calls).toHaveLength(1);
});

it("cancels a sign-in that the server accepts after the caller cancelled", async () => {
  const t = setup();
  const start = await t.startSignIn();
  t.operation.cancel();
  expect(start.signal).toBeUndefined();
  start.resolve(makeJsonResponse({ ceremony: sampleCeremony() }));
  (await t.request("POST", `${CEREMONY_PATH}/cancel`)).resolve(
    makeJsonResponse({}),
  );
  expect(await t.operation.result).toBeNull();
  expect(t.updates).toEqual([]);
  expect(t.calls.some(({ url }) => url.endsWith(CEREMONY_PATH))).toBe(false);
});

it("recovers a completed sign-in after the stream fails", async () => {
  const t = setup();
  (await t.openStream()).resolve(makeJsonResponse({}, 502));
  await waitFor(
    () => t.calls.filter(({ url }) => url.endsWith(CEREMONY_PATH)).length === 2,
    "sign-in lookup",
  );
  const connection = sampleConnection();
  (await t.request("GET", CEREMONY_PATH)).resolve(
    makeJsonResponse({
      ceremony: { ...sampleCeremony("completed"), connection },
    }),
  );
  (await t.request("POST", `/connections/${connection.id}/validate`)).resolve(
    makeJsonResponse({ connection }),
  );
  expect(await t.operation.result).toEqual(connection);
  expect(t.reports).toEqual([]);
});

it("reports the server's reason when the sign-in fails", async () => {
  const t = setup();
  const failed = {
    ...sampleCeremony("failed"),
    error: "Subscription not found",
  };
  (await t.openStream()).resolve(streamOf(failed));
  await waitFor(
    () => t.calls.filter(({ url }) => url.endsWith(CEREMONY_PATH)).length === 2,
    "sign-in lookup",
  );
  (await t.request("GET", CEREMONY_PATH)).resolve(
    makeJsonResponse({ ceremony: failed }),
  );
  await expect(t.operation.result).rejects.toThrow(failed.error);
});

it("reports a sign-in that the server could not cancel", async () => {
  const t = setup();
  await t.openStream();
  t.operation.cancel();
  (await t.request("POST", `${CEREMONY_PATH}/cancel`)).resolve(
    makeJsonResponse({}, 500),
  );
  await waitFor(() => t.reports.length > 0, "report of the failed cancel");
  expect(t.reports).toEqual(["provider-subscription-cancel"]);
  expect(await t.operation.result).toBeNull();
});

it("shows the first error and reports the failed status read after it", async () => {
  const t = setup();
  const failed = { ...sampleCeremony("failed"), error: "Sign-in was refused" };
  (await t.openStream()).resolve(streamOf(failed));
  await waitFor(
    () => t.calls.filter(({ url }) => url.endsWith(CEREMONY_PATH)).length === 2,
    "sign-in lookup",
  );
  const result = expect(t.operation.result).rejects.toThrow(failed.error);
  (await t.request("GET", CEREMONY_PATH)).resolve(makeJsonResponse({}, 500));
  await result;
  expect(t.reports).toEqual(["provider-subscription-status"]);
});

it.each([
  {
    outcome: "reports a saved subscription that could not be checked",
    status: 500,
    reports: ["provider-subscription-validate-saved"],
  },
  {
    outcome: "reports nothing for a saved subscription that needs a new login",
    status: 200,
    reports: [],
  },
])("$outcome, then asks for sign-in", async ({ status, reports }) => {
  const t = setup();
  const connection = {
    ...sampleConnection(),
    provider: "claude" as const,
    authMode: "subscription" as const,
    status: "connected" as const,
  };
  (await t.request("GET", "/connections")).resolve(
    makeJsonResponse({ connections: [connection] }),
  );
  (await t.request("POST", `/connections/${connection.id}/validate`)).resolve(
    makeJsonResponse(
      { connection: { ...connection, status: "reauthentication_required" } },
      status,
    ),
  );
  await t.request("POST", "/connections/subscription/start");
  expect(t.reports).toEqual(reports);
  t.operation.cancel();
});
