import type { NavigateFunction } from "react-router-dom";
import { Cause, Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import type { OptionsContextType } from "@/features/core/live/options-script/types";
import type { UserDoc } from "@app/common/features/users/types";
import type { AuthSuccessPayload } from "./logic-types";
import { isDemoUserId } from "@app/common/features/demo-mode/types";
import {
  SIGN_IN_LINK_INVALID_CODE,
  SIGN_IN_LINK_MODE,
  SIGN_IN_LINK_TOKEN_PARAM,
} from "@app/common/features/auth/utils/sign-in-link";
import { getNativeHostEnvironment } from "@/features/core/utils/host-environment";
import {
  EXTENSION_NO_RESPONSE,
  type ExtensionPairingServiceInterface,
} from "@/features/self-hosting/types";
import type { SignInLinkServiceInterface } from "../services/types";
import { readAuthRedirectResult } from "../utils/auth-redirect-result";
import { completeAccountSetup } from "../utils/complete-account-setup";
import { exchangeSignInLink } from "../utils/exchange-sign-in-link";
import type { LandingDemoConversionRecord } from "../utils/landing-demo-conversion";
import { InstanceAuthRequestError } from "../utils/instance-api";
import { isRecentlyCreatedAuthUser } from "../utils/recently-created-auth-user";

export type AuthPageRouteLogicInputs = {
  auth: OptionsContextType["bgModules"]["auth"];
  globalLogic: Pick<
    OptionsContextType["globalLogic"],
    | "clearWebsiteAuthentication"
    | "completeWebsiteAuthentication"
    | "markAuthReady"
  >;
  navigate: NavigateFunction;
  search: string;
  postAuthTarget: string;
  onboardingPath: string;
  dashboardPostAuthTarget: string;
  previewTwitterHandle: string | null;
  isAuthRelay: boolean;
  isOAuthAuthorizeFlow: boolean;
  isObsidianBrowserAuthFlow: boolean;
  isLandingDemoSignupConversion: boolean;
  hasUser: boolean;
  /** The page opened as the return of a provider sign-in, so its session is new. */
  isProviderReturn: boolean;
};

type ExtensionOffer = {
  email: string | null;
  isNewUser: boolean;
  error: string | null;
};

type SignedInPage = {
  inputs: AuthPageRouteLogicInputs;
  user: UserDoc;
  target: string;
};

type AuthPageRouteLogicState = {
  completeAuthState: TaskState;
  completeAuthError: string | null;
  isNavigatingAfterAuth: boolean;
  signInLinkState: TaskState;
  signInLinkError: string | null;
  /** The page opened with a one-time sign-in link that is not exchanged yet. */
  isSigningInWithLink: boolean;
  /** The page opened with a session, and the extension did not answer yet. */
  isCheckingExtension: boolean;
  checkExtensionState: TaskState;
  checkExtensionError: string | null;
  isWaitingForExtension: boolean;
  extensionOffer: ExtensionOffer | null;
};

type InstalledExtension = { installed: boolean; accountId: string | null };

/** The sign-in steps that belong to other features of the web app. */
export type AuthPageRouteHandoffs = {
  /** The link that returns the session to the Obsidian app. */
  buildObsidianCallbackUrl(params: {
    accessToken: string;
    refreshToken: string;
    search: string;
  }): string;
  landingDemoConversion: LandingDemoConversionRecord;
  probeExtension(): Effect.Effect<InstalledExtension, unknown>;
  /** Asks the installed extension to use this server with the new session. */
  connectExtension(params: {
    auth: AuthPageRouteLogicInputs["auth"];
    extensionPairing: ExtensionPairingServiceInterface;
  }): Effect.Effect<"connected" | "denied", unknown>;
  /** Runs before the navigation to `target`. */
  prepareNavigation(target: string): void;
};

type AuthPageRouteLogicDeps = {
  bgModules: Pick<OptionsContextType["bgModules"], "errorHandling">;
  services: {
    signInLink: SignInLinkServiceInterface;
    extensionPairing: ExtensionPairingServiceInterface;
  };
  handoffs: AuthPageRouteHandoffs;
  initialInputs: AuthPageRouteLogicInputs;
};

const SIGN_IN_LINK_FAILED_MESSAGE =
  "This sign-in link could not be used. Sign in again below.";

function readSignInLinkToken(): string | null {
  if (typeof window === "undefined") return null;
  const { search, hash } = window.location;
  if (new URLSearchParams(search).get("mode") !== SIGN_IN_LINK_MODE) {
    return null;
  }
  return (
    new URLSearchParams(hash.slice(1)).get(SIGN_IN_LINK_TOKEN_PARAM) || null
  );
}

function isAbsoluteNavigationTarget(path: string): boolean {
  return /^https?:\/\//.test(path);
}

export function isCompletingAuth(state: AuthPageRouteLogicState): boolean {
  return (
    state.completeAuthState === "running" ||
    state.isNavigatingAfterAuth ||
    state.isSigningInWithLink ||
    state.isCheckingExtension
  );
}

/** A page that signs in for another app leaves the extension as it is. */
function canConnectExtension(inputs: AuthPageRouteLogicInputs): boolean {
  return (
    typeof window !== "undefined" &&
    !inputs.isAuthRelay &&
    !inputs.isOAuthAuthorizeFlow &&
    !inputs.isObsidianBrowserAuthFlow &&
    getNativeHostEnvironment(window) === undefined
  );
}

function opensWithExistingSession(inputs: AuthPageRouteLogicInputs): boolean {
  return (
    inputs.hasUser &&
    !inputs.isProviderReturn &&
    canConnectExtension(inputs) &&
    readSignInLinkToken() === null &&
    !readAuthRedirectResult().isRecoveryMode
  );
}

/**
 * Completes sign-in on the auth route: claims a previewed twitter account,
 * resolves the user and the post-auth target, then navigates. Also clears a
 * persisted demo session while the page is idle.
 */
export class AuthPageRouteLogic extends Logic<
  AuthPageRouteLogicDeps,
  AuthPageRouteLogicState
> {
  private isReady = false;
  private demoSessionRunId = 0;
  /** The next completed sign-in is the session that the page opened with. */
  private hasExistingSession = false;
  /** Opens after the offer that a failed connection shows. */
  private pageAfterOffer: SignedInPage | null = null;

  constructor(deps: AuthPageRouteLogicDeps) {
    super({
      deps,
      initialState: {
        completeAuthState: "pristine",
        completeAuthError: null,
        isNavigatingAfterAuth: false,
        signInLinkState: "pristine",
        signInLinkError: null,
        isSigningInWithLink: readSignInLinkToken() !== null,
        isCheckingExtension: opensWithExistingSession(deps.initialInputs),
        checkExtensionState: "pristine",
        checkExtensionError: null,
        isWaitingForExtension: false,
        extensionOffer: null,
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    this.isReady = true;
    const signInLinkToken = readSignInLinkToken();
    if (signInLinkToken) {
      // The token is a credential: it leaves the address bar and the
      // browser history before it is used.
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + window.location.search,
      );
      void this.signInWithLink(signInLinkToken);
      return;
    }
    if (this.state.isCheckingExtension) {
      void this.checkExtensionOfExistingSession();
      return;
    }
    this.clearPersistedDemoAuthSession();
  }

  private async checkExtensionOfExistingSession(): Promise<void> {
    const { signal } = this;
    const { auth } = this.currentInputs;
    await this.executeTask("checkExtension", () =>
      Effect.gen({ self: this }, function* () {
        const user = yield* Effect.tryPromise({
          try: () => auth.getCurrentAuthUser(),
          catch: (error) => error,
        });
        if (signal.aborted) return;
        if (!user || user.isAnonymous || isDemoUserId(user.uid)) return;
        this.hasExistingSession = true;
        const probe = yield* this.probeExtension();
        if (signal.aborted || !probe || probe.accountId === user.uid) return;
        this.setState({
          extensionOffer: {
            email: user.email,
            isNewUser: isRecentlyCreatedAuthUser(user),
            error: probe.error,
          },
        });
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (!signal.aborted) this.reportExtensionFailure(error);
          }),
        ),
      ),
    );
    if (signal.aborted) return;
    this.setState({ isCheckingExtension: false });
    this.clearPersistedDemoAuthSession();
  }

  /** Only a probe that no content script took means there is no extension. */
  private probeExtension() {
    return this.deps.handoffs.probeExtension().pipe(
      Effect.match({
        onSuccess: ({ installed, accountId }) =>
          installed ? { accountId, error: null } : null,
        onFailure: (error) => {
          this.reportExtensionFailure(error);
          return { accountId: null, error: EXTENSION_NO_RESPONSE };
        },
      }),
    );
  }

  private reportExtensionFailure(error: unknown): void {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: {
        context: "Connect the extension after sign-in",
        errorClass: "yellow",
      },
    });
  }

  /** Exchanges a one-time sign-in link for a session, then completes sign-in like any other. */
  private signInWithLink(token: string): Promise<void> {
    const { signal } = this;
    const { auth } = this.currentInputs;
    const { signInLink } = this.deps.services;
    return this.executeTask("signInLink", () =>
      Effect.gen({ self: this }, function* () {
        const { isNewUser } = yield* exchangeSignInLink({
          auth,
          signInLink,
          token,
        });
        if (signal.aborted) return;
        yield* Effect.tryPromise({
          try: () => this.handleAuthSuccess({ isNewUser }),
          catch: (error) => error,
        });
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => this.reportSignInLinkFailure(error, signal)),
        ),
        Effect.ensuring(
          Effect.sync(() => this.setState({ isSigningInWithLink: false })),
        ),
        Effect.uninterruptible,
      ),
    );
  }

  private reportSignInLinkFailure(error: unknown, signal: AbortSignal): void {
    const isInvalidLink =
      error instanceof InstanceAuthRequestError &&
      error.code === SIGN_IN_LINK_INVALID_CODE;
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: {
        context: "Sign in with a one-time sign-in link",
        errorClass: isInvalidLink ? "yellow" : "red",
      },
    });
    // The auth page shows error_description from its URL.
    if (signal.aborted) return;
    const message = isInvalidLink ? error.message : SIGN_IN_LINK_FAILED_MESSAGE;
    this.currentInputs.navigate(
      `/auth?error_description=${encodeURIComponent(message)}`,
      { replace: true },
    );
  }

  protected onInputsChange(previous: AuthPageRouteLogicInputs): void {
    if (!this.isReady) {
      return;
    }
    const inputs = this.currentInputs;
    if (previous.hasUser && !inputs.hasUser) this.closeExtensionOffer();
    if (
      previous.auth !== inputs.auth ||
      previous.globalLogic !== inputs.globalLogic
    ) {
      this.clearPersistedDemoAuthSession();
    }
  }

  handleAuthSuccess = async (params?: AuthSuccessPayload): Promise<void> => {
    if (
      this.state.completeAuthState === "running" ||
      this.state.isNavigatingAfterAuth
    ) {
      return;
    }
    const { signal } = this;
    // The writes of a sign-in keep the inputs of the page that accepted it.
    const inputs = this.currentInputs;
    const isNewSession = !this.hasExistingSession;
    this.hasExistingSession = false;
    // Completing auth stops a running demo-session check.
    this.demoSessionRunId += 1;
    // The form can finish a sign-in after this page closed. A closed Logic
    // starts no Effect task, so the task gets the running Promise.
    await this.executeTask("completeAuth", () =>
      Effect.runPromise(
        this.completeAuthentication({ inputs, params, signal, isNewSession }),
      ),
    );
    if (!signal.aborted && !isCompletingAuth(this.state)) {
      this.clearPersistedDemoAuthSession();
    }
  };

  /** Opens the page that the sign-in asked for, with or without the extension. */
  continueSignedIn = (): void => {
    const { extensionOffer } = this.state;
    if (!extensionOffer) return;
    const page = this.pageAfterOffer;
    this.pageAfterOffer = null;
    if (page) {
      const { signal } = this;
      void this.executeTask("completeAuth", () =>
        this.openIfSameAccount(page, signal).pipe(
          Effect.tapError((error) =>
            Effect.sync(() => this.reportCompletionFailure(error)),
          ),
        ),
      );
    } else {
      void this.handleAuthSuccess({ isNewUser: extensionOffer.isNewUser });
    }
    this.setState({ extensionOffer: null });
  };

  /** The account left, so the page shows the sign-in form. */
  closeExtensionOffer = (): void => {
    this.hasExistingSession = false;
    this.pageAfterOffer = null;
    if (this.state.extensionOffer) this.setState({ extensionOffer: null });
  };

  private openIfSameAccount(
    page: SignedInPage,
    signal: AbortSignal,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const currentUser = yield* Effect.tryPromise({
        try: () => page.inputs.auth.getCurrentAuthUser(),
        catch: (error) => error,
      });
      if (signal.aborted || currentUser?.uid !== page.user.id) return;
      yield* Effect.try({
        try: () => this.openSignedInPage(page),
        catch: (error) => error,
      });
    });
  }

  private markAuthNavigation(): void {
    this.setState({ isNavigatingAfterAuth: true });
  }

  /**
   * Rule W: the account writes of a sign-in and their failure report finish
   * also when the page closes. Only an open page changes the session state of
   * the website and navigates.
   */
  private completeAuthentication({
    inputs,
    params,
    signal,
    isNewSession,
  }: {
    inputs: AuthPageRouteLogicInputs;
    params?: AuthSuccessPayload;
    signal: AbortSignal;
    isNewSession: boolean;
  }): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (inputs.isObsidianBrowserAuthFlow) {
        const session = yield* Effect.tryPromise({
          try: () => inputs.auth.refreshIdToken(),
          catch: (error) => error,
        });
        if (signal.aborted) return;
        this.openObsidian(session, inputs.search);
        return;
      }
      const [{ user, target }, probe] = yield* Effect.all(
        [
          completeAccountSetup({
            inputs,
            params,
            landingDemoConversion: this.deps.handoffs.landingDemoConversion,
          }),
          isNewSession && canConnectExtension(inputs)
            ? this.probeExtension()
            : Effect.succeed(null),
        ],
        { concurrency: "unbounded" },
      );
      if (signal.aborted) return;
      const page = { inputs, user, target };
      if (!probe) {
        this.openSignedInPage(page);
        return;
      }
      const error = probe.error ?? (yield* this.connectExtension(inputs.auth));
      if (signal.aborted) return;
      if (error !== null) {
        this.pageAfterOffer = page;
        this.setState({
          extensionOffer: {
            email: user.email,
            isNewUser: params?.isNewUser === true,
            error,
          },
        });
        return;
      }
      yield* this.openIfSameAccount(page, signal);
    }).pipe(
      // The cause also has what a step throws, such as a refused navigation.
      Effect.tapCause((cause) =>
        Effect.sync(() => this.reportCompletionFailure(Cause.squash(cause))),
      ),
      Effect.uninterruptible,
    );
  }

  private connectExtension(
    auth: AuthPageRouteLogicInputs["auth"],
  ): Effect.Effect<string | null> {
    return Effect.gen({ self: this }, function* () {
      this.setState({ isWaitingForExtension: true });
      yield* this.deps.handoffs.connectExtension({
        auth,
        extensionPairing: this.deps.services.extensionPairing,
      });
      return null;
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          this.reportExtensionFailure(error);
          return error instanceof Error ? error.message : String(error);
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => this.setState({ isWaitingForExtension: false })),
      ),
    );
  }

  private reportCompletionFailure(error: unknown): void {
    this.setState({ isNavigatingAfterAuth: false });
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "Complete sign-in", errorClass: "red" },
    });
  }

  private openObsidian(
    session: { accessToken: string; refreshToken: string },
    search: string,
  ): void {
    this.markAuthNavigation();
    window.location.assign(
      this.deps.handoffs.buildObsidianCallbackUrl({
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        search,
      }),
    );
  }

  private openSignedInPage({ inputs, user, target }: SignedInPage): void {
    const { globalLogic, navigate, isAuthRelay, isOAuthAuthorizeFlow } = inputs;
    globalLogic.completeWebsiteAuthentication(user, user.entitlements ?? null);
    if (isAuthRelay || isOAuthAuthorizeFlow) {
      globalLogic.markAuthReady();
      return;
    }
    if (typeof window !== "undefined" && isAbsoluteNavigationTarget(target)) {
      this.markAuthNavigation();
      window.location.assign(target);
      return;
    }
    this.deps.handoffs.prepareNavigation(target);
    this.markAuthNavigation();
    navigate(target, { replace: true });
  }

  /** Signs out a persisted demo user, unless sign-in is being completed. */
  private clearPersistedDemoAuthSession(): void {
    this.demoSessionRunId += 1;
    const runId = this.demoSessionRunId;
    const { signal } = this;
    const { auth, globalLogic } = this.currentInputs;
    if (
      isCompletingAuth(this.state) ||
      typeof auth.getCurrentAuthUser !== "function" ||
      typeof auth.signOut !== "function"
    ) {
      return;
    }
    let isSigningOut = false;
    void Effect.runPromiseExit(
      Effect.gen({ self: this }, function* () {
        const currentAuthUser = yield* Effect.tryPromise({
          try: () => auth.getCurrentAuthUser(),
          catch: (error) => error,
        });
        if (signal.aborted || runId !== this.demoSessionRunId) return;
        if (!isDemoUserId(currentAuthUser?.uid)) return;
        isSigningOut = true;
        yield* Effect.tryPromise({
          try: () => auth.signOut(),
          catch: (error) => error,
        });
        if (signal.aborted || runId !== this.demoSessionRunId) return;
        globalLogic.clearWebsiteAuthentication();
      }).pipe(
        Effect.tapCause((cause) =>
          Effect.sync(() => {
            // A sign-out is a write, so its failure is reported also when the page closes.
            if (signal.aborted && !isSigningOut) return;
            this.reportDemoSessionFailure(Cause.squash(cause));
          }),
        ),
      ),
    );
  }

  private reportDemoSessionFailure(error: unknown): void {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "Clear demo sign-in", errorClass: "yellow" },
    });
  }
}
