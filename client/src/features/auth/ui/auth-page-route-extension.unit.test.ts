import { expect, it, vi } from "vitest";
import { authUser } from "../utils/test-auth-background";
import { isCompletingAuth } from "./auth-page-route-logic";
import { createAuthPageRouteLogic } from "./test-auth-page-route-logic";

const PROBE = "MEMEX_EXTENSION_CONNECT_PROBE";
const REQUEST = "MEMEX_EXTENSION_CONNECT_REQUEST";
const COMPLETE = "MEMEX_EXTENSION_PAIRING_READY";
const DASHBOARD = ["prepare /dashboard", "open /dashboard"];
/** The extension has this account on the server of the page. */
const usesThisServer = (accountId: string | null) => ({
  status: "ok",
  isActiveOrigin: true,
  accountId,
});

it.each([
  { place: "another server", probe: { status: "ok", isActiveOrigin: false } },
  { place: "this server", probe: usesThisServer("other") },
])(
  "connects the extension on $place before the dashboard opens",
  async ({ probe }) => {
    const { logic, route, createCode, sentToExtension } =
      await createAuthPageRouteLogic({
        extension: { probe },
      });
    await logic.handleAuthSuccess();

    expect(sentToExtension()).toEqual([PROBE, REQUEST, COMPLETE]);
    expect(createCode).toHaveBeenCalledOnce();
    expect(route).toEqual(DASHBOARD);
    await logic.cleanup();
  },
);

it("waits for the person before it opens the dashboard", async () => {
  const answer = Promise.withResolvers<object>();
  const { logic, route } = await createAuthPageRouteLogic({
    extension: { connect: answer.promise },
  });
  const done = logic.handleAuthSuccess();
  await vi.waitFor(() => expect(logic.state.isWaitingForExtension).toBe(true));
  expect(isCompletingAuth(logic.state)).toBe(true);
  expect(route).toEqual([]);

  answer.resolve({ status: "denied" });
  await done;
  expect(logic.state).toMatchObject({
    isWaitingForExtension: false,
    extensionOffer: null,
  });
  expect(route).toEqual(DASHBOARD);
  await logic.cleanup();
});

it.each([
  { change: "signs out", account: null, answer: { status: "denied" } },
  {
    change: "changes the account",
    account: authUser("other"),
    answer: { status: "approved", instanceId: "i", nonce: "n" },
  },
])(
  "does not open the page of the first account when another tab $change",
  async ({ account, answer }) => {
    const held = Promise.withResolvers<object>();
    const { logic, background, route, signedIn, captureError } =
      await createAuthPageRouteLogic({ extension: { connect: held.promise } });
    const done = logic.handleAuthSuccess();
    await vi.waitFor(() =>
      expect(logic.state.isWaitingForExtension).toBe(true),
    );
    background.server.authUser = account;
    background.authListeners.send(account);
    held.resolve(answer);
    await done;

    expect(signedIn).toEqual([]);
    expect(route).toEqual([]);
    expect(logic.state.extensionOffer).toBeNull();
    expect(isCompletingAuth(logic.state)).toBe(false);
    expect(captureError).not.toHaveBeenCalled();
    await logic.cleanup();
  },
);

it("signs in as before without the extension", async () => {
  const { logic, route, createCode, captureError } =
    await createAuthPageRouteLogic();
  await logic.handleAuthSuccess();

  expect(route).toEqual(DASHBOARD);
  expect(createCode).not.toHaveBeenCalled();
  expect(captureError).not.toHaveBeenCalled();
  await logic.cleanup();
});

it.each([false, true])(
  "offers recovery when the extension takes the probe but cannot answer (existing session: %s)",
  async (hasUser) => {
    const { logic, route, captureError, createCode, sentToExtension } =
      await createAuthPageRouteLogic({
        hasUser,
        extension: { probe: { status: "error" } },
      });
    if (hasUser) await checked(logic);
    else await logic.handleAuthSuccess();

    expect(route).toEqual([]);
    expect(logic.state.extensionOffer?.error).toContain("chrome://extensions");
    expect(isCompletingAuth(logic.state)).toBe(false);
    expect(captureError).toHaveBeenCalledOnce();
    expect(createCode).not.toHaveBeenCalled();

    logic.continueSignedIn();
    await vi.waitFor(() => expect(route).toEqual(DASHBOARD));
    expect(sentToExtension()).toEqual([PROBE]);
    await logic.cleanup();
  },
);

it("reports the probe failure without displaying its technical details", async () => {
  const { logic, route, captureError } = await createAuthPageRouteLogic({
    extension: { probe: { status: "error", message: "No background" } },
  });
  await logic.handleAuthSuccess();

  expect(route).toEqual([]);
  expect(logic.state.extensionOffer?.error).toContain("did not respond");
  expect(captureError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ error: new Error("No background") }),
  );
  await logic.cleanup();
});

it("shows a failed connection, and the person can continue", async () => {
  const { logic, route, signedIn, userId, captureError } =
    await createAuthPageRouteLogic({
      extension: { complete: { status: "error", message: "Code expired" } },
    });
  await logic.handleAuthSuccess();

  expect(logic.state.extensionOffer).toMatchObject({ error: "Code expired" });
  expect(isCompletingAuth(logic.state)).toBe(false);
  expect(captureError).toHaveBeenCalledOnce();
  expect(route).toEqual([]);

  logic.continueSignedIn();
  await vi.waitFor(() => expect(route).toEqual(DASHBOARD));
  expect(signedIn).toEqual([userId]);
  expect(logic.state.extensionOffer).toBeNull();
  await logic.cleanup();
});

it.each([
  { isAuthRelay: true },
  { isOAuthAuthorizeFlow: true },
  { isObsidianBrowserAuthFlow: true },
])(
  "leaves the extension alone in the flow of another app: %o",
  async (flow) => {
    const { logic, sentToExtension } = await createAuthPageRouteLogic({
      ...flow,
      hasUser: true,
      extension: {},
    });
    vi.spyOn(window.location, "assign").mockImplementation(() => {});
    expect(logic.state.isCheckingExtension).toBe(false);
    await logic.handleAuthSuccess();

    expect(sentToExtension()).toEqual([]);
    await logic.cleanup();
  },
);

it("leaves the extension alone in the mobile app", async () => {
  const { logic, sentToExtension } = await createAuthPageRouteLogic({
    hasUser: true,
    extension: {},
    hostEnvironment: {
      presentation: "touch",
      deviceType: "phone",
      capabilities: {
        nativeShell: true,
        nativeOAuth: true,
        nativePurchases: false,
        nativeRestorePurchases: false,
        nativeShare: false,
        nativeBrowser: false,
      },
    },
  });
  await logic.handleAuthSuccess();
  expect(sentToExtension()).toEqual([]);
  await logic.cleanup();
});

const checked = (logic: { state: { isCheckingExtension: boolean } }) =>
  vi.waitFor(() => expect(logic.state.isCheckingExtension).toBe(false));

it.each([
  { state: "on another server", extension: {} },
  {
    state: "with another account",
    extension: { probe: usesThisServer("other") },
  },
  { state: "signed out", extension: { probe: usesThisServer(null) } },
])(
  "offers a signed-in person to connect an extension $state",
  async ({ extension }) => {
    const { logic, userId, route, sentToExtension } =
      await createAuthPageRouteLogic({ hasUser: true, extension });
    await checked(logic);

    expect(logic.state.extensionOffer).toEqual({
      email: `${userId}@example.com`,
      isNewUser: false,
      error: null,
    });
    expect(route).toEqual([]);

    logic.continueSignedIn();
    await vi.waitFor(() => expect(route).toEqual(DASHBOARD));
    expect(sentToExtension()).toEqual([PROBE]);
    await logic.cleanup();
  },
);

it.each([
  { place: "with the same account", isInstalled: true },
  { place: "missing", isInstalled: false },
])(
  "opens the dashboard for a signed-in person, extension $place",
  async ({ isInstalled }) => {
    const probe = Promise.withResolvers<object>();
    const { logic, userId, route, createCode, sentToExtension } =
      await createAuthPageRouteLogic({
        hasUser: true,
        extension: isInstalled ? { probe: probe.promise } : undefined,
      });
    probe.resolve(usesThisServer(userId));
    await checked(logic);
    expect(logic.state.extensionOffer).toBeNull();
    // The form finds the session and completes it.
    await logic.handleAuthSuccess();

    expect(route).toEqual(DASHBOARD);
    expect(sentToExtension()).toEqual(isInstalled ? [PROBE] : []);
    expect(createCode).not.toHaveBeenCalled();
    await logic.cleanup();
  },
);

it("connects the extension when the page returns from a provider", async () => {
  const { logic, route, sentToExtension } = await createAuthPageRouteLogic({
    hasUser: true,
    isProviderReturn: true,
    extension: {},
  });
  expect(logic.state.isCheckingExtension).toBe(false);
  await logic.handleAuthSuccess();

  expect(sentToExtension()).toEqual([PROBE, REQUEST, COMPLETE]);
  expect(route).toEqual(DASHBOARD);
  await logic.cleanup();
});

it("connects the account that signs in after the first one left", async () => {
  const { logic, route, sentToExtension } = await createAuthPageRouteLogic({
    hasUser: true,
    extension: {},
  });
  await checked(logic);
  logic.closeExtensionOffer();
  expect(logic.state.extensionOffer).toBeNull();
  await logic.handleAuthSuccess();

  expect(sentToExtension()).toEqual([PROBE, PROBE, REQUEST, COMPLETE]);
  expect(route).toEqual(DASHBOARD);
  await logic.cleanup();
});

it("still signs a persisted demo user out", async () => {
  const { logic, background } = await createAuthPageRouteLogic({
    hasUser: true,
    extension: {},
    isDemoOwner: true,
  });
  await vi.waitFor(() => expect(background.server.authUser).toBeNull());
  expect(logic.state.extensionOffer).toBeNull();
  await logic.cleanup();
});

it("shows the form for a new password, not the offer", async () => {
  const { logic } = await createAuthPageRouteLogic({
    hasUser: true,
    extension: {},
    path: "/auth?mode=recovery",
  });
  expect(logic.state.isCheckingExtension).toBe(false);
  expect(logic.state.extensionOffer).toBeNull();
  await logic.cleanup();
});

it("does not commit the old account on Continue if another tab changes account during an error offer", async () => {
  const { logic, background, signedIn, route } = await createAuthPageRouteLogic(
    {
      extension: {
        complete: { status: "error", message: "The code expired" },
      },
    },
  );
  await logic.handleAuthSuccess();
  expect(logic.state.extensionOffer?.error).toBe("The code expired");

  const other = authUser("other");
  background.server.authUser = other;
  background.authListeners.send(other);
  logic.continueSignedIn();
  await vi.waitFor(() => expect(logic.state.completeAuthState).toBe("success"));
  expect(signedIn).toEqual([]);
  expect(route).toEqual([]);
  await logic.cleanup();
});
