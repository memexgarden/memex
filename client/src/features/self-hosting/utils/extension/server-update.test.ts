/** The in-page notice of a server that is too old for the extension. */
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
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
import {
  EXTENSION_ID,
  EXTENSION_VERSION,
  instanceDiscovery,
} from "./test-extension-browser";

const COMPATIBILITY_KEY = "memex-self-hosting:compatibility:v1";
const ADMIN_PAGE = `${TEAM_ORIGIN}/dashboard?settings=admin`;

let runtime: ReturnType<typeof createBackendProfileRuntime>;

const notice = (action: string, id = EXTENSION_ID) =>
  runtime.browser.send(
    { type: "MEMEX_SERVER_UPDATE_NOTICE", action },
    { id, url: "https://news.example/" },
  );

beforeEach(async () => {
  runtime = createBackendProfileRuntime();
  runtime.startBackground();
  runtime.addServer(TEAM_ORIGIN, TEAM_ID);
  runtime.browser.instances.set(
    TEAM_ORIGIN,
    instanceDiscovery(TEAM_ORIGIN, TEAM_ID, { serverUpdateUrl: ADMIN_PAGE }),
  );
  await runtime.connectServer(TEAM_ORIGIN);
  // The reload that follows starts a worker for this server.
  runtime.browser.stopWorker();
  runtime.startBackground();
});

afterEach(async () => {
  await endExtensionLocks();
  disposeBackendProfileRuntime();
});

const requireServerUpdate = (profileId = TEAM_ID) =>
  runtime.browser.store(COMPATIBILITY_KEY, {
    [profileId]: {
      profileId,
      status: "server_update_required",
      blocked: true,
      componentToUpdate: "server",
      message: "Update the server.",
      serverVersion: "2.1.0",
      extensionVersion: EXTENSION_VERSION,
      checkedAt: NOW,
    },
  });

it("opens the admin settings of the active server", async () => {
  expect(await notice("open-settings")).toEqual({ ok: true });
  expect(runtime.browser.openedTabs).toEqual([ADMIN_PAGE]);
});

it("asks for nothing while the server is new enough", async () => {
  expect(await notice("status")).toEqual({
    ok: true,
    required: false,
    isAdmin: null,
    signedIn: null,
  });
  expect(runtime.adminUpdate.status).not.toHaveBeenCalled();
});

it.each([
  ["an admin", {}, true],
  ["another member", null, false],
])(
  "tells %s that the server needs an update",
  async (_name, status, isAdmin) => {
    requireServerUpdate();
    runtime.adminUpdate.status.mockReturnValue(Effect.succeed(status));
    expect(await notice("status")).toEqual({
      ok: true,
      required: true,
      isAdmin,
      signedIn: true,
    });
  },
);

it("keeps its session from a new active server until the reload", async () => {
  const { browser } = runtime;
  runtime.addServer(LAB_ORIGIN, LAB_ID);
  browser.grantedOrigins.add(`${HOSTED_ORIGIN}/*`);
  // This request still waits for its answer, which holds back the reload.
  void runtime.requestConnect(HOSTED_ORIGIN);
  await runtime.waitForRequest(HOSTED_ORIGIN);
  await runtime.connectServer(LAB_ORIGIN);
  requireServerUpdate(LAB_ID);
  expect(await runtime.command({ action: "list" })).toMatchObject({
    store: { activeProfileId: LAB_ID },
    compatibility: { [LAB_ID]: { blocked: true } },
  });

  expect(await notice("status")).toEqual({
    ok: true,
    required: false,
    isAdmin: null,
    signedIn: null,
  });
  expect(runtime.adminUpdate.status).not.toHaveBeenCalled();
  expect(await notice("open-settings")).toEqual({
    ok: false,
    error: "Memex is changing to another server. Try again.",
  });
  expect(browser.openedTabs).toEqual([]);
});

it("answers the pages of Memex only", async () => {
  expect(await notice("open-settings", "other")).toEqual({
    ok: false,
    error: "Server update notices come from Memex only",
  });
  expect(runtime.browser.openedTabs).toEqual([]);
});
