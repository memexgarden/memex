import { Effect } from "effect";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  getOAuthTwoFactorChallenge,
  OAuthTwoFactorRequired,
  parseOAuthCallbackUrl,
} from "@app/common/features/core/utils/instance/oauth-callback";
import { toAuthSessionPayload } from "@app/common/features/core/utils/instance/memex-auth-payload";
import type { AuthSessionPayload } from "@app/common/features/auth/services/types";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { AuthSessionRejected } from "../utils/auth-session-rejected";
import { calculateSha256Base64 } from "../../core/utils/sha256";
import { attempt, withRequestLimit } from "../../core/utils/with-request-limit";
import type { NativeOAuthProvider, NativeOAuthServiceInterface } from "./types";

type GoogleSigninApi =
  (typeof import("@react-native-google-signin/google-signin"))["GoogleSignin"];

type NativeOAuthPlatform = "ios" | "android";

/** Longer than the wait of the link queue, which shows its own message. */
const REQUEST_LIMIT = {
  timeoutMs: 60_000,
  timeoutMessage:
    "The sign-in server did not answer. Check your connection and try again.",
};

export interface NativeOAuthServiceDependencies {
  platform: NativeOAuthPlatform;
  apiUrl: string;
  publishableKey: string;
  googleWebClientId: string;
  googleIosClientId: string;
  isExpoGo: boolean;
  loadGoogleSignin?(): Promise<GoogleSigninApi>;
}

function logNativeMobileOAuth(
  _message: string,
  _details?: Record<string, unknown>,
) {
  return;
}

export class NativeOAuthService implements NativeOAuthServiceInterface {
  private googleSigninPromise: Promise<GoogleSigninApi> | null = null;
  private googleConfigKey: string | null = null;

  constructor(private readonly deps: NativeOAuthServiceDependencies) {}

  signInWithGoogle(): Promise<AuthSessionPayload> {
    return runBoundaryEffect(
      Effect.gen({ self: this }, function* () {
        if (this.deps.isExpoGo) {
          return yield* Effect.fail(
            new Error(
              "Google sign-in requires a development build or production app. Expo Go is not supported.",
            ),
          );
        }

        const googleSignin = yield* attempt(() => this.getGoogleSignin());
        yield* Effect.try({
          try: () => this.configureGoogleSignin(googleSignin),
          catch: (error) => error,
        });

        if (this.deps.platform === "android") {
          yield* attempt(() =>
            googleSignin.hasPlayServices({
              showPlayServicesUpdateDialog: true,
            }),
          );
        }

        yield* attempt(() => googleSignin.signOut()).pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              logNativeMobileOAuth("native-google-sign-in:sign-out-skipped", {
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
          ),
        );

        const signInResult = yield* attempt(() => googleSignin.signIn());
        if (signInResult.type !== "success") {
          return yield* Effect.fail(new Error("OAuth login cancelled"));
        }

        const idToken = signInResult.data.idToken;
        if (!idToken) {
          return yield* Effect.fail(
            new Error("Native Google sign-in did not return an ID token"),
          );
        }

        return yield* this.exchange("id_token", {
          provider: "google",
          id_token: idToken,
        });
      }),
    );
  }

  requestAuthorizeUrl(params: {
    provider: NativeOAuthProvider;
    callbackUrl: string;
    scopes?: string;
    linkAccessToken?: string;
  }): Promise<string> {
    return runBoundaryEffect(
      Effect.gen({ self: this }, function* () {
        const callback = new URL(params.callbackUrl);
        const requestId = globalThis.expo.uuidv4();
        const verifier = Array.from({ length: 3 }, () =>
          globalThis.expo.uuidv4().replace(/-/g, ""),
        ).join("");
        callback.searchParams.set("memex_native_oauth", requestId);
        callback.searchParams.set("memex_native_provider", params.provider);
        const authorize = new URL(
          params.linkAccessToken
            ? "/api/v1/auth/user/identities/authorize"
            : "/api/v1/auth/authorize",
          this.deps.apiUrl,
        );
        authorize.searchParams.set(
          "provider",
          params.provider === "twitter" ? "x" : params.provider,
        );
        authorize.searchParams.set("redirect_to", callback.href);
        if (params.scopes) authorize.searchParams.set("scopes", params.scopes);
        authorize.searchParams.set("code_challenge_method", "S256");
        const challenge = calculateSha256Base64(verifier)
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "");
        authorize.searchParams.set("code_challenge", challenge);
        // One pending request per instance. Starting again replaces an abandoned
        // login, and a return from an older login cannot consume the new proof.
        yield* attempt(() =>
          AsyncStorage.setItem(
            this.proofKey,
            JSON.stringify({
              requestId,
              verifier,
              provider: params.provider,
              callback: callback.href.split("?")[0],
              expiresAt: Date.now() + 10 * 60 * 1000,
            }),
          ),
        );
        if (params.linkAccessToken) {
          authorize.searchParams.set("skip_http_redirect", "true");
          const { response, result } = yield* this.request(authorize, {
            headers: {
              "x-memex-key": this.deps.publishableKey,
              authorization: "Bearer " + params.linkAccessToken,
            },
          });
          if (!response.ok || typeof result.url !== "string") {
            return yield* Effect.fail(
              new Error(
                "Could not link this provider to your current account.",
              ),
            );
          }
          return result.url;
        }
        return authorize.href;
      }),
    );
  }

  /**
   * Completes a sign-in the app started itself. Every callback, with a code
   * or with tokens, must name the pending request this app stored (and not
   * expired), so a callback someone else crafted cannot sign the app in.
   */
  completeFromCallbackUrl(callbackUrl: string): Promise<AuthSessionPayload> {
    return runBoundaryEffect(
      Effect.gen({ self: this }, function* () {
        const callback = new URL(callbackUrl);
        const raw = yield* attempt(() => AsyncStorage.getItem(this.proofKey));
        const proof =
          raw &&
          (yield* Effect.try({
            try: () => JSON.parse(raw),
            catch: (error) => error,
          }));
        if (
          !proof ||
          proof.expiresAt <= Date.now() ||
          proof.requestId !== callback.searchParams.get("memex_native_oauth") ||
          proof.provider !==
            callback.searchParams.get("memex_native_provider") ||
          proof.callback !== callback.href.split("?")[0]
        ) {
          return yield* Effect.fail(
            new Error("The sign-in request has expired. Please sign in again."),
          );
        }
        const challenge = getOAuthTwoFactorChallenge(callback.hash);
        if (challenge) {
          return yield* Effect.fail(new OAuthTwoFactorRequired(challenge));
        }
        const {
          code,
          accessToken,
          refreshToken,
          error: callbackError,
        } = parseOAuthCallbackUrl(callbackUrl);
        if (callbackError) {
          return yield* Effect.fail(new Error(callbackError));
        }
        yield* attempt(() => AsyncStorage.removeItem(this.proofKey));
        if (code) {
          return yield* this.exchange("pkce", {
            auth_code: code,
            code_verifier: proof.verifier,
          });
        }
        if (!accessToken || !refreshToken) {
          return yield* Effect.fail(
            new Error("Missing OAuth callback parameters"),
          );
        }
        const session = yield* this.exchange("refresh_token", {
          refresh_token: refreshToken,
        });
        const fragment = new URLSearchParams(callback.hash.slice(1));
        return {
          ...session,
          providerToken:
            fragment.get("provider_token") ?? session.providerToken,
          providerRefreshToken:
            fragment.get("provider_refresh_token") ??
            session.providerRefreshToken,
        };
      }),
    );
  }

  private get proofKey(): string {
    return "memex-native-oauth:" + new URL(this.deps.apiUrl).origin;
  }

  private exchange(
    grant: "pkce" | "id_token" | "refresh_token",
    credentials: Record<string, string>,
  ): Effect.Effect<AuthSessionPayload, unknown> {
    return this.requestToken(grant, credentials).pipe(
      Effect.flatMap(({ response, result }) =>
        Effect.try({
          try: () => this.readSession(response, result),
          catch: (error) => error,
        }),
      ),
    );
  }

  private request(url: URL, init: RequestInit) {
    return withRequestLimit({
      ...REQUEST_LIMIT,
      request: (signal) =>
        Effect.gen(function* () {
          const response = yield* attempt(() =>
            fetch(url.href, { ...init, redirect: "error", signal }),
          );
          return { response, result: yield* attempt(() => response.json()) };
        }),
    });
  }

  private requestToken(
    grant: "pkce" | "id_token" | "refresh_token",
    credentials: Record<string, string>,
  ) {
    const url = new URL("/api/v1/auth/token", this.deps.apiUrl);
    url.searchParams.set("grant_type", grant);
    return this.request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-memex-key": this.deps.publishableKey,
        authorization: "Bearer " + this.deps.publishableKey,
      },
      body: JSON.stringify(credentials),
    });
  }

  private readSession(
    response: Response,
    result: Awaited<ReturnType<Response["json"]>>,
  ): AuthSessionPayload {
    if (
      response.status === 401 &&
      result.code === "mfa_required" &&
      typeof result.challenge === "string"
    ) {
      throw new OAuthTwoFactorRequired(result.challenge);
    }
    if (
      !response.ok ||
      typeof result.access_token !== "string" ||
      typeof result.refresh_token !== "string"
    ) {
      throw new Error(
        "The sign-in request could not be completed. Please sign in again.",
      );
    }
    return toAuthSessionPayload(result);
  }

  /** Fails with AuthSessionRejected when the server ended the session. */
  refreshAuthSession(
    session: AuthSessionPayload,
  ): Effect.Effect<AuthSessionPayload, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { response, result } = yield* this.requestToken("refresh_token", {
        refresh_token: session.refreshToken,
      });
      if (response.status === 401 && result.code !== "mfa_required") {
        return yield* Effect.fail(new AuthSessionRejected());
      }
      return yield* Effect.try({
        try: () => this.readSession(response, result),
        catch: (error) => error,
      });
    });
  }

  private async getGoogleSignin(): Promise<GoogleSigninApi> {
    if (!this.googleSigninPromise) {
      this.googleSigninPromise = runBoundaryEffect(
        attempt(() =>
          this.deps.loadGoogleSignin
            ? this.deps.loadGoogleSignin()
            : import("@react-native-google-signin/google-signin").then(
                (module) => module.GoogleSignin,
              ),
        ).pipe(
          // The next sign-in loads it again.
          Effect.onError(() =>
            Effect.sync(() => {
              this.googleSigninPromise = null;
            }),
          ),
        ),
      );
    }
    return this.googleSigninPromise;
  }

  private configureGoogleSignin(googleSignin: GoogleSigninApi): void {
    if (!this.deps.googleWebClientId) {
      throw new Error(
        "Missing Google Sign-In env var: EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      );
    }
    if (this.deps.platform === "ios" && !this.deps.googleIosClientId) {
      throw new Error(
        "Missing Google Sign-In env var: EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
      );
    }

    const configKey = `${this.deps.platform}:${this.deps.googleWebClientId}:${this.deps.googleIosClientId}`;
    if (this.googleConfigKey === configKey) {
      return;
    }
    googleSignin.configure({
      webClientId: this.deps.googleWebClientId,
      ...(this.deps.googleIosClientId
        ? { iosClientId: this.deps.googleIosClientId }
        : {}),
    });
    this.googleConfigKey = configKey;
  }
}
