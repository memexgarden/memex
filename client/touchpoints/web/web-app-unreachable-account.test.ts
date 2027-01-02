import { expect, it, vi } from "vitest";
import { setupLogicTest } from "@/features/core/tests/full-application";
import {
  openAppWithStoredSession,
  speedUpWaits,
} from "@/features/global-ui-state/ui/test-fixtures/stored-session-app";
import {
  WebAppInnerLogic,
  type WebAppInnerLogicInputs,
} from "./web-app-inner-logic";

type App = Awaited<ReturnType<typeof openAppWithStoredSession>>;

/** Opens a page with what the app knows of the account at this moment. */
async function openPage(
  { bgModules, globalLogic }: App,
  inputs: Partial<WebAppInnerLogicInputs> = {},
) {
  const { user, hasAuthSession, twitterBotDashboardViewer } = globalLogic.state;
  const { logic } = await setupLogicTest(
    {},
    () =>
      new WebAppInnerLogic({
        initialInputs: {
          auth: bgModules.auth,
          bgModules,
          globalLogic,
          hasAuthSession,
          loadState: "success",
          user,
          pathname: "/dashboard",
          search: "",
          twitterBotDashboardTid: null,
          twitterBotDashboardViewer,
          navigate: () => {},
          renderBeforeLoad: false,
          hasAccountLeft: false,
          ...inputs,
        },
      }),
  );
  return logic;
}

const recoveryReports = ({ capturedErrors }: App) =>
  capturedErrors.flatMap((event) =>
    event.type === "captureError" &&
    event.options?.context?.startsWith("web-app:")
      ? [event.options.context]
      : [],
  );

/** A signed-in app that lost the network at its start, and has no profile. */
async function openAppWithoutProfile() {
  const app = await openAppWithStoredSession();
  const storeProfile = await app.removeProfile();
  const goOnline = app.failRequests("memex_get_current_user_boot_bundle");
  await app.globalLogic.refreshGlobalState();
  goOnline();
  expect(app.globalLogic.state).toMatchObject({
    loadState: "success",
    user: null,
    hasAuthSession: true,
  });
  return { ...app, storeProfile };
}

it.each([
  ["stays missing", false],
  ["cannot be read", true],
])(
  "keeps the session of an account whose profile %s, and opens it on a retry",
  async (_name, isReadFailing) => {
    const app = await openAppWithoutProfile();
    const goOnline = isReadFailing
      ? app.failRequests("memex_get_page_user_profile")
      : undefined;
    const waitUntil = speedUpWaits();
    const pages = await Promise.all(
      ["/dashboard", "/search", "/views/view-1", "/invite", "/auth"].map(
        (pathname) => openPage(app, { pathname }),
      ),
    );
    const access = () => pages.map(({ state }) => state.accountAccess);

    await waitUntil(() => !access().includes("unknown"));
    expect(new Set(access())).toEqual(new Set(["unreachable"]));
    expect(app.hasStoredSession()).toBe(true);
    expect(app.globalLogic.state.hasAuthSession).toBe(true);
    expect(recoveryReports(app)).toEqual(
      pages.map(() => "web-app:recoverMissingUser"),
    );

    await app.storeProfile();
    goOnline?.();
    const [page] = pages;
    page.retryAccount();
    expect(page.state.accountAccess).toBe("retrying");
    await waitUntil(() => page.state.accountAccess !== "retrying");
    expect(page.state.accountAccess).toBe("unknown");
    expect(app.globalLogic.state.user?.id).toBe(app.firstUser.id);
  },
  60_000,
);

it("does not wait for the profile on a page that opens without it", async () => {
  const app = await openAppWithoutProfile();
  const page = await openPage(app, {
    pathname: "/read/item-1",
    skipAuthBootGate: true,
  });
  expect(page.state.accountAccess).toBe("unknown");
  expect(recoveryReports(app)).toEqual([]);
}, 30_000);

it("offers the sign-out of an unreachable account again after it fails", async () => {
  const app = await openAppWithoutProfile();
  // The page does not wait here, so that only the sign-out runs.
  const page = await openPage(app, { skipAuthBootGate: true });
  const request = app.holdNext("sign-out");
  const failed = page.signOut();
  await request.reached;
  request.fail(new Error("server down"));
  await failed;
  expect(page.state.signOutState).toBe("error");
  expect(app.hasStoredSession()).toBe(true);
  expect(app.globalLogic.state.hasAuthSession).toBe(true);
  expect(recoveryReports(app)).toEqual(["web-app:signOutUnreachableAccount"]);

  await page.signOut();
  expect(page.state.signOutState).toBe("success");
  expect(app.hasStoredSession()).toBe(false);
  expect(app.globalLogic.state.hasAuthSession).toBe(false);
}, 30_000);

it("opens the account when a retry can read the session", async () => {
  const app = await openAppWithStoredSession({ isOffline: true });
  const { globalLogic, server, firstUser } = app;
  await globalLogic.refreshGlobalState();
  const page = await openPage(app);

  page.retryAccount();
  await vi.waitFor(() => expect(page.state.readSessionState).toBe("success"));
  expect(globalLogic.state.hasAuthSession).toBeNull();

  server.isOffline = false;
  page.retryAccount();
  expect(page.state.readSessionState).toBe("running");
  await vi.waitFor(() => expect(page.state.readSessionState).toBe("success"), {
    timeout: 10_000,
  });
  expect(globalLogic.state).toMatchObject({
    user: { id: firstUser.id },
    hasAuthSession: true,
  });
}, 30_000);

it.each([
  ["cannot be read", true, "unreachable"],
  ["is gone", false, "unknown"],
] as const)(
  "signs nobody out by itself when the session %s",
  async (_name, isStored, accountAccess) => {
    const app = await openAppWithStoredSession({
      isOffline: true,
      initialUser: (user) => user,
    });
    if (!isStored) app.signOutElsewhere();
    const waitUntil = speedUpWaits();

    const page = await openPage(app, { user: null });
    await waitUntil(
      () =>
        page.state.accountAccess === "unreachable" ||
        app.globalLogic.state.hasAuthSession === false,
    );

    expect(page.state.accountAccess).toBe(accountAccess);
    expect(app.globalLogic.state.hasAuthSession).toBe(isStored);
    expect(app.hasStoredSession()).toBe(isStored);
  },
  30_000,
);
