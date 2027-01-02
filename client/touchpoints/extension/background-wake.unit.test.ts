/** A page message starts the stopped service worker of the extension. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import { MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE } from "@app/common/features/self-hosting/utils/pairing-protocol";
import { MEMEX_EXTENSION_COMMAND_ORIGIN_CHECK_MESSAGE } from "@app/common/features/web-extension-api/utils/command-bridge-protocol";
import { MEMEX_LATEX_RENDER_REQUEST } from "@/features/core/utils/latex-renderer/extension-messages";
import {
  HOSTED_ID,
  HOSTED_ORIGIN,
  LAB_ORIGIN,
  TEAM_ID,
  TEAM_ORIGIN,
  createBackendProfileRuntime,
  disposeBackendProfileRuntime,
  endExtensionLocks,
} from "@/features/self-hosting/utils/extension/test-backend-profile-runtime";
import {
  EXTENSION_ID,
  sessionTokens,
} from "@/features/self-hosting/utils/extension/test-extension-browser";
import { wakeBackground } from "./test-background-worker";

// Only an extension build writes this file.
vi.mock("./generated-static-sync-token", () => ({
  extensionStaticSyncToken: "test",
}));

const EXCHANGE_URL = `${TEAM_ORIGIN}/api/auth/extension-pairing/exchange`;

let runtime: ReturnType<typeof createBackendProfileRuntime>;
const wakeWorker = (options?: Parameters<typeof wakeBackground>[1]) =>
  wakeBackground(runtime.browser, options);
let nonce: string;

const pair = (sender: Record<string, unknown> = {}) =>
  runtime.pair({ origin: TEAM_ORIGIN, instanceId: TEAM_ID, nonce }, sender);

/**
 * The page menus follow the first read of the account. The cleanup removes the
 * server address, so that read has to end first.
 */
const waitUntilStarted = () =>
  vi.waitFor(() =>
    expect([...runtime.browser.menus.values()]).toContainEqual({
      title: "Add highlight",
      contexts: ["selection"],
    }),
  );

beforeEach(async () => {
  runtime = createBackendProfileRuntime();
  runtime.addServer(TEAM_ORIGIN, TEAM_ID);
  runtime.startBackground();
  // The sign-in of a server that is not active starts no account loading.
  ({ nonce } = await runtime.approvePage(TEAM_ORIGIN));
  const serve = fetch;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) =>
    input === EXCHANGE_URL
      ? Response.json(sessionTokens("account"))
      : serve(input, init),
  );
}, 60_000);

afterEach(async () => {
  await endExtensionLocks();
  vi.restoreAllMocks();
  disposeBackendProfileRuntime();
});

it("answers the pairing message that wakes it", async () => {
  const profileStore = await wakeWorker();
  const answer = pair();
  profileStore.resolve();

  expect(await answer).toEqual({ status: "success" });
  expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBe("account");
  await waitUntilStarted();
}, 60_000);

it.each([
  [
    "a frame",
    { frameId: 3 },
    "Only the sign-in page of a Memex server can connect the extension.",
  ],
  [
    "another extension",
    { id: "other" },
    "Only the sign-in page of a Memex server can connect the extension.",
  ],
  [
    "another origin",
    { url: `${LAB_ORIGIN}/auth` },
    "This sign-in is no longer valid. Reload the page and sign in again.",
  ],
])(
  "refuses a pairing message from %s that wakes it",
  async (_name, sender, message) => {
    const profileStore = await wakeWorker();
    const answer = pair(sender);
    profileStore.resolve();

    expect(await answer).toEqual({ status: "error", message });
    expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBeUndefined();
    await waitUntilStarted();
  },
  60_000,
);

it("answers the connect prompt and the sign-in page that wake it", async () => {
  const profileStore = await wakeWorker();
  const { browser } = runtime;
  const list = runtime.command({ action: "connect-prompt-state" });
  const probe = runtime.sendFromPage(TEAM_ORIGIN, {
    type: MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE,
  });
  void runtime.requestConnect(TEAM_ORIGIN);
  const notice = browser.send(
    { type: "MEMEX_SERVER_UPDATE_NOTICE", action: "status" },
    { id: "other" },
  );
  profileStore.resolve();

  expect(await list).toMatchObject({
    ok: true,
    store: { activeProfileId: HOSTED_ID },
    pendingRequests: expect.any(Array),
  });
  expect(await probe).toEqual({ status: "ok", isActiveOrigin: false });
  expect(await notice).toEqual({
    ok: false,
    error: "Server update notices come from Memex only",
  });
  await runtime.waitForRequest(TEAM_ORIGIN);
  expect([...browser.menus.values()]).not.toContainEqual(
    expect.objectContaining({ title: "Memex server settings" }),
  );
  await waitUntilStarted();
}, 60_000);

it("listens to all messages of its first turn before the first async step", async () => {
  const page = {
    id: EXTENSION_ID,
    frameId: 0,
    url: `${HOSTED_ORIGIN}/dashboard`,
  };
  let answers: Promise<unknown>[] = [];
  const profileStore = await wakeWorker({
    onFirstRead: () => {
      answers = [
        pair(),
        runtime.command({ action: "list" }),
        runtime.browser.send(
          { type: MEMEX_EXTENSION_COMMAND_ORIGIN_CHECK_MESSAGE },
          page,
        ),
        runtime.browser.send({ type: MEMEX_LATEX_RENDER_REQUEST }, page),
      ];
    },
  });
  profileStore.resolve();

  expect(await Promise.all(answers)).toEqual([
    { status: "success" },
    expect.objectContaining({ ok: true }),
    { isConfiguredInstance: true },
    expect.objectContaining({ type: "MEMEX_LATEX_RENDER_ERROR" }),
  ]);
  await waitUntilStarted();
}, 60_000);

it("offers its page menus while the browser decides on persistent storage", async () => {
  const persist = vi.fn(() => new Promise<boolean>(() => undefined));
  vi.stubGlobal("navigator", { locks: navigator.locks, storage: { persist } });
  const profileStore = await wakeWorker();
  profileStore.resolve();

  await waitUntilStarted();
  expect(persist).toHaveBeenCalled();
}, 60_000);

it.each([
  ["the profile store", () => undefined, new Error("Storage is broken")],
  [
    "a later step",
    () =>
      vi
        .spyOn(chrome.windows.onRemoved, "addListener")
        .mockImplementation(() => {
          throw new Error("Windows are broken");
        }),
    null,
  ],
])(
  "tells the page that the start failed at %s",
  async (_name, breakStep, storeError) => {
    await withExpectedConsoleCalls({
      expectations: [
        {
          method: "error",
          messageIncludes: "Failed to initialize background script",
          maxCalls: 1,
        },
      ],
      run: async () => {
        const profileStore = await wakeWorker();
        breakStep();
        const answers = [
          pair(),
          runtime.requestConnect(TEAM_ORIGIN),
          runtime.sendFromPage(TEAM_ORIGIN, {
            type: MEMEX_EXTENSION_CONNECT_PROBE_MESSAGE,
          }),
        ];
        const command = runtime.command({ action: "list" });
        if (storeError) profileStore.reject(storeError);
        else profileStore.resolve();

        const message =
          "The Memex extension could not start. Reload it and try again.";
        expect(await Promise.all(answers)).toEqual(
          answers.map(() => ({ status: "error", message })),
        );
        expect(await command).toEqual({ ok: false, error: message });
      },
    });
  },
  60_000,
);
