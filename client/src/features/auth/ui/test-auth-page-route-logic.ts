import { LOCAL_LANDING_DEMO_OWNER_USER_ID } from "@app/common/features/demo-mode/types";
import { Effect } from "effect";
import { vi } from "vitest";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import {
  connectExtensionWithSession,
  getExtensionConnectTarget,
  probeInstalledExtension,
} from "@/features/self-hosting/utils/extension-connect-bridge";
import { installExtension } from "@/features/self-hosting/utils/test-installed-extension";
import { authUser, createAuthBackground } from "../utils/test-auth-background";
import { AuthPageRouteLogic } from "./auth-page-route-logic";
import { deferred } from "./test-auth-form-logic";

/** The sign-in page with the real auth Logic and the accounts of the database. */
export async function createAuthPageRouteLogic({
  isDemoOfOtherUser = false,
  isDemoOwner = false,
  holdDemoSignOut = false,
  path = "/auth",
  extension: extensionAnswers,
  hostEnvironment,
  ...inputs
}: Record<string, unknown> & {
  isDemoOfOtherUser?: boolean;
  isDemoOwner?: boolean;
  holdDemoSignOut?: boolean;
  path?: string;
  /** The browser has the extension, which gives these answers. */
  extension?: Parameters<typeof installExtension>[0];
  hostEnvironment?: object;
} = {}) {
  const { firstUser, secondUser, holdNext, sql, storage } =
    await setupSharedReadApp();
  window.history.replaceState(null, "", path);
  Object.assign(window, { __memexHostEnvironment: hostEnvironment });
  const extension = extensionAnswers && installExtension(extensionAnswers);
  const userId = firstUser.id;
  const demoUserId = isDemoOfOtherUser ? secondUser.id : userId;
  const background = createAuthBackground({
    signedInAs: authUser(
      isDemoOwner ? LOCAL_LANDING_DEMO_OWNER_USER_ID : userId,
    ),
    userStorage: storage.user,
  });
  await background.logic.initialize();
  const demoSignOut = holdDemoSignOut
    ? background.hold("auth.signOut")
    : undefined;
  const demoRecord = { userId: demoUserId as string | null };
  const captureError = vi.fn();
  const linkAnswer = deferred<{ accessToken: string }>();
  const createCode = vi.fn(() =>
    Effect.succeed({ code: "c".repeat(43), expiresAt: 1 }),
  );
  const route: string[] = [];
  const signedIn: string[] = [];
  const logic = new AuthPageRouteLogic({
    bgModules: { errorHandling: { events: { emitDetached: captureError } } },
    services: {
      signInLink: {
        exchange: () =>
          Effect.tryPromise({
            try: () => linkAnswer.promise,
            catch: (error) => error,
          }),
      },
      extensionPairing: { createCode },
    },
    handoffs: {
      probeExtension: probeInstalledExtension,
      connectExtension: (
        params: Pick<
          Parameters<typeof connectExtensionWithSession>[0],
          "auth" | "extensionPairing"
        >,
      ) =>
        connectExtensionWithSession({
          ...params,
          ...getExtensionConnectTarget(),
        }),
      buildObsidianCallbackUrl: (params: Record<string, string>) =>
        `obsidian://callback?${new URLSearchParams(params)}`,
      landingDemoConversion: {
        getExpectedUserId: () => demoRecord.userId,
        clear: () => {
          demoRecord.userId = null;
        },
      },
      prepareNavigation: (target: string) =>
        void route.push(`prepare ${target}`),
    },
    initialInputs: {
      auth: background.logic,
      globalLogic: {
        clearWebsiteAuthentication: () => undefined,
        completeWebsiteAuthentication: (user: { id: string }) =>
          void signedIn.push(user.id),
        markAuthReady: () => void signedIn.push("ready"),
      },
      navigate: (target: string) => void route.push(`open ${target}`),
      search: "?signIn=1",
      postAuthTarget: "/dashboard",
      onboardingPath: "/get-started",
      dashboardPostAuthTarget: "/dashboard",
      previewTwitterHandle: null,
      isAuthRelay: false,
      isOAuthAuthorizeFlow: false,
      isObsidianBrowserAuthFlow: false,
      isLandingDemoSignupConversion: false,
      hasUser: false,
      isProviderReturn: false,
      ...inputs,
    },
  } as never);
  await logic.initialize();
  const onboarding = async () => {
    const { rows } = await sql.query<{ path: { status?: string } }>(
      "select onboarding_path as path from public.user_profiles where id = $1",
      [userId],
    );
    return rows[0].path.status;
  };
  return {
    logic,
    userId,
    demoUserId,
    /** Holds the first request of the conversion, before it stores anything. */
    holdConversion: () => {
      storage.user.clearUserCache();
      return holdNext("user_profiles");
    },
    background,
    demoRecord,
    route,
    signedIn,
    onboarding,
    captureError,
    createCode,
    /** The types of the messages that the extension got. */
    sentToExtension: () => extension?.types() ?? [],
    linkAnswer,
    demoSignOut,
  };
}
