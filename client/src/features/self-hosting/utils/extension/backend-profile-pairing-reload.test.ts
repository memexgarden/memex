/** The reload after a server change waits for the other pages that connect. */
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CODE_WAIT_MS } from "../deferred-reload";
import {
  LAB_ID,
  LAB_ORIGIN,
  TEAM_ID,
  TEAM_ORIGIN,
  createBackendProfileRuntime,
  disposeBackendProfileRuntime,
  endExtensionLocks,
} from "./test-backend-profile-runtime";
import { sessionTokens } from "./test-extension-browser";

const EXPIRY_MS = 5 * 60_000;

let runtime: ReturnType<typeof createBackendProfileRuntime>;

const answerRequest = (action: string, requestId: string) =>
  runtime.command({ action, requestId });
const listServers = () => runtime.command({ action: "list" });
const reloads = async () => {
  await vi.advanceTimersByTimeAsync(250);
  return runtime.browser.reload.mock.calls.length;
};

beforeEach(() => {
  runtime = createBackendProfileRuntime();
  runtime.startBackground();
  runtime.addServer(TEAM_ORIGIN, TEAM_ID);
  runtime.addServer(LAB_ORIGIN, LAB_ID);
  runtime.http.exchangePairingCode.mockImplementation(() =>
    Effect.succeed(sessionTokens("account")),
  );
});

afterEach(async () => {
  await endExtensionLocks();
  disposeBackendProfileRuntime();
});

describe("the reload after a server change", () => {
  it.each([
    [
      "is answered",
      (requestId: string) => answerRequest("deny-connect", requestId),
      "denied",
    ],
    ["expires", () => vi.advanceTimersByTimeAsync(EXPIRY_MS), "error"],
  ])("defers reload until the last request %s", async (_name, end, status) => {
    const teamAnswer = runtime.requestConnect(TEAM_ORIGIN);
    const labAnswer = runtime.requestConnect(LAB_ORIGIN);
    const teamRequest = await runtime.waitForRequest(TEAM_ORIGIN);
    const labRequest = await runtime.waitForRequest(LAB_ORIGIN);

    await answerRequest("approve-connect", teamRequest.requestId);
    const approval = (await teamAnswer) as {
      instanceId: string;
      nonce: string;
    };
    expect(await runtime.pair({ origin: TEAM_ORIGIN, ...approval })).toEqual({
      status: "success",
    });
    // Still waiting for the person to answer LAB_ORIGIN in the prompt.
    expect(await reloads()).toBe(0);

    await end(labRequest.requestId);
    expect(await labAnswer).toMatchObject({ status });
    expect(await reloads()).toBe(1);
  });

  it("defers reload until the next accepted page used its code", async () => {
    const team = await runtime.approvePage(TEAM_ORIGIN);
    const lab = await runtime.approvePage(LAB_ORIGIN);
    expect(await runtime.pair({ origin: TEAM_ORIGIN, ...team })).toEqual({
      status: "success",
    });
    // The page of LAB_ORIGIN still asks its server for the code, which can take
    // a minute. Chrome stops a worker that uses no API for 30 seconds.
    const usesApi = vi.spyOn(chrome.storage.local, "get");
    for (let waited = 0; waited < 60_000; waited += 20_000) {
      usesApi.mockClear();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(usesApi).toHaveBeenCalled();
    }
    expect(await reloads()).toBe(0);

    const released = Promise.withResolvers<void>();
    runtime.http.exchangePairingCode.mockReturnValueOnce(
      Effect.promise(() => released.promise).pipe(
        Effect.as(sessionTokens("lab-account")),
      ),
    );
    const pairing = runtime.pair({ origin: LAB_ORIGIN, ...lab });
    await vi.waitFor(() =>
      expect(runtime.http.exchangePairingCode).toHaveBeenCalledTimes(2),
    );
    // A running exchange has no time limit here.
    await vi.advanceTimersByTimeAsync(CODE_WAIT_MS);
    expect(await reloads()).toBe(0);

    released.resolve();
    expect(await pairing).toEqual({ status: "success" });
    expect(await listServers()).toMatchObject({
      store: { activeProfileId: LAB_ID },
    });
    expect(await reloads()).toBe(1);
  });

  it("reloads without an accepted page that never sends its code", async () => {
    const team = await runtime.approvePage(TEAM_ORIGIN);
    await runtime.approvePage(LAB_ORIGIN);
    await runtime.pair({ origin: TEAM_ORIGIN, ...team });
    expect(await reloads()).toBe(0);

    await vi.advanceTimersByTimeAsync(CODE_WAIT_MS);
    expect(await reloads()).toBe(1);
  });
});
