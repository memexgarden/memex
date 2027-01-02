import { Effect, Exit } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { TaskState } from "@app/common/features/core/logic/logic";
import type { OptionsContextType } from "@/features/core/live/options-script/types";
import type {
  OAuthAuthorizationRequest,
  OAuthRelayServiceInterface,
} from "../services/types";
import { isLocalConnectorRedirect } from "../utils/oauth-redirect";

type LocalReturn =
  | { kind: "approved"; link: string; unreachable: boolean }
  | { kind: "canceled"; unreachable: boolean };

export interface OAuthConnectorConsentLogicState {
  localReturn: LocalReturn | null;
  copyFailed: boolean;
  verifyClientState: TaskState;
  verifyClientError: string | null;
  verifiedClientName: string | null;
  authorizeState: TaskState;
  authorizeError: string | null;
}

export interface OAuthConnectorConsentLogicDependencies {
  auth: Pick<OptionsContextType["bgModules"]["auth"], "refreshIdToken">;
  errorHandling?: Pick<
    OptionsContextType["bgModules"]["errorHandling"],
    "events"
  >;
  oauthRelay: OAuthRelayServiceInterface;
  endpoint: string;
  clientLookupEndpoint: string;
  authorizationRequest: OAuthAuthorizationRequest;
  accessDeniedRedirectUrl: string;
  assignLocation: (url: string) => void;
}

type ClientLookup = Pick<
  OAuthConnectorConsentLogicDependencies,
  "oauthRelay" | "clientLookupEndpoint" | "authorizationRequest"
>;

const isSameClientRequest = (
  one: Omit<ClientLookup, "oauthRelay">,
  other: Omit<ClientLookup, "oauthRelay">,
): boolean =>
  one.clientLookupEndpoint === other.clientLookupEndpoint &&
  one.authorizationRequest.client_id === other.authorizationRequest.client_id &&
  one.authorizationRequest.redirect_uri ===
    other.authorizationRequest.redirect_uri;

function lookUpClientName({
  oauthRelay,
  clientLookupEndpoint,
  authorizationRequest,
}: ClientLookup): Effect.Effect<string, Error> {
  return Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        oauthRelay.lookupClient({
          endpoint: clientLookupEndpoint,
          clientId: authorizationRequest.client_id,
          redirectUri: authorizationRequest.redirect_uri,
          signal,
        }),
      catch: (error) =>
        error instanceof Error
          ? error
          : new Error("Could not verify this connector request."),
    });
    const payload = yield* Effect.promise(
      () =>
        response.json().catch(() => null) as Promise<{
          client_name?: unknown;
          error?: unknown;
        } | null>,
    );
    const clientName =
      typeof payload?.client_name === "string"
        ? payload.client_name.trim()
        : null;
    if (!response.ok || !clientName) {
      return yield* Effect.fail(
        new Error(
          response.status === 404 && payload?.error === "invalid_client"
            ? "This connector request is invalid or no longer registered."
            : "Could not verify this connector request.",
        ),
      );
    }
    return clientName;
  });
}

/**
 * Rule W: the person approved the connector, so the grant finishes also when
 * the page closes. Gives the address that continues in the connector.
 */
function grantAuthorization({
  auth,
  oauthRelay,
  endpoint,
  authorizationRequest,
}: Pick<
  OAuthConnectorConsentLogicDependencies,
  "auth" | "oauthRelay" | "endpoint" | "authorizationRequest"
>): Effect.Effect<string, unknown> {
  return Effect.gen(function* () {
    const session = yield* Effect.tryPromise({
      try: () => auth.refreshIdToken(),
      catch: (error) => error,
    });
    const response = yield* Effect.tryPromise({
      try: () =>
        oauthRelay.authorize({
          endpoint,
          accessToken: session.accessToken,
          authorizationRequest,
        }),
      catch: (error) => error,
    });
    const payload = yield* Effect.promise(
      () =>
        response.json().catch(() => null) as Promise<{
          redirectTo?: string;
          error?: string;
          error_description?: string;
        } | null>,
    );
    if (!response.ok) {
      return yield* Effect.fail(
        new Error(
          payload?.error_description ??
            payload?.error ??
            "Authorization failed.",
        ),
      );
    }
    if (!payload?.redirectTo) {
      return yield* Effect.fail(new Error("Missing redirect target."));
    }
    return payload.redirectTo;
  }).pipe(Effect.uninterruptible);
}

export class OAuthConnectorConsentLogic extends Logic<
  Pick<OAuthConnectorConsentLogicDependencies, "auth" | "errorHandling"> & {
    initialInputs: Omit<
      OAuthConnectorConsentLogicDependencies,
      "auth" | "errorHandling"
    >;
  },
  OAuthConnectorConsentLogicState
> {
  constructor(
    deps: Pick<
      OAuthConnectorConsentLogicDependencies,
      "auth" | "errorHandling"
    > & {
      initialInputs: Omit<
        OAuthConnectorConsentLogicDependencies,
        "auth" | "errorHandling"
      >;
    },
  ) {
    super({
      deps,

      initialState: {
        localReturn: null,
        copyFailed: false,
        verifyClientState: "pristine",
        verifyClientError: null,
        verifiedClientName: null,
        authorizeState: "pristine",
        authorizeError: null,
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    await this.verifyClient();
  }

  protected onInputsChange(
    previous: Omit<
      OAuthConnectorConsentLogicDependencies,
      "auth" | "errorHandling"
    >,
  ): void {
    if (!isSameClientRequest(previous, this.currentInputs)) {
      void this.verifyClient();
    }
  }

  private verifyClient = async (): Promise<void> => {
    await this.executeTask("verifyClient", () => this.readVerifiedClient());
  };

  /** Shows the server's name of the client that the page asks for now. */
  private readVerifiedClient(): Effect.Effect<void, Error> {
    return Effect.gen({ self: this }, function* () {
      const { signal } = this;
      const inputs = this.currentInputs;
      const verified = yield* Effect.exit(lookUpClientName(inputs));
      // The request changed during the lookup, so its answer is not for it.
      if (!isSameClientRequest(inputs, this.currentInputs)) {
        return yield* this.readVerifiedClient();
      }
      this.setState({
        verifiedClientName: Exit.isSuccess(verified) ? verified.value : null,
      });
      yield* verified.pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            this.deps.errorHandling?.events.emitDetached({
              type: "captureError",
              error,
              options: {
                context: "oauth connector client lookup",
                errorClass: "yellow",
              },
            });
          }),
        ),
      );
    });
  }

  authorize = async (): Promise<void> => {
    if (this.state.verifyClientState !== "success" || this.state.localReturn) {
      return;
    }
    const { signal } = this;
    const { assignLocation } = this.currentInputs;
    const grant = grantAuthorization({
      auth: this.deps.auth,
      ...this.currentInputs,
    });
    await this.executeTask("authorize", () =>
      Effect.gen({ self: this }, function* () {
        const redirectTo = yield* grant;
        if (signal.aborted) return;
        if (isLocalConnectorRedirect(redirectTo)) {
          return yield* this.returnLocally({
            kind: "approved",
            link: redirectTo,
            unreachable: false,
          });
        }
        yield* Effect.try({
          try: () => assignLocation(redirectTo),
          catch: (error) => error,
        });
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => this.reportAuthorizeFailure(error)),
        ),
        Effect.mapError(
          (error) =>
            new Error(error instanceof Error ? error.message : "Try again."),
        ),
        Effect.uninterruptible,
      ),
    );
  };

  private reportAuthorizeFailure(error: unknown): void {
    this.deps.errorHandling?.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "oauth connector consent", errorClass: "red" },
    });
  }

  onCopyResult = (copied: boolean): void => {
    this.setState({ copyFailed: !copied });
    if (!copied) this.reportLocalIssue("Could not copy the connector link.");
  };

  private reportLocalIssue(message: string): void {
    this.deps.errorHandling?.events.emitDetached({
      type: "captureError",
      error: new Error(message),
      options: { context: "oauth connector consent", errorClass: "yellow" },
    });
  }

  private returnLocally(result: LocalReturn): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const { signal } = this;
      const { oauthRelay, accessDeniedRedirectUrl } = this.currentInputs;
      const url =
        result.kind === "approved" ? result.link : accessDeniedRedirectUrl;
      this.setState({ localReturn: result });
      // Some apps intentionally have no listener. Keep the same grant available
      // for pasting, even while the browser waits for local network permission.
      const delivered = yield* Effect.isSuccess(
        oauthRelay.notifyLocalConnector(url),
      );
      if (signal.aborted) return;
      this.setState({ localReturn: { ...result, unreachable: !delivered } });
      if (result.kind === "canceled" && !delivered) {
        this.reportLocalIssue(
          "Could not notify the connector of cancellation.",
        );
      }
    });
  }

  cancel = async (): Promise<void> => {
    const { authorizationRequest, assignLocation, accessDeniedRedirectUrl } =
      this.currentInputs;
    if (this.state.localReturn || this.state.authorizeState === "running")
      return;
    if (!isLocalConnectorRedirect(authorizationRequest.redirect_uri)) {
      assignLocation(accessDeniedRedirectUrl);
      return;
    }
    await this.executeTask("authorize", () =>
      // A restart may interrupt delivery and restore the idle task state.
      this.returnLocally({ kind: "canceled", unreachable: true }).pipe(
        Effect.uninterruptible,
      ),
    );
  };
}
