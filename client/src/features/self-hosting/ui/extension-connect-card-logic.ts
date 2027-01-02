import { Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import { HOSTED_MEMEX_PUBLIC_ORIGIN } from "@app/common/features/self-hosting/types";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import {
  EXTENSION_NO_RESPONSE,
  type ExtensionPairingServiceInterface,
} from "../types";
import { attempt } from "../utils/attempt";
import {
  connectExtensionWithSession,
  getExtensionConnectTarget,
  probeInstalledExtension,
} from "../utils/extension-connect-bridge";

interface ExtensionConnectCardInputs {
  initialError: string | null;
  /** The extension uses this server now. */
  onConnected(): void;
  onSignedOut(): void;
}

type Dependencies = {
  auth: Pick<
    ExtUIContextType["bgModules"]["auth"],
    "refreshIdToken" | "renewExtensionLink"
  > & {
    signOut(): Promise<void>;
  };
  bgModules: Pick<ExtUIContextType["bgModules"], "errorHandling">;
  extensionPairing: ExtensionPairingServiceInterface;
  globalLogic: { clearWebsiteAuthentication(): void };
  initialInputs: ExtensionConnectCardInputs;
};

interface ExtensionConnectCardLogicState {
  serverHost: string;
  connectState: TaskState;
  connectError: string | null;
  isDenied: boolean;
  signOutState: TaskState;
  signOutError: string | null;
}

/**
 * Offers a signed-in person to connect the installed extension to the server
 * of this page.
 */
export class ExtensionConnectCardLogic extends Logic<
  Dependencies,
  ExtensionConnectCardLogicState
> {
  constructor(deps: Dependencies) {
    super({
      deps,
      initialState: {
        serverHost: new URL(getExtensionConnectTarget().publicOrigin).host,
        connectState: "pristine",
        connectError: deps.initialInputs.initialError,
        isDenied: false,
        signOutState: "pristine",
        signOutError: null,
      },
    });
  }

  connect = async (): Promise<void> => {
    const retryProbe = this.state.connectError === EXTENSION_NO_RESPONSE;
    this.setState({ isDenied: false });
    await this.executeTask("connect", () => this.connectEffect(retryProbe));
  };

  private connectEffect(retryProbe: boolean): Effect.Effect<void, unknown> {
    const { signal } = this;
    const { auth, extensionPairing } = this.deps;
    const target = getExtensionConnectTarget();
    // Memex Cloud has no pairing codes: the extension takes the account of the
    // sign-in link, which can be gone or have another account.
    const renewLink =
      target.publicOrigin === HOSTED_MEMEX_PUBLIC_ORIGIN
        ? attempt(() => auth.renewExtensionLink())
        : Effect.void;
    // Only a responsive extension can open the minutes-long approval prompt.
    const ready = retryProbe
      ? probeInstalledExtension().pipe(
          Effect.mapError(
            (cause) => new Error(EXTENSION_NO_RESPONSE, { cause }),
          ),
          Effect.flatMap(({ installed }) =>
            installed
              ? Effect.void
              : Effect.fail(new Error(EXTENSION_NO_RESPONSE)),
          ),
        )
      : Effect.void;
    return ready.pipe(
      Effect.andThen(renewLink),
      Effect.andThen(
        connectExtensionWithSession({ auth, extensionPairing, ...target }),
      ),
      Effect.tap((result) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          if (result === "denied") this.setState({ isDenied: true });
          else this.currentInputs.onConnected();
        }),
      ),
      Effect.tapError((error) =>
        Effect.sync(() =>
          this.captureError(error, "self-hosting:connect-extension"),
        ),
      ),
      Effect.asVoid,
      Effect.uninterruptible,
    );
  }

  /** Signs out of this server, and the page shows the sign-in form again. */
  signOutForOtherAccount = (): Promise<void> =>
    this.executeTask("signOut", () => this.signOutEffect());

  private signOutEffect(): Effect.Effect<void, unknown> {
    const { signal } = this;
    const { auth, globalLogic } = this.deps;
    return Effect.tryPromise({
      try: () => auth.signOut(),
      catch: (error) => error,
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (signal.aborted) return;
          globalLogic.clearWebsiteAuthentication();
          this.currentInputs.onSignedOut();
        }),
      ),
      Effect.tapError((error) =>
        Effect.sync(() =>
          this.captureError(error, "self-hosting:connect-extension-sign-out"),
        ),
      ),
      Effect.uninterruptible,
    );
  }

  private captureError(error: unknown, context: string): void {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context, errorClass: "yellow" },
    });
  }
}
