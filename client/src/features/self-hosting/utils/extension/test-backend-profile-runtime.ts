/** Starts the extension's backend profile runtime on a fake browser. */
import { Effect } from "effect";
import { vi } from "vitest";
import { AuthSessionPlugin } from "@/features/auth/logic/auth-session-plugin";
import { ExtensionSessionLinkPlugin } from "@/features/auth/logic/extension-session-link-plugin";
import { AuthService } from "@/features/auth/services/auth-service";
import { MemexAuthClientService } from "@/features/auth/services/memex-auth-client-service";
import { AuthExtensionSessionLinkStorage } from "@/features/auth/storage/auth-extension-session-link-storage";
import { ExtensionAuthSessionStorage } from "@/features/auth/storage/extension-auth-session-storage";
import { attachMemexAuthClient } from "@/features/auth/utils/data-client-auth";
import { setupExtensionSessionLink } from "@/features/auth/utils/extension-session-link";
import { setupExtensionSessionLinkNavigation } from "@/features/auth/utils/extension-session-link-navigation";
import { createInstanceAuthRequest } from "@/features/auth/utils/instance-api";
import type { TaskState } from "@app/common/features/core/logic/logic";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import { BackendProfilesBackgroundLogic } from "../../logic/backend-profiles-background-logic";
import { ExtensionPairingBackgroundLogic } from "../../logic/extension-pairing-background-logic";
import { ChromeExtensionPermissionsService } from "../../services/chrome-extension-permissions-service";
import { ExtensionConnectWindowService } from "../../services/extension-connect-window-service";
import type { BackendProfileHttpServiceInterface } from "../../services/types";
import { BackendProfilesStorage } from "../../storage/backend-profiles-storage";
import {
  MEMEX_BACKEND_PROFILE_STORAGE_KEY,
  createMemexBackendProfile,
  type MemexBackendProfileStore,
  type MemexPendingConnectRequestSummary,
} from "../profiles";
import { configureExtensionBackendProfiles } from "./backend-profile-config";
import {
  reloadExtensionSoon,
  setupBackendProfileRuntime,
} from "./backend-profiles";
import { holdBackendProfileWakeEvents } from "./backend-profile-wake-events";
import {
  EXTENSION_ID,
  installExtensionBrowser,
  instanceDiscovery,
  sessionTokens,
} from "./test-extension-browser";

export const HOSTED_ID = "00000000-0000-4000-8000-000000000001";
export const HOSTED_ORIGIN = "https://memex.garden";
export const TEAM_ID = "11111111-1111-4111-8111-111111111111";
export const TEAM_ORIGIN = "https://team.example";
export const LAB_ID = "22222222-2222-4222-8222-222222222222";
export const LAB_ORIGIN = "https://lab.example";
export const NOW = Date.UTC(2026, 11, 1);

const RUNTIME_CONFIG = "__memexRuntimeConfig";

type Config = Parameters<typeof configureExtensionBackendProfiles>[0];
type Runtime = Parameters<typeof setupBackendProfileRuntime>[0];

/** The session client that the background makes for a server it pairs with. */
const createPairingAuth: ConstructorParameters<
  typeof ExtensionPairingBackgroundLogic
>[0]["getPairingAuth"] = (profile) =>
  new MemexAuthClientService({
    request: createInstanceAuthRequest({
      getApiUrl: () => profile.discovery.publicOrigin,
      getPublishableKey: () => profile.discovery.publishableKey,
    }),
    storageKey: profile.authStorageKey,
    storage: new ExtensionAuthSessionStorage({
      getStorageArea: () => chrome.storage.local,
    }),
    detectSessionInUrl: false,
    lock: navigator.locks,
    observeStorage: (listener) => {
      const onChange = (changes: Record<string, unknown>, area: string) => {
        if (area === "local" && profile.authStorageKey in changes) listener();
      };
      chrome.storage.onChanged.addListener(onChange);
      return () => chrome.storage.onChanged.removeListener(onChange);
    },
    reportError: (error) => {
      throw error;
    },
  });

export function configure(overrides: Partial<Config> = {}): void {
  configureExtensionBackendProfiles({
    hostedAppOrigin: HOSTED_ORIGIN,
    hostedWebAppOrigin: HOSTED_ORIGIN,
    bundledWebAppOrigin: undefined,
    isLocalWebRuntime: false,
    ...overrides,
  });
}

/** The runtime config that the active profile publishes. */
export const runtimeConfig = (): unknown =>
  Reflect.get(globalThis, RUNTIME_CONFIG);

export function createBackendProfileRuntime() {
  vi.useFakeTimers({
    now: NOW,
    toFake: ["Date", "setTimeout", "clearTimeout"],
  });
  vi.stubEnv("VITE_MEMEX_PUBLISHABLE_KEY", "mx_publishable_cloud");
  configure();
  const browser = installExtensionBrowser();
  const backendProfilesStorage = new BackendProfilesStorage({
    storage: chrome.storage.local,
    locks: navigator.locks,
  });
  const backendProfiles = new BackendProfilesBackgroundLogic({
    storage: {
      backendProfiles: backendProfilesStorage,
    },
    services: {
      extensionPermissions: new ChromeExtensionPermissionsService({
        permissions: chrome.permissions,
      }),
    },
  });
  const http = {
    getCompatibility:
      vi.fn<BackendProfileHttpServiceInterface["getCompatibility"]>(),
    exchangePairingCode:
      vi.fn<BackendProfileHttpServiceInterface["exchangePairingCode"]>(),
  };
  const adminUpdate = {
    serverVersion: vi.fn<Runtime["adminUpdate"]["serverVersion"]>(),
    status: vi.fn<Runtime["adminUpdate"]["status"]>(() => Effect.succeed({})),
    requestUpdate: vi.fn<Runtime["adminUpdate"]["requestUpdate"]>(),
  };
  const captureError = vi.fn<Runtime["errorHandling"]["captureError"]>();
  const logError = vi.fn<LoggerServiceInterface["error"]>();
  const command = (
    fields: Record<string, unknown>,
    sender: chrome.runtime.MessageSender = browser.extensionPage,
  ) =>
    browser.send({ type: "MEMEX_BACKEND_PROFILE_COMMAND", ...fields }, sender);
  /** A message of the content script on the sign-in page of a server. */
  const sendFromPage = (
    origin: string,
    message: Record<string, unknown>,
    sender: Record<string, unknown> = {},
  ) =>
    browser.send(message, {
      id: EXTENSION_ID,
      frameId: 0,
      tab: { id: 7 },
      url: `${origin}/auth`,
      ...sender,
    } as chrome.runtime.MessageSender);
  const requestConnect = (origin: string, sender?: Record<string, unknown>) =>
    sendFromPage(origin, { type: "MEMEX_EXTENSION_CONNECT_REQUEST" }, sender);
  const pair = (
    { origin, ...message }: { origin: string } & Record<string, unknown>,
    sender?: Record<string, unknown>,
  ) =>
    sendFromPage(
      origin,
      {
        type: "MEMEX_EXTENSION_PAIRING_READY",
        code: "c".repeat(40),
        ...message,
      },
      sender,
    );
  /** What the connect prompt shows. */
  const pendingRequests = async () => {
    const { pendingRequests } = (await command({
      action: "connect-prompt-state",
    })) as { pendingRequests: MemexPendingConnectRequestSummary[] };
    return pendingRequests;
  };
  /**
   * The request of a server, when the connect prompt shows it. The fake clock
   * stays, which `vi.waitFor` moves.
   */
  const waitForRequest = async (origin: string) => {
    for (let turn = 0; turn < 500; turn += 1) {
      const request = (await pendingRequests()).find(
        (entry) => entry.origin === origin,
      );
      if (request) return request;
      await new Promise(setImmediate);
    }
    throw new Error(`${origin} does not ask to connect`);
  };
  /** The approval that a server's page gets, which the person accepts. */
  const approvePage = async (
    origin: string,
  ): Promise<{ instanceId: string; nonce: string }> => {
    const { store } = (await command({ action: "list" })) as {
      store: MemexBackendProfileStore;
    };
    const active = store.profiles.find(
      ({ id }) => id === store.activeProfileId,
    );
    const answer = requestConnect(origin);
    if (active?.discovery.publicOrigin !== origin) {
      const { requestId } = await waitForRequest(origin);
      await command({ action: "approve-connect", requestId });
    }
    return (await answer) as { instanceId: string; nonce: string };
  };
  return {
    browser,
    backendProfiles,
    http,
    adminUpdate,
    logError,
    captureError,
    command,
    sendFromPage,
    requestConnect,
    pair,
    pendingRequests,
    waitForRequest,
    approvePage,
    /** Connects to a server and signs in there, which makes it the active one. */
    async connectServer(origin: string, accountId = "account") {
      const approval = (await approvePage(origin)) as
        | { status: "connected" }
        | { status?: "approved"; instanceId: string; nonce: string };
      if (approval.status === "connected") {
        return approval;
      }
      http.exchangePairingCode.mockReturnValueOnce(
        Effect.succeed(sessionTokens(accountId)),
      );
      return pair({
        origin,
        instanceId: approval.instanceId,
        nonce: approval.nonce,
      });
    },
    /** The account of the session that the browser keeps for a server. */
    signedInAccount(origin: string, id: string): string | undefined {
      const session = browser.stored(`memex-auth:${id}:${origin}`);
      return session ? JSON.parse(String(session)).user.id : undefined;
    },
    /** Signs in as the background does through the sign-in link of the browser. */
    async signInThroughLink(origin: string, id: string, accountId: string) {
      const { accessToken, refreshToken } = sessionTokens(accountId);
      const profile = createMemexBackendProfile({
        discovery: instanceDiscovery(origin, id),
        kind: "self-hosted",
      });
      await createPairingAuth(profile).restoreSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
    },
    /** A self-hosted server that answers and that the user gave access to. */
    addServer(origin: string, id: string): void {
      browser.instances.set(origin, instanceDiscovery(origin, id));
      browser.grantedOrigins.add(`${origin}/*`);
    },
    /** Runs real extension session-link reconciliation for the hosted server. */
    async startCloudSessionLink() {
      let onNavigate:
        | ((details: { frameId: number; tabId: number; url: string }) => void)
        | undefined;
      setupExtensionSessionLinkNavigation({
        register: (listener) => {
          onNavigate = listener;
          return true;
        },
      });
      const profile = createMemexBackendProfile({
        discovery: instanceDiscovery(HOSTED_ORIGIN, HOSTED_ID),
        kind: "hosted",
      });
      const authClient = createPairingAuth(profile) as MemexAuthClientService;
      const db = {};
      attachMemexAuthClient(db, authClient);
      const authService = new AuthService({
        db: db as never,
        getApiUrl: () => HOSTED_ORIGIN,
        getPublishableKey: () => profile.discovery.publishableKey,
      } as never);
      const authSession = new AuthSessionPlugin();
      const sessionLink = new ExtensionSessionLinkPlugin();
      let syncState: TaskState = "pristine";
      const cleanups: Array<() => void> = [
        authService.onAuthStateChanged((user) => authSession.setAuthUser(user)),
      ];
      await setupExtensionSessionLink({
        auth: authService,
        authSession,
        disableExtensionAuthSync: false,
        extensionBrowser: {
          hasCompletedNavigationEvent: () => true,
          hasTabs: () => false,
        },
        isObsidian: false,
        isWebApp: false,
        errorHandling: { captureError },
        extensionSessionLinkStorage: new AuthExtensionSessionLinkStorage({
          storage: chrome.storage.local,
          locks: navigator.locks,
        }),
        getActiveBackendProfile: async () => profile,
        sessionLink,
        setSyncState: (state: TaskState) => {
          syncState = state;
        },
        userInitialization: { initializeOnce: async () => undefined },
        registerCleanup: (fn: () => void) => {
          cleanups.push(fn);
        },
      } as unknown as Parameters<typeof setupExtensionSessionLink>[0]);
      return {
        navigate: (url: string) => onNavigate?.({ frameId: 0, tabId: 7, url }),
        syncState: () => syncState,
        waitForSync: async () => {
          await sessionLink.currentRun;
        },
        cleanup: () => cleanups.forEach((fn) => fn()),
      };
    },
    /** The worker runs on the server that is active when it starts. */
    startBackground(): void {
      const stored = browser.stored(MEMEX_BACKEND_PROFILE_STORAGE_KEY) as
        MemexBackendProfileStore | undefined;
      const connectWindow = new ExtensionConnectWindowService({
        webExtAPIs: chrome,
      });
      setupBackendProfileRuntime({
        profileId: stored?.activeProfileId ?? HOSTED_ID,
        wakeEvents: holdBackendProfileWakeEvents(chrome),
        auth: {
          getSession: async () =>
            ({ access_token: "token" }) as Awaited<
              ReturnType<Runtime["auth"]["getSession"]>
            >,
        },
        adminUpdate: adminUpdate as Partial<
          Runtime["adminUpdate"]
        > as Runtime["adminUpdate"],
        backendProfiles,
        pairing: new ExtensionPairingBackgroundLogic({
          storage: { backendProfiles: backendProfilesStorage },
          services: { connectWindow, backendProfileHttp: http },
          extensionId: EXTENSION_ID,
          promptUrl: browser.extensionPage.url,
          getPairingAuth: createPairingAuth,
          onServerChanged: reloadExtensionSoon,
        }),
        connectWindow,
        backendProfileHttp: http,
        extensionUpdate: browser.extensionUpdate,
        errorHandling: { captureError },
      });
    },
  };
}

/** Ends the locks that the extension holds, as its reload does. */
export async function endExtensionLocks(): Promise<void> {
  const { held = [] } = await navigator.locks.query();
  await Promise.all(
    held.map(({ name }) =>
      navigator.locks.request(name!, { steal: true }, () => undefined),
    ),
  );
}

export function disposeBackendProfileRuntime(): void {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, RUNTIME_CONFIG);
}
