// @vitest-environment happy-dom
import { describe, expect, it, onTestFinished } from "vitest";
import { createClient } from "@supabase/supabase-js";
import type { AiRuntimeConnection } from "@app/common/features/ai-runtime/types";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import {
  LANDING_DEMO_ACCOUNT_EMAIL,
  LOCAL_LANDING_DEMO_OWNER_USER_ID,
} from "@app/common/features/demo-mode/types";
import {
  SETTINGS_CONFIG,
  type UserDoc,
  type UserSettings,
} from "@app/common/features/users/types";
import type { CommonDatabase } from "@app/common/features/core/database/database-client-types";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import type { ContentScriptRemoteInterface } from "@/features/core/live/content-script/types";
import type { AiExecutionsBackgroundEvent } from "@/features/ai-runtime/logic/types";
import { AiRuntimeClientService } from "@/features/ai-runtime/services/ai-runtime-client-service";
import { AuthService } from "@/features/auth/services/auth-service";
import { setupMockChrome } from "@/features/app-runtime/utils/mock-chrome";
import { TestCloudFunctionsService } from "@/features/cloud-functions/services/test-cloud-functions-service";
import { setupLogicTest } from "@/features/core/tests/full-application";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import { ContentScriptGlobalUILogic } from "@/features/global-ui-state/ui/content-script-global-ui-logic";
import { createGlobalUIPluginFactories } from "@/features/app-runtime/ui/create-global-ui-plugin-factories";
import { SettingsBackgroundLogic } from "@/features/settings/logic/settings-background-logic";
import { summarizeRuntimeConnections } from "@/features/settings/utils/ai-provider-connection-summaries";
import { SettingsLocalStorage } from "@/features/settings/storage/settings-local-storage";
import {
  createRpcClient,
  createRpcServer,
} from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { DirectRpcTransport } from "@/features/web-extension-rpc/utils/transports/direct";
import type { OptionsScriptRemoteInterface } from "@/features/core/live/options-script/types";
import { setupBackgroundTestServices } from "@/features/core/live/services/background/test-background-services";
import { setupContentScriptTestServices } from "@/features/core/live/services/content-script/test-content-script-services";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { setupStorage } from "@/features/core/live/storage";
import { createDatabaseService } from "@/features/core/live/storage/database-service";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { SidebarLogic } from "./sidebar-logic";

const LOCAL_API_URL = "http://127.0.0.1:54321";

// Captured provider connection shape from
// server/services/railway/provider-runtime/src/features/provider-execution/utils/__fixtures__/citation-repair-capture.json
// paired with the seeded landing-demo account from @app/common/features/demo-mode/types.
const CONNECTED_PROVIDER: AiRuntimeConnection = {
  id: "6355afcd-9a8f-4c6b-b346-57ce4c2a7f36",
  userId: LOCAL_LANDING_DEMO_OWNER_USER_ID,
  provider: "codex",
  authMode: "subscription",
  status: "connected",
  account: {
    email: LANDING_DEMO_ACCOUNT_EMAIL,
    displayName: "Memex Landing Demo",
  },
  capabilities: {
    version: 1,
    provider: "codex",
    runtimeVersion: "0.159.0",
    adapterVersion: "1.0.0",
    capturedAt: "2026-12-09T00:04:10.000Z",
    supportedAuthModes: ["subscription"],
    sessionStateMode: "provider_hosted",
    supportsSessionResume: true,
    supportsSteering: true,
    cancellationMode: "immediate",
    approvalMode: "native_resume",
    supportsMcp: true,
    supportsRemoteMcp: true,
    supportsLocalMcp: false,
    supportsNativeWeb: true,
    supportsShell: false,
    supportsFilesystem: false,
    supportsStructuredOutput: true,
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

type Deferred<T> = ReturnType<typeof Promise.withResolvers<T>>;

/** The test loads the user and the settings itself, in place of the page load. */
class TestContentScriptGlobalUILogic extends ContentScriptGlobalUILogic {
  protected async onInitialize(): Promise<void> {
    this.setState({ loadState: "success" });
  }
}

function buildDefaultUserSettings(): UserSettings {
  return structuredClone(SETTINGS_CONFIG) as UserSettings;
}

function buildDemoUser(settings: UserSettings): UserDoc {
  return {
    id: LOCAL_LANDING_DEMO_OWNER_USER_ID,
    created_at: 0,
    updated_at: 0,
    email: LANDING_DEMO_ACCOUNT_EMAIL,
    name: "Memex Landing Demo",
    picture: null,
    featurebaseJwtToken: "",
    settings,
  };
}

let dbSeq = 0;

async function setupSidebarProviderGateTest({
  cachedConnections = [],
}: { cachedConnections?: AiRuntimeConnection[] } = {}) {
  const defaultSettings = buildDefaultUserSettings();
  defaultSettings.aiChat.config.aiProviderConnections =
    summarizeRuntimeConnections(cachedConnections);
  const demoUser = buildDemoUser(defaultSettings);
  const connectionRequests: Deferred<AiRuntimeConnection[]>[] = [];
  let connectionRequestWaiter: Deferred<
    Deferred<AiRuntimeConnection[]>
  > | null = null;

  const nextConnectionRequest = async (): Promise<
    Deferred<AiRuntimeConnection[]>
  > => {
    const existing = connectionRequests.shift();
    if (existing) return existing;
    connectionRequestWaiter =
      Promise.withResolvers<Deferred<AiRuntimeConnection[]>>();
    return connectionRequestWaiter.promise;
  };

  const transport = new DirectRpcTransport();
  const db = createClient<CommonDatabase>(LOCAL_API_URL, "local-anon-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: `sidebar-ai-provider-gate-${++dbSeq}`,
    },
    global: {
      fetch: async (input) => {
        const url = new URL(
          typeof input === "string" || input instanceof URL ? input : input.url,
        );
        if (url.pathname.endsWith("/rpc/memex_get_current_user_settings")) {
          return new Response(JSON.stringify(defaultSettings), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`Unexpected PostgREST request: ${url.pathname}`);
      },
    },
  });

  const webExtAPIs = setupMockChrome({ tabId: 1, baseUrl: LOCAL_API_URL });
  const rpc = {
    contentScriptRpcClient:
      createRpcClient<ContentScriptRemoteInterface>(transport),
    optionsScriptRpcClient:
      createRpcClient<OptionsScriptRemoteInterface>(transport),
  };
  const getUrl = () => LOCAL_API_URL;
  const bgServices = setupBackgroundTestServices({
    webExtAPIs,
    db,
    getPublishableKey: () => "local-anon-key",
    getApiUrl: getUrl,
    getFunctionsUrl: getUrl,
    ...rpc,
  });

  const demoAuthUser = {
    uid: LOCAL_LANDING_DEMO_OWNER_USER_ID,
    isAnonymous: false,
    email: LANDING_DEMO_ACCOUNT_EMAIL,
    displayName: "Memex Landing Demo",
    photoURL: null,
    created_at: null,
  };
  bgServices.auth = new (class extends AuthService {
    override getCurrentUser = async () => demoAuthUser;
  })({
    db,
    getPublishableKey: () => "local-anon-key",
    getApiUrl: getUrl,
  });

  if (!(bgServices.cloudFunctions instanceof TestCloudFunctionsService)) {
    throw new Error("Expected TestCloudFunctionsService");
  }
  bgServices.cloudFunctions.setMockResponse("get-current-user-settings", {
    settings: defaultSettings,
  });

  // Fake only the outside provider-runtime service boundary so tests control
  // when provider connections resolve or fail while SettingsBackgroundLogic and
  // SettingsGlobalLogicPlugin stay real.
  bgServices.aiRuntime = new (class extends AiRuntimeClientService {
    override async listConnections(): Promise<AiRuntimeConnection[]> {
      const pending = Promise.withResolvers<AiRuntimeConnection[]>();
      if (connectionRequestWaiter) {
        const waiter = connectionRequestWaiter;
        connectionRequestWaiter = null;
        waiter.resolve(pending);
      } else {
        connectionRequests.push(pending);
      }
      return pending.promise;
    }
  })({
    getAccessToken: async () => "test-access-token",
  });

  const storage = setupStorage({ database: createDatabaseService(db) });
  const settingsBackground = new SettingsBackgroundLogic({
    webExtAPIs,
    services: bgServices,
    storage,
    ...rpc,
    localSettingsStorage: new SettingsLocalStorage({
      storage: webExtAPIs.storage.local,
      originLocalStorage: window.localStorage,
    }),
    extensionManagement: {
      uninstallSelf: async () => {},
    },
  });

  const capturedErrors: ErrorHandlingBackgroundEvent[] = [];
  const errorHandlingEvents = new EventEmitter<ErrorHandlingBackgroundEvent>();
  errorHandlingEvents.listen((event) => {
    capturedErrors.push(event);
  });

  const aiExecutionsEvents = new EventEmitter<AiExecutionsBackgroundEvent>();
  const pageInteractionsEvents = new EventEmitter<unknown>();
  const disposeRpcServer = createRpcServer(transport, {
    settings: settingsBackground,
    errorHandling: { events: errorHandlingEvents, remoteInterface: {} },
    onboarding: { events: new EventEmitter<unknown>(), remoteInterface: {} },
    aiExecutions: { events: aiExecutionsEvents, remoteInterface: {} },
    pageInteractions: { events: pageInteractionsEvents, remoteInterface: {} },
    auth: {
      events: new EventEmitter<unknown>(),
      remoteInterface: {
        getCurrentAuthUser: async () => ({
          uid: LOCAL_LANDING_DEMO_OWNER_USER_ID,
          isAnonymous: false,
          email: LANDING_DEMO_ACCOUNT_EMAIL,
          displayName: "Memex Landing Demo",
          photoURL: null,
          created_at: null,
        }),
      },
    },
  });

  const bgModules =
    createRpcClient<BackgroundModuleRemoteInterfaces>(transport);
  const logger = new MemoryLoggerService();
  const uiServices = {
    ...setupContentScriptTestServices({
      webExtAPIs,
      window,
      document,
      runtimeConfig: createAppRuntimeConfig(),
      bgModules,
    }),
    logger,
  };

  const { logic: globalLogic } = await setupLogicTest(
    {},
    () =>
      new TestContentScriptGlobalUILogic({
        services: uiServices,
        bgModules,
        rpcTransport: transport,
        createPluginFactories: createGlobalUIPluginFactories,
        initialInputs: {
          unmountContentScript: () => {},
          disableSystemThemeDetection: true,
          skipStoredThemePreferenceRead: true,
        },
      }),
  );

  // Load cached profile settings without running the deferred AI provider
  // connection refresh yet, matching the in-app browser sidebar boot state.
  globalLogic.acceptAuthenticatedUser(demoUser);
  await globalLogic.plugins.settings.loadSettings();

  const emittedEvents: ExtUIEvent[] = [];
  const stopEventListener = globalLogic.events.listen((event) => {
    emittedEvents.push(event);
  });

  const { logic: sidebarLogic } = await setupLogicTest(
    {},
    () =>
      new SidebarLogic({
        services: uiServices,
        globalLogic,
        bgModules,
        initialInputs: {
          events: globalLogic.events,
          uiCapabilities: createAppUICapabilities(),
          loadState: "success",
          canShowActivationIntro: false,
          isTriggerBlockedBySettings: false,
          useMobileActionBarLayout: false,
          shouldUseSideBySideMobileBrowserLayout: false,
        },
      }),
  );

  onTestFinished(async () => {
    stopEventListener();
    disposeRpcServer();
    transport.destroy();
    await settingsBackground.cleanup();
  });

  return {
    globalLogic,
    sidebarLogic,
    nextConnectionRequest,
    capturedErrors,
    emittedEvents,
  };
}

const openAsk = {
  type: "sidebarOpen",
  route: "agent-chat",
  mode: "sidebar",
  forceOpen: true,
} as const;

describe("SidebarLogic Ask AI provider gate", () => {
  it.each([
    { name: "a connected provider", cachedConnections: [CONNECTED_PROVIDER] },
    { name: "no provider", cachedConnections: [] },
    {
      name: "a provider that needs a new sign-in",
      cachedConnections: [
        { ...CONNECTED_PROVIDER, status: "reauthentication_required" as const },
      ],
    },
  ])(
    "opens Ask before the server answers for cached settings with $name",
    async ({ cachedConnections }) => {
      const { globalLogic, sidebarLogic, capturedErrors } =
        await setupSidebarProviderGateTest({ cachedConnections });

      // No request for the connections gets an answer in this test.
      await globalLogic.events.emit(openAsk);

      expect(sidebarLogic.state).toMatchObject({
        mode: "sidebar",
        tab: "agent-chat",
        queryMode: "ask",
      });
      expect(globalLogic.fullScreenOverlayStore.getSnapshot()).toBeNull();
      expect(capturedErrors).toEqual([]);
    },
  );

  it("opens Ask when the connections could not load", async () => {
    const { globalLogic, sidebarLogic, nextConnectionRequest } =
      await setupSidebarProviderGateTest();
    const refresh = globalLogic.plugins.settings.refreshDeferredSettings();
    (await nextConnectionRequest()).reject(
      new Error("Provider runtime unavailable"),
    );
    await refresh;
    expect(
      globalLogic.plugins.settings.state.aiProviderConnectionsLoadState,
    ).toBe("error");

    await globalLogic.events.emit(openAsk);

    expect(sidebarLogic.state.mode).toBe("sidebar");
    expect(globalLogic.fullScreenOverlayStore.getSnapshot()).toBeNull();
  });

  it("opens only the AI setup when the tab knows that no provider is connected", async () => {
    const {
      globalLogic,
      sidebarLogic,
      nextConnectionRequest,
      capturedErrors,
      emittedEvents,
    } = await setupSidebarProviderGateTest();
    const refresh = globalLogic.plugins.settings.refreshDeferredSettings();
    (await nextConnectionRequest()).resolve([]);
    await refresh;

    await globalLogic.events.emit(openAsk);

    expect(sidebarLogic.state.mode).toBe("default");
    expect(globalLogic.fullScreenOverlayStore.getSnapshot()).toMatchObject({
      type: "ai-subscription-setup",
    });
    expect(
      emittedEvents.filter((event) => event.type === "dashboardRouteRequested"),
    ).toEqual([]);
    expect(capturedErrors).toEqual([]);
  });
});
