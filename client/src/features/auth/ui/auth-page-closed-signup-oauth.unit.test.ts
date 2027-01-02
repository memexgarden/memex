// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://app.example.com/" }
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAuthFormLogic } from "./test-auth-form-logic";
import { closeAuthPages, createAuthPageLogic } from "./test-auth-page-logic";

const ORIGIN = "https://instance.example.com";

vi.mock("@/features/core/utils/api-url", async (importActual) => ({
  ...(await importActual<object>()),
  getClientPublicEndpoints: () => ({
    publicOrigin: ORIGIN,
    authUrl: `${ORIGIN}/auth`,
    providerRuntimeUrl: "https://provider.example.com",
  }),
  getMemexWebRuntimeConfig: () => ({
    publicOrigin: ORIGIN,
    capabilities: {},
  }),
}));

afterEach(async () => {
  await closeAuthPages();
  vi.restoreAllMocks();
});

describe("provider sign-in for a guest when sign-up is closed", () => {
  it("starts a normal web and mobile provider sign-in instead of linking the guest", async () => {
    const adminUpdate = {
      setupState: vi.fn(() =>
        Effect.succeed({
          needsAdmin: false,
          signUpOpen: false,
          instanceSetupPending: false,
          publicOrigin: ORIGIN,
          oauthProviders: ["google"],
          defaults: { socialProviderMode: "disabled" as const },
        }),
      ),
      createSetupAdmin: vi.fn(() => Effect.void),
    };

    const webPage = createAuthPageLogic({ adminUpdate });
    webPage.auth.getCurrentAuthUser.mockResolvedValue({
      uid: "guest-1",
      isAnonymous: true,
    });
    await webPage.logic.initialize();
    const webProps = webPage.logic.getAuthPageProps();
    await Effect.runPromise(webProps.instanceAdminSetup!.readState());
    await webProps.authService.signInWithOAuth("google");
    expect(webPage.auth.linkOAuthIdentity).not.toHaveBeenCalled();
    expect(webPage.auth.requestOAuth).toHaveBeenCalledOnce();

    const mobilePage = createAuthPageLogic({
      adminUpdate,
      hasNativeOAuth: true,
    });
    mobilePage.auth.getCurrentAuthUser.mockResolvedValue({
      uid: "guest-1",
      isAnonymous: true,
    });
    await mobilePage.logic.initialize();
    const mobileProps = mobilePage.logic.getAuthPageProps();
    await Effect.runPromise(mobileProps.instanceAdminSetup!.readState());
    const pending = mobileProps.mobileOAuthBridge!.requestOAuth("google");
    pending.catch(() => {});
    await vi.waitFor(() =>
      expect(mobilePage.postMessage).toHaveBeenCalledOnce(),
    );
    expect(mobilePage.auth.refreshIdToken).not.toHaveBeenCalled();
    expect(mobilePage.nativeMessages()[0]).not.toHaveProperty(
      "linkAccessToken",
    );
  });
});

it("links a guest without a loss warning when sign-up is open after a failed setup read", async () => {
  const setupState = vi
    .fn()
    .mockReturnValueOnce(Effect.fail(new Error("Setup unavailable")))
    .mockReturnValue(Effect.succeed({ needsAdmin: false, signUpOpen: true }));
  const page = createAuthPageLogic({
    adminUpdate: { setupState, createSetupAdmin: () => Effect.void },
  });
  page.auth.getCurrentAuthUser.mockResolvedValue({
    uid: "guest-1",
    isAnonymous: true,
  });
  await page.logic.initialize();
  const { authService, instanceAdminSetup } = page.logic.getAuthPageProps();
  const { logic: form } = createAuthFormLogic({
    authService,
    instanceAdminSetup,
  });
  await form.initialize();
  expect(form.state.error).toBe("Setup unavailable");
  const unmount = form.plugins.confirmation.mountDialog();
  try {
    const signIn = form.signInWithOAuth("google");
    await vi.waitFor(() =>
      expect(page.auth.linkOAuthIdentity).toHaveBeenCalledOnce(),
    );
    await signIn;
    expect(form.plugins.confirmation.state.request).toBeNull();
    expect(page.auth.requestOAuth).not.toHaveBeenCalled();
    expect(setupState).toHaveBeenCalledTimes(2);
  } finally {
    unmount();
    await form.cleanup();
  }
});
