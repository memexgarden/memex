import type { AuthUser } from "@app/common/features/auth/services/types";
import type { AuthSessionPlugin } from "../logic/auth-session-plugin";
import type { CurrentUserPlugin } from "../logic/current-user-plugin";
import type { ExtensionSessionLinkPlugin } from "../logic/extension-session-link-plugin";
import type {
  AuthBackgroundEvent,
  AuthBackgroundState,
  Deps,
} from "../logic/types";
import type { UserInitializationPlugin } from "../logic/user-initialization-plugin";

export interface AuthUserReadOptions {
  /** Fails when nobody can tell whether there is a session. */
  rejectUnknown?: boolean;
}

/**
 * What the auth Background Logic can give an operation. Each operation picks
 * the members that it uses in its own parameter type.
 */
export interface AuthOperationContext {
  auth: Deps["services"]["auth"];
  cloudFunctions: Deps["services"]["cloudFunctions"];
  logger: Deps["services"]["logger"];
  userStorage: Deps["storage"]["user"];
  errorHandling: Deps["services"]["errorHandling"];
  contentScriptRpcClient: Deps["contentScriptRpcClient"];
  extensionSessionLinkStorage: Deps["extensionSessionLinkStorage"];
  extensionBrowser: Deps["extensionBrowser"];
  getActiveBackendProfile: Deps["getActiveBackendProfile"];
  isWebApp: Deps["isWebApp"];
  isObsidian: Deps["isObsidian"];
  disableExtensionAuthSync: Deps["disableExtensionAuthSync"];
  nativeStoredSession: Deps["nativeStoredSession"];
  authSession: AuthSessionPlugin;
  currentUser: CurrentUserPlugin;
  sessionLink: ExtensionSessionLinkPlugin;
  userInitialization: UserInitializationPlugin;
  events: {
    emit(event: AuthBackgroundEvent): Promise<void>;
    emitDetached(event: AuthBackgroundEvent): void;
  };
  /** The tab of the current RPC call, read when the call starts. */
  callingTabId: number | undefined;
  /** The auth user since the start of the Logic. */
  getCurrentAuthUser(options?: AuthUserReadOptions): Promise<AuthUser | null>;
  setSyncState(syncState: AuthBackgroundState["syncState"]): void;
}
