import { Effect } from "effect";
import type { WebViewNavigationEvent } from "react-native-webview/lib/WebViewTypes";
import type { AuthSessionPayload } from "@app/common/features/auth/services/types";
import { MOBILE_AUTH_SESSION_SYNC_MESSAGE_TYPE } from "@app/common/features/auth/types";
import { openDeviceStorage } from "~/features/core/tests/test-device-storage";
import { NativeOAuthService } from "../services/native-oauth-service";
import {
  emptyShareIntent,
  setupWelcomeScreenTest,
  webViewMessage,
} from "./test-welcome-screen-setup";

const API_ORIGIN = "http://127.0.0.1:54321";
const ARTICLE_URL = "https://example.com/article";
const SECOND_URL = "https://example.com/second";
const RECEIPT = { ok: true as const, processingRequestId: "proc-1" };

const base64Url = (value: object) =>
  btoa(JSON.stringify(value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const sessionExpiringIn = (seconds: number): AuthSessionPayload => ({
  accessToken: `${base64Url({ alg: "none" })}.${base64Url({ sub: "user-1", iss: `${API_ORIGIN}/api/v1/auth`, seconds })}.sig`,
  refreshToken: `refresh-${seconds}`,
  expiresAt: Math.floor(Date.now() / 1000) + seconds,
  tokenType: "bearer",
  providerToken: null,
  providerRefreshToken: null,
});

type Setup = Awaited<ReturnType<typeof setupWelcomeScreenTest>>;

const settle = async (t: Setup) => {
  for (let index = 0; index < 30; index++) await t.flush();
};

/** The app opened from the share sheet, with a refresh endpoint that answers `refresh`. */
const setup = async (refresh: () => Promise<Response>) => {
  const t = await setupWelcomeScreenTest({
    inputs: {
      hasShareIntent: true,
      shareIntent: { ...emptyShareIntent, webUrl: ARTICLE_URL },
    },
  });
  const device = openDeviceStorage();
  Object.assign(t.app.storage.asyncStorage, device.asyncStorage);
  vi.spyOn(globalThis, "fetch").mockImplementation(refresh);
  const oauth = new NativeOAuthService({
    platform: "ios",
    apiUrl: API_ORIGIN,
    publishableKey: "",
    googleWebClientId: "",
    googleIosClientId: "",
    isExpoGo: false,
  });
  vi.spyOn(t.app.services.nativeOAuth, "refreshAuthSession").mockImplementation(
    (session) => oauth.refreshAuthSession(session),
  );
  const sendLink = vi
    .spyOn(t.app.services.welcomeCloud, "saveContentEntity")
    .mockReturnValue(Effect.succeed(RECEIPT));
  await t.flush();
  return { t, sendLink, auth: t.app.globalLogic.plugins.auth, device };
};

// The answer of the auth service for a session that ended.
const refuseSession = async () =>
  Response.json(
    {
      code: "session_not_found",
      message: "Session expired. Sign in again.",
    },
    { status: 401 },
  );

type Test = Awaited<ReturnType<typeof setup>>;
const sharedSaveAuth = ({ auth }: Test) => ({
  hasAuthSession: auth.state.hasAuthSession,
  hasUsableSession: auth.state.currentAuthSession != null,
  sessionReadState: auth.state.nativeAuthSessionState,
});
const isWaitingForSignIn = (test: Test) =>
  test.t.logic.isSharedSaveWaitingForSignIn(
    test.t.logic.state,
    sharedSaveAuth(test),
  );
const sessionError = (test: Test) =>
  test.t.logic.getSharedSaveSessionError(
    test.t.logic.state,
    sharedSaveAuth(test),
  );

/** The sign-in page in the auth web view reports the new session. */
const signInOnAuthPage = async (t: Setup) => {
  t.viewModel().handleAuthWebViewMessage(
    webViewMessage(t.logic.state.authWebViewState!.url, {
      type: MOBILE_AUTH_SESSION_SYNC_MESSAGE_TYPE,
      session: sessionExpiringIn(3600),
    }),
  );
  await settle(t);
};

// The first test of a file loads the app modules: a busy machine needs time.
vi.setConfig({ testTimeout: 30_000 });

describe("WelcomeScreenLogic share without a valid session", () => {
  let test: Awaited<ReturnType<typeof setup>>;

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(async () => {
    await test.t.logic.cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows the sign-in page for a refused session and sends every unsent link after it", async () => {
    test = await setup(refuseSession);
    const { t, sendLink, auth } = test;
    // A first link that could not be sent stays on the device.
    sendLink.mockReturnValueOnce(Effect.fail(new Error("Server down")));
    auth.setNativeAuthSession(sessionExpiringIn(3600));
    await settle(t);
    expect(t.logic.state.linkSaveQueue.items).toMatchObject([
      { url: ARTICLE_URL, status: "failed" },
    ]);
    sendLink.mockClear();

    auth.setNativeAuthSession(sessionExpiringIn(-60));
    t.logic.receiveInputs(
      t.nextInputs({
        shareIntent: { ...emptyShareIntent, webUrl: SECOND_URL },
      }),
    );
    await settle(t);

    expect(sendLink).not.toHaveBeenCalled();
    expect(auth.state.currentAuthSession).toBeNull();
    expect(new URL(t.logic.state.authWebViewState!.url).pathname).toBe("/auth");
    expect(isWaitingForSignIn(test)).toBe(true);

    await signInOnAuthPage(t);

    expect(sendLink.mock.calls.map(([params]) => params.url).sort()).toEqual([
      ARTICLE_URL,
      SECOND_URL,
    ]);
    expect(t.logic.state.authWebViewState).toBeNull();
    expect(t.logic.state.linkSaveQueue.items).toEqual([]);
    expect(t.logic.state.sharedSavePage?.processingRequestId).toBe("proc-1");
    expect(isWaitingForSignIn(test)).toBe(false);
  });

  it("saves a link that was shared while signed out once the person signs in", async () => {
    test = await setup(refuseSession);
    const { t, sendLink, auth } = test;
    // The stored session is still loading: the screen stays optimistic.
    expect(isWaitingForSignIn(test)).toBe(false);
    auth.setNativeAuthSession(null);
    await settle(t);
    expect(t.logic.state.authWebViewState).not.toBeNull();
    expect(isWaitingForSignIn(test)).toBe(true);

    // The person closes the page, then asks for it again.
    t.viewModel().closeAuthWebView();
    expect(t.logic.state.authWebViewState).toBeNull();
    t.logic.promptSaveSignIn();
    await signInOnAuthPage(t);

    expect(sendLink).toHaveBeenCalledTimes(1);
    expect(t.logic.state.sharedSavePage?.processingRequestId).toBe("proc-1");
  });

  /** The app could not read the session for the shared link. */
  const setupFailedRead = async (
    stored: AuthSessionPayload | null = sessionExpiringIn(3600),
  ) => {
    test = await setup(refuseSession);
    const { t, auth, device } = test;
    await t.app.storage.nativeAuthSession.setAuthSession(stored);
    device.lock();
    await auth.loadNativeAuthSession();
    await settle(t);
    device.unlock();
    return {
      ...test,
      // Not through NativeAuthSessionStorage, because it wrote them.
      readStoredSessions: () =>
        device
          .readItems()
          .filter(({ key }) => String(key).includes("native-auth-session"))
          .map(({ value }) => JSON.parse(String(value)).session),
      stored,
    };
  };

  it("offers a retry instead of a sign-in when the stored session cannot be read", async () => {
    const { t, sendLink, readStoredSessions, stored } = await setupFailedRead();

    expect(t.logic.state.authWebViewState).toBeNull();
    expect(isWaitingForSignIn(test)).toBe(false);
    expect(sessionError(test)).toBe("Can't reach your account. Try again.");
    expect(sendLink).not.toHaveBeenCalled();
    expect(readStoredSessions()).toEqual([stored]);

    t.logic.retryFailedSaveUrlRequest();
    await settle(t);

    expect(sessionError(test)).toBeUndefined();
    expect(sendLink).toHaveBeenCalledTimes(1);
    expect(t.logic.state.sharedSavePage?.processingRequestId).toBe("proc-1");
    expect(readStoredSessions()).toEqual([stored]);
  });

  it("sends the link after Back and leaves the person on the dashboard", async () => {
    const { t, sendLink } = await setupFailedRead();

    t.viewModel().returnToDashboardFromSaveOverlay();
    await settle(t);

    expect(sendLink.mock.calls.map(([params]) => params.url)).toEqual([
      ARTICLE_URL,
    ]);
    expect(t.logic.state).toMatchObject({
      sharedSavePage: null,
      childWebViewState: null,
      pendingSharedSaveUrl: null,
      authWebViewState: null,
    });
  });

  it.each([
    { read: "succeeds", sent: [ARTICLE_URL, SECOND_URL], failedUrl: undefined },
    { read: "fails", sent: [], failedUrl: ARTICLE_URL },
  ])(
    "keeps both links when one is shared while Back reads the session and the read $read",
    async ({ sent, failedUrl }) => {
      const { t, sendLink, device } = await setupFailedRead();
      const releaseReads = device.holdReads();

      t.viewModel().returnToDashboardFromSaveOverlay();
      await settle(t);
      t.logic.receiveInputs(
        t.nextInputs({
          shareIntent: { ...emptyShareIntent, webUrl: SECOND_URL },
        }),
      );
      await settle(t);
      // The person is signed in, so nothing asks for a sign-in.
      expect(t.logic.state.authWebViewState).toBeNull();

      if (failedUrl) device.lock();
      releaseReads();
      await settle(t);
      if (failedUrl) device.unlock();

      expect(t.logic.state.authWebViewState).toBeNull();
      expect(sendLink.mock.calls.map(([params]) => params.url).sort()).toEqual(
        sent,
      );
      expect(t.logic.state.saveUrlRequestFailureState?.url).toBe(failedUrl);
      expect(t.logic.state.pendingSharedSaveUrl).toBe(
        failedUrl ? SECOND_URL : null,
      );
    },
  );

  it("asks for a sign-in after Back when the session stays unreadable, then sends the link", async () => {
    const { t, sendLink, device } = await setupFailedRead();
    device.lock();
    t.viewModel().returnToDashboardFromSaveOverlay();
    await settle(t);
    device.unlock();
    expect(t.logic.state.authWebViewState).not.toBeNull();
    expect(sendLink).not.toHaveBeenCalled();

    await signInOnAuthPage(t);
    expect(sendLink).toHaveBeenCalledTimes(1);
  });

  it("asks for a sign-in on a website when no shared link waits for the session", async () => {
    const { t, device } = await setupFailedRead();
    device.lock();
    t.viewModel().returnToDashboardFromSaveOverlay();
    await settle(t);
    device.unlock();
    t.viewModel().closeAuthWebView();

    t.openPage(SECOND_URL);
    await settle(t);
    expect(t.logic.state.authWebViewState).not.toBeNull();
  });

  it("does not open the sign-in page while Retry reads the session", async () => {
    const { t, sendLink, device } = await setupFailedRead();
    const releaseReads = device.holdReads();

    t.logic.retryFailedSaveUrlRequest();
    await settle(t);
    const child = t.logic.state.childWebViewState!;
    // The page of the link reports its load in the meantime.
    t.viewModel().handleChildWebViewLoadEnd({
      nativeEvent: { url: child.url, title: "", loading: false },
    } as WebViewNavigationEvent);
    expect(t.logic.state.childWebViewState).not.toBe(child);
    await settle(t);
    expect(t.logic.state.authWebViewState).toBeNull();

    releaseReads();
    await settle(t);
    expect(t.logic.state.authWebViewState).toBeNull();
    expect(sendLink).toHaveBeenCalledTimes(1);
  });

  it("asks for a sign-in when the retry finds no stored session", async () => {
    const { t, sendLink } = await setupFailedRead(null);
    t.logic.retryFailedSaveUrlRequest();
    await settle(t);

    expect(t.logic.state.authWebViewState).not.toBeNull();
    expect(isWaitingForSignIn(test)).toBe(true);
    expect(sendLink).not.toHaveBeenCalled();
  });

  it("keeps the session when the refresh fails for another reason and retries the shared link", async () => {
    test = await setup(async () => {
      throw new TypeError("Network request failed");
    });
    const { t, sendLink, auth } = test;
    auth.setNativeAuthSession(sessionExpiringIn(-60));
    await settle(t);

    expect(auth.state.currentAuthSession).not.toBeNull();
    expect(t.logic.state.authWebViewState).toBeNull();
    expect(t.logic.getFailedSharedSave(t.logic.state)?.error).toBe(
      "Network request failed",
    );

    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      const session = sessionExpiringIn(3600);
      return Response.json({
        access_token: session.accessToken,
        refresh_token: session.refreshToken,
        token_type: "bearer",
        expires_at: session.expiresAt,
        user: { id: "user-1" },
      });
    });
    t.logic.retryFailedSaveUrlRequest();
    await settle(t);

    expect(sendLink).toHaveBeenCalledTimes(1);
    expect(t.logic.getFailedSharedSave(t.logic.state)).toBeUndefined();
  });
});
