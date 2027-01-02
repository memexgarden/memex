/** The sign-in page of a server connects the extension to that server. */
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOSTED_ID,
  HOSTED_ORIGIN,
  LAB_ID,
  LAB_ORIGIN,
  NOW,
  TEAM_ID,
  TEAM_ORIGIN,
  createBackendProfileRuntime,
  disposeBackendProfileRuntime,
  endExtensionLocks,
} from "./test-backend-profile-runtime";
import { instanceDiscovery, sessionTokens } from "./test-extension-browser";

const APPROVALS_KEY = "memex-self-hosting:pending-pairing:v1";
const REQUESTS_KEY = "memex-self-hosting:pending-connect-requests:v1";
const STORE_KEY = "memex-self-hosting:backend-profiles:v1";
const CLOUD_ID = "33333333-3333-4333-8333-333333333333";
const EXPIRY_MS = 5 * 60_000;
const NOT_APPROVED = {
  status: "error",
  message:
    "This sign-in is no longer valid. Reload the page and sign in again.",
};
const NOT_SIGN_IN_PAGE = {
  status: "error",
  message: "Only the sign-in page of a Memex server can connect the extension.",
};
const NOT_WAITING = {
  ok: false,
  error:
    "This request is no longer open. Go back to the sign-in page and connect again.",
};

let runtime: ReturnType<typeof createBackendProfileRuntime>;
let browser: (typeof runtime)["browser"];

const probe = (origin: string, sender?: Record<string, unknown>) =>
  runtime.sendFromPage(
    origin,
    { type: "MEMEX_EXTENSION_CONNECT_PROBE" },
    sender,
  );
const answerRequest = (action: string, requestId: string) =>
  runtime.command({ action, requestId });
const listServers = () => runtime.command({ action: "list" });
const approvals = () => Object.keys(browser.stored(APPROVALS_KEY) ?? {});
const reloads = async () => {
  await vi.advanceTimersByTimeAsync(250);
  return browser.reload.mock.calls.length;
};

beforeEach(() => {
  runtime = createBackendProfileRuntime();
  browser = runtime.browser;
  runtime.startBackground();
  runtime.addServer(TEAM_ORIGIN, TEAM_ID);
  runtime.addServer(LAB_ORIGIN, LAB_ID);
  browser.grantedOrigins.add(`${HOSTED_ORIGIN}/*`);
  runtime.http.exchangePairingCode.mockImplementation(() =>
    Effect.succeed(sessionTokens("account")),
  );
});

afterEach(async () => {
  await endExtensionLocks();
  disposeBackendProfileRuntime();
});

describe("probe", () => {
  it("tells the account only to the page of the active server", async () => {
    expect(await probe(HOSTED_ORIGIN)).toEqual({
      status: "ok",
      isActiveOrigin: true,
      accountId: null,
    });
    await runtime.connectServer(LAB_ORIGIN, "lab-account");
    expect(await probe(LAB_ORIGIN)).toEqual({
      status: "ok",
      isActiveOrigin: true,
      accountId: "lab-account",
    });
    expect(await probe(TEAM_ORIGIN)).toEqual({
      status: "ok",
      isActiveOrigin: false,
    });
  });
});

describe("the sender of a page message", () => {
  const messages = {
    probe: (sender: Record<string, unknown>) => probe(TEAM_ORIGIN, sender),
    request: (sender: Record<string, unknown>) =>
      runtime.requestConnect(TEAM_ORIGIN, sender),
    pairing: (sender: Record<string, unknown>) =>
      runtime.pair({ origin: TEAM_ORIGIN }, sender),
  };

  it.each([
    ["another extension", { id: "other" }],
    ["a frame", { frameId: 3 }],
    ["another page", { url: `${TEAM_ORIGIN}/dashboard` }],
    ["a page below the sign-in page", { url: `${TEAM_ORIGIN}/auth/other` }],
    ["no page", { url: undefined }],
  ])("cannot be %s", async (_name, sender) => {
    for (const send of Object.values(messages)) {
      expect(await send(sender)).toEqual(NOT_SIGN_IN_PAGE);
    }
    expect(browser.windows.size).toBe(0);
    expect(runtime.captureError).not.toHaveBeenCalled();
  });

  it.each(["/auth/", "/login", "/get-started?next=/dashboard"])(
    "can be the page %s",
    async (path) => {
      expect(await probe(HOSTED_ORIGIN, { url: HOSTED_ORIGIN + path })).toEqual(
        {
          status: "ok",
          isActiveOrigin: true,
          accountId: null,
        },
      );
    },
  );

  it("is read from the tab when the message has no URL", async () => {
    const tab = { id: 7, url: `${HOSTED_ORIGIN}/login` };
    expect(await probe(HOSTED_ORIGIN, { url: undefined, tab })).toMatchObject({
      status: "ok",
    });
  });
});

describe("the page of the active server", () => {
  it("connects to hosted Memex Cloud without a prompt, pairing code, or reload", async () => {
    expect(await runtime.requestConnect(HOSTED_ORIGIN)).toEqual({
      status: "connected",
    });

    expect(runtime.http.exchangePairingCode).not.toHaveBeenCalled();
    expect(await listServers()).toMatchObject({
      store: { activeProfileId: HOSTED_ID, profiles: [{ id: HOSTED_ID }] },
    });
    expect(browser.windows.size).toBe(0);
    expect(await reloads()).toBe(0);
  });

  it("changes the account of a self-hosted server without a reload", async () => {
    await runtime.connectServer(TEAM_ORIGIN, "first");
    expect(await reloads()).toBe(1);

    expect(await runtime.connectServer(TEAM_ORIGIN, "second")).toEqual({
      status: "success",
    });
    expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBe("second");
    expect(await reloads()).toBe(1);
  });

  it("cannot take the extension back after the person changed servers", async () => {
    await runtime.connectServer(TEAM_ORIGIN);
    const approval = await runtime.approvePage(TEAM_ORIGIN);
    await runtime.command({ action: "switch", profileId: HOSTED_ID });

    expect(await runtime.pair({ origin: TEAM_ORIGIN, ...approval })).toEqual(
      NOT_APPROVED,
    );
    expect(await listServers()).toMatchObject({
      store: { activeProfileId: HOSTED_ID },
    });
  });
});

describe("the page of another server", () => {
  it("waits in the prompt, then becomes the active server", async () => {
    const answer = runtime.requestConnect(TEAM_ORIGIN);
    const request = await runtime.waitForRequest(TEAM_ORIGIN);
    expect(request).toEqual({
      requestId: expect.any(String),
      origin: TEAM_ORIGIN,
      instanceId: TEAM_ID,
      displayName: "Team Memex",
      serverVersion: "2.1.0",
      createdAt: NOW,
      expiresAt: NOW + EXPIRY_MS,
      isAlreadyConnected: false,
    });
    await vi.waitFor(() =>
      expect([...browser.windows.values()]).toMatchObject([
        { url: browser.extensionPage.url },
      ]),
    );
    expect(browser.stored(REQUESTS_KEY)).toEqual([request]);

    const { requestId } = request;
    expect(await answerRequest("approve-connect", requestId)).toEqual({
      ok: true,
      approved: true,
    });
    const approval = (await answer) as { nonce: string };
    expect(approval).toEqual({
      status: "approved",
      instanceId: TEAM_ID,
      nonce: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(browser.stored(REQUESTS_KEY)).toEqual([]);
    expect(await listServers()).toMatchObject({
      store: { activeProfileId: HOSTED_ID, profiles: [{ id: HOSTED_ID }] },
    });

    expect(
      await runtime.pair({
        origin: TEAM_ORIGIN,
        instanceId: TEAM_ID,
        nonce: approval.nonce,
      }),
    ).toEqual({ status: "success" });
    expect(approvals()).toEqual([]);
    expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBe("account");
    expect(await listServers()).toMatchObject({
      store: {
        activeProfileId: TEAM_ID,
        profiles: [{ id: HOSTED_ID }, { id: TEAM_ID, kind: "self-hosted" }],
      },
    });
    expect(await reloads()).toBe(1);
  });

  it("returns to hosted Memex Cloud via session-link switch and reload", async () => {
    await runtime.connectServer(TEAM_ORIGIN);
    expect(await reloads()).toBe(1);

    // The build describes Memex Cloud, so its server gets no request.
    expect(browser.instances.has(HOSTED_ORIGIN)).toBe(false);
    expect(await runtime.connectServer(HOSTED_ORIGIN)).toEqual({
      status: "connected",
    });
    expect(await listServers()).toMatchObject({
      store: {
        activeProfileId: HOSTED_ID,
        profiles: [{ id: HOSTED_ID, kind: "hosted" }, { id: TEAM_ID }],
      },
    });
    expect(await reloads()).toBe(2);
  });

  it("replaces the entry and the session of a server that was set up again", async () => {
    await runtime.connectServer(TEAM_ORIGIN);
    await runtime.command({ action: "switch", profileId: HOSTED_ID });
    browser.instances.set(
      TEAM_ORIGIN,
      instanceDiscovery(TEAM_ORIGIN, CLOUD_ID),
    );

    await runtime.connectServer(TEAM_ORIGIN, "new-account");

    expect(await listServers()).toMatchObject({
      store: {
        activeProfileId: CLOUD_ID,
        profiles: [{ id: HOSTED_ID }, { id: CLOUD_ID }],
      },
    });
    expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBeUndefined();
    expect(runtime.signedInAccount(TEAM_ORIGIN, CLOUD_ID)).toBe("new-account");
  });

  it("shares one prompt, where each request gets its own answer", async () => {
    const team = runtime.requestConnect(TEAM_ORIGIN);
    const lab = runtime.requestConnect(LAB_ORIGIN);
    const teamRequest = await runtime.waitForRequest(TEAM_ORIGIN);
    const labRequest = await runtime.waitForRequest(LAB_ORIGIN);
    await vi.waitFor(() =>
      expect([...browser.windows.values()]).toMatchObject([{ focusCount: 2 }]),
    );

    await answerRequest("deny-connect", labRequest.requestId);
    expect(await lab).toEqual({ status: "denied" });
    expect(await runtime.pendingRequests()).toEqual([teamRequest]);
    expect(browser.stored(REQUESTS_KEY)).toEqual([teamRequest]);
    await answerRequest("approve-connect", teamRequest.requestId);
    expect(await team).toMatchObject({ status: "approved" });

    expect(approvals()).toHaveLength(1);
    expect(await listServers()).toMatchObject({
      store: { profiles: [{ id: HOSTED_ID }] },
    });
  });

  it("asks one time for two tabs of the same server", async () => {
    const tabs = [
      runtime.requestConnect(TEAM_ORIGIN),
      runtime.requestConnect(TEAM_ORIGIN),
    ];
    const { requestId } = await runtime.waitForRequest(TEAM_ORIGIN);
    await vi.waitFor(() =>
      expect([...browser.windows.values()]).toMatchObject([{ focusCount: 2 }]),
    );
    expect(await runtime.pendingRequests()).toHaveLength(1);
    await answerRequest("approve-connect", requestId);
    const [first, second] = await Promise.all(tabs);
    expect(first).toMatchObject({ status: "approved" });
    expect(second).toEqual(first);
  });

  it("changes nothing on a refusal and cannot ask again at once", async () => {
    const answer = runtime.requestConnect(TEAM_ORIGIN);
    const { requestId } = await runtime.waitForRequest(TEAM_ORIGIN);
    await vi.waitFor(() => expect(browser.windows.size).toBe(1));
    expect(await answerRequest("deny-connect", requestId)).toEqual({
      ok: true,
      denied: true,
    });

    expect(await answer).toEqual({ status: "denied" });
    expect(await runtime.requestConnect(TEAM_ORIGIN)).toEqual({
      status: "denied",
    });
    expect(await runtime.pendingRequests()).toEqual([]);
    expect(await listServers()).toMatchObject({
      store: { activeProfileId: HOSTED_ID, profiles: [{ id: HOSTED_ID }] },
    });
    expect(browser.stored(STORE_KEY)).toBeUndefined();
    expect(approvals()).toEqual([]);
    expect(await answerRequest("approve-connect", requestId)).toEqual(
      NOT_WAITING,
    );
    expect(await reloads()).toBe(0);

    await vi.advanceTimersByTimeAsync(9_000);
    expect(await runtime.requestConnect(TEAM_ORIGIN)).toEqual({
      status: "denied",
    });
    await vi.advanceTimersByTimeAsync(1_000);
    void runtime.requestConnect(TEAM_ORIGIN);
    await runtime.waitForRequest(TEAM_ORIGIN);
  });

  it("is refused when the person closes the prompt", async () => {
    const answers = [
      runtime.requestConnect(TEAM_ORIGIN),
      runtime.requestConnect(LAB_ORIGIN),
    ];
    await runtime.waitForRequest(TEAM_ORIGIN);
    await runtime.waitForRequest(LAB_ORIGIN);
    await vi.waitFor(() =>
      expect([...browser.windows.values()]).toMatchObject([{ focusCount: 2 }]),
    );
    browser.closeWindow(99);
    expect(await runtime.pendingRequests()).toHaveLength(2);

    const [promptId] = browser.windows.keys();
    browser.closeWindow(promptId);
    expect(await Promise.all(answers)).toEqual([
      { status: "denied" },
      { status: "denied" },
    ]);
    await vi.waitFor(() => expect(browser.stored(REQUESTS_KEY)).toEqual([]));
  });

  it("stops waiting after five minutes", async () => {
    const answer = runtime.requestConnect(TEAM_ORIGIN);
    const { requestId } = await runtime.waitForRequest(TEAM_ORIGIN);
    await vi.waitFor(() => expect(browser.windows.size).toBe(1));
    await new Promise(setImmediate);
    await vi.advanceTimersByTimeAsync(EXPIRY_MS);

    expect(await answer).toEqual({
      status: "error",
      message:
        "Nobody accepted the connection in time. Reload the page to ask again.",
    });
    expect(await answerRequest("approve-connect", requestId)).toEqual(
      NOT_WAITING,
    );
  });

  it("forgets the requests of a stopped worker and keeps its prompt", async () => {
    void runtime.requestConnect(TEAM_ORIGIN);
    const { requestId } = await runtime.waitForRequest(TEAM_ORIGIN);
    await vi.waitFor(() => expect(browser.windows.size).toBe(1));
    browser.stopWorker();
    runtime.startBackground();

    await vi.waitFor(() => expect(browser.stored(REQUESTS_KEY)).toEqual([]));
    expect(await answerRequest("approve-connect", requestId)).toEqual(
      NOT_WAITING,
    );
    void runtime.requestConnect(LAB_ORIGIN);
    await vi.waitFor(() =>
      expect([...browser.windows.values()]).toMatchObject([{ focusCount: 2 }]),
    );
  });

  it("cannot connect without a valid description of its server", async () => {
    browser.instances.set(TEAM_ORIGIN, instanceDiscovery(LAB_ORIGIN, LAB_ID));
    const message =
      "The Memex server at team.example uses another address: https://lab.example. Enter that address.";
    expect(await runtime.requestConnect(TEAM_ORIGIN)).toEqual({
      status: "error",
      message,
    });
    expect(runtime.captureError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message, code: "DISCOVERY_OTHER_ADDRESS" }),
      { context: "self-hosting:connect-server", errorClass: "yellow" },
    );
    expect(browser.windows.size).toBe(0);
  });

  it("cannot claim the ID of another server", async () => {
    await runtime.connectServer(TEAM_ORIGIN);
    for (const id of [HOSTED_ID, TEAM_ID]) {
      runtime.addServer(LAB_ORIGIN, id);
      expect(await runtime.requestConnect(LAB_ORIGIN)).toEqual({
        status: "error",
        message:
          "lab.example has the same ID as another server in the list, so Memex cannot add it.",
      });
    }
  });

  it("leaves no request behind when the prompt cannot open", async () => {
    vi.spyOn(chrome.windows, "create").mockRejectedValueOnce(
      new Error("No window"),
    );
    expect(await runtime.requestConnect(TEAM_ORIGIN)).toEqual({
      status: "error",
      message: "No window",
    });
    expect(await runtime.pendingRequests()).toEqual([]);
    expect(browser.stored(REQUESTS_KEY)).toEqual([]);
  });

  it("needs the permission of the browser", async () => {
    browser.grantedOrigins.clear();
    expect(await runtime.requestConnect(TEAM_ORIGIN)).toEqual({
      status: "error",
      message:
        "Memex cannot access team.example. Allow access to this site in the extension settings of your browser, then try again.",
    });
  });
});

describe("the code of an approved page", () => {
  let approval: { instanceId: string; nonce: string };
  const pair = (
    message: Record<string, unknown> = {},
    sender?: Record<string, unknown>,
  ) =>
    runtime.pair(
      {
        origin: TEAM_ORIGIN,
        instanceId: approval.instanceId,
        nonce: approval.nonce,
        ...message,
      },
      sender,
    );

  beforeEach(async () => {
    approval = await runtime.approvePage(TEAM_ORIGIN);
  });

  it.each([
    ["another nonce", { nonce: "n".repeat(64) }, {}],
    ["another instance", { instanceId: HOSTED_ID }, {}],
    ["another origin", {}, { url: `${LAB_ORIGIN}/auth` }],
    ["no tab", {}, { tab: undefined }],
    ["no code", { code: "" }, {}],
  ])("is refused with %s and stays usable", async (_name, message, sender) => {
    expect(await pair(message, sender)).toEqual(NOT_APPROVED);
    expect(runtime.http.exchangePairingCode).not.toHaveBeenCalled();
    expect(await pair()).toEqual({ status: "success" });
  });

  it("works one time and leaves the approval of another server", async () => {
    const lab = await runtime.approvePage(LAB_ORIGIN);
    expect(await pair()).toEqual({ status: "success" });
    expect(await pair()).toEqual(NOT_APPROVED);
    expect(approvals()).toEqual([lab.nonce]);
    expect(await runtime.pair({ origin: LAB_ORIGIN, ...lab })).toEqual({
      status: "success",
    });
    expect(await listServers()).toMatchObject({
      store: { activeProfileId: LAB_ID },
    });
  });

  it("is refused after five minutes", async () => {
    vi.setSystemTime(NOW + EXPIRY_MS);
    expect(await pair()).toEqual(NOT_APPROVED);
  });

  it("adds nothing when the server does not accept it", async () => {
    const message = "The Memex server did not accept the sign-in. Try again.";
    runtime.http.exchangePairingCode.mockReturnValue(
      Effect.fail(new Error(message)),
    );
    expect(await pair()).toEqual({ status: "error", message });
    expect(await listServers()).toMatchObject({
      store: { activeProfileId: HOSTED_ID, profiles: [{ id: HOSTED_ID }] },
    });
    expect(browser.stored(STORE_KEY)).toBeUndefined();
    expect(await reloads()).toBe(0);
  });

  it("loses to a newer code of the same server and gets its result", async () => {
    runtime.http.exchangePairingCode.mockReturnValueOnce(
      Effect.succeed(sessionTokens("existing")),
    );
    expect(await pair()).toEqual({ status: "success" });
    runtime.http.exchangePairingCode.mockClear();
    approval = await runtime.approvePage(TEAM_ORIGIN);
    const newer = await runtime.approvePage(TEAM_ORIGIN);
    const released = Promise.withResolvers<void>();
    const cancelled = vi.fn();
    runtime.http.exchangePairingCode.mockReturnValueOnce(
      Effect.promise(() => released.promise).pipe(
        Effect.as(sessionTokens("earlier")),
        Effect.onInterrupt(() => Effect.sync(cancelled)),
      ),
    );
    runtime.http.exchangePairingCode.mockReturnValueOnce(
      Effect.succeed(sessionTokens("newer")),
    );
    const earlier = pair();
    await vi.waitFor(() =>
      expect(runtime.http.exchangePairingCode).toHaveBeenCalledOnce(),
    );
    expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBe("existing");
    expect(await pair({ nonce: newer.nonce })).toEqual({ status: "success" });
    released.resolve();

    expect(await earlier).toEqual({ status: "success" });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBe("newer");
  });

  it("fails with the newer code of the same server", async () => {
    const newer = await runtime.approvePage(TEAM_ORIGIN);
    const message = "The Memex server did not accept the sign-in. Try again.";
    runtime.http.exchangePairingCode
      .mockReturnValueOnce(Effect.never)
      .mockReturnValueOnce(Effect.fail(new Error(message)));
    const earlier = pair();
    await vi.waitFor(() =>
      expect(runtime.http.exchangePairingCode).toHaveBeenCalledOnce(),
    );
    const failure = { status: "error", message };
    expect(await pair({ nonce: newer.nonce })).toEqual(failure);
    expect(await earlier).toEqual(failure);
    expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBeUndefined();
  });
});
