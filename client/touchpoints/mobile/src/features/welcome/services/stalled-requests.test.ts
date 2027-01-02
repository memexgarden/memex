/** Requests of the phone to a server that takes them and never answers. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { stalledFetch } from "~/features/core/tests/stalled-fetch";
import { NativeAuthBrowserService } from "./native-auth-browser-service";
import { NativeOAuthService } from "./native-oauth-service";
import { WelcomeCloudService } from "./welcome-cloud-service";

const authSession = {
  accessToken: "access",
  refreshToken: "refresh",
} as Parameters<NativeOAuthService["refreshAuthSession"]>[0];
const target = {
  functionsUrl: "https://memex.test",
  publishableKey: "",
  authSession,
};

const oauth = (
  loadGoogleSignin?: ConstructorParameters<
    typeof NativeOAuthService
  >[0]["loadGoogleSignin"],
) =>
  new NativeOAuthService({
    platform: "ios",
    apiUrl: "https://memex.test",
    publishableKey: "",
    googleWebClientId: "web",
    googleIosClientId: "ios",
    isExpoGo: false,
    loadGoogleSignin,
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", stalledFetch);
  vi.stubGlobal("expo", {
    uuidv4: () => "00000000-0000-4000-8000-000000000000",
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  [
    "a session refresh",
    60_000,
    "The sign-in server did not answer",
    () => runBoundaryEffect(oauth().refreshAuthSession(authSession)),
  ],
  [
    "a request to link an account",
    60_000,
    "The sign-in server did not answer",
    () =>
      oauth().requestAuthorizeUrl({
        provider: "twitter",
        callbackUrl: "memex://auth/callback",
        linkAccessToken: "access",
      }),
  ],
  [
    "a shared image",
    60_000,
    "Loading the shared image timed out",
    () =>
      runBoundaryEffect(
        new WelcomeCloudService({ fetch: stalledFetch }).saveSharedImageUrl({
          ...target,
          url: "https://example.com/photo.jpg",
        }),
      ),
  ],
])("ends %s that gets no answer", async (_name, limitMs, message, send) => {
  const outcome = vi.fn();
  void send().catch((error: Error) => outcome(error.message));
  await vi.advanceTimersByTimeAsync(limitMs - 1);
  expect(outcome).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(outcome).toHaveBeenCalledWith(expect.stringContaining(message));
});

it("ends a note whose answer stops after the headers", async () => {
  let signal: AbortSignal | null | undefined;
  const service = new WelcomeCloudService({
    fetch: async (_url, init) => {
      signal = init?.signal;
      return new Response(new ReadableStream());
    },
  });
  const outcome = vi.fn();
  void runBoundaryEffect(service.savePageAnnotation(target, {} as never)).catch(
    (error: Error) => outcome(error.message),
  );
  await vi.advanceTimersByTimeAsync(17_999);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signal?.aborted).toBe(true);
  expect(outcome).toHaveBeenCalledWith(
    expect.stringContaining("Saving this note timed out"),
  );
});

it("signs in with Google after its module failed to load once", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
      token_type: "bearer",
      user: { id: "user" },
    }),
  );
  const google = oauth(
    vi
      .fn()
      .mockRejectedValueOnce(new Error("No module"))
      .mockResolvedValue({
        configure() {},
        signOut: async () => null,
        signIn: async () => ({ type: "success", data: { idToken: "google" } }),
      }),
  );

  await expect(google.signInWithGoogle()).rejects.toThrow("No module");
  await expect(google.signInWithGoogle()).resolves.toMatchObject({
    accessToken: "new-access",
    refreshToken: "new-refresh",
  });
});

it("opens the sign-in page after the browser module failed to load once", async () => {
  const url = "memex://auth?code=1";
  const browser = new NativeAuthBrowserService({
    platform: "ios",
    loadWebBrowser: vi
      .fn()
      .mockRejectedValueOnce(new Error("No module"))
      .mockResolvedValue({
        maybeCompleteAuthSession() {},
        openAuthSessionAsync: async () => ({ type: "success", url }),
      }),
  });
  const open = () =>
    browser.openAuthSession("https://memex.test", "memex://auth");

  await expect(open()).rejects.toThrow("No module");
  await expect(open()).resolves.toEqual({ status: "success", url });
});
