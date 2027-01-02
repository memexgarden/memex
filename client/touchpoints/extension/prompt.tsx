import "@/features/core/ui/app.css";
import { Effect } from "effect";
import ReactDOM from "react-dom/client";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import { createGlobalUIPluginFactories } from "@/features/app-runtime/ui/create-global-ui-plugin-factories";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { setupContentScriptServices } from "@/features/core/live/services/content-script";
import { setupExtensionBackendProfileConfig } from "@/features/core/live/setup-extension-backend-profile-config";
import { ExtUIContextProvider } from "@/features/core/live/ui/context-provider";
import { UIFrontendAppProvider } from "@/features/core/live/ui/frontend-app-runtime";
import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import { useLogic } from "@/features/core/logic/use-logic";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import { ResponsiveToastProvider } from "@/features/core/ui/components/responsive-toast-provider";
import { OptionsScriptGlobalUILogic } from "@/features/global-ui-state/ui/options-script-global-ui-logic";
import {
  openFeaturebaseSupportChat,
  toggleFeaturebaseSupportChat,
} from "@/features/help/utils/open-featurebase-chat";
import { ErrorBox } from "@/features/in-page-ui/ui/error-box";
import { ExtensionPermissionPromptService } from "@/features/onboarding/services/extension-permission-prompt-service";
import { PermissionPrompt } from "@/features/onboarding/ui/permission-prompt";
import type { PermissionReason } from "@/features/web-extension-api/logic/types";
import { ExtensionConnectPromptService } from "@/features/self-hosting/services/extension-connect-prompt-service";
import { ExtensionConnectPrompt } from "@/features/self-hosting/ui/extension-connect-prompt";
import { initializeExtensionBackendProfile } from "@/features/self-hosting/utils/extension/backend-profiles";
import { FontLoader } from "@/features/ui-theme/ui/font-loader";
import { MemexThemeProvider } from "@/features/ui-theme/ui/memex-theme-provider";
import {
  resolveUIThemePreference,
  type UIThemePreference,
} from "@/features/ui-theme/utils/ui-theme-bootstrap";
import { createRpcClient } from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import { loadStoredThemePreference } from "./content-script-stored-theme";

const logger = new ConsoleLoggerService({ minLevel: "debug" });
const connectPrompt = new ExtensionConnectPromptService({
  webExtAPIs: chrome,
  window,
});
const permissionPrompt = new ExtensionPermissionPromptService({
  webExtAPIs: chrome,
  window,
});

// The prompt shows only two small cards. `createAppUICapabilities()` would
// pull the dashboard, the editor and the chat into `prompt.js`.
const uiCapabilities = {
  supportChat: {
    openSupportChat: (params) => openFeaturebaseSupportChat(logger, params),
    toggleSupportChat: (params) => toggleFeaturebaseSupportChat(logger, params),
  },
} as Pick<ExtUICapabilities, "supportChat"> as ExtUICapabilities;

/** The reason of `?mode=permissions&reason=…`, or of the older `?request_permissions=…`. */
function getPermissionReason(): PermissionReason | null {
  const params = new URLSearchParams(window.location.search);
  const reason =
    params.get("mode") === "permissions"
      ? params.get("reason")
      : params.get("request_permissions");
  return reason === "auto-update" || reason === "video-transcription"
    ? reason
    : null;
}

function createPromptDependencies() {
  const rpcTransport = new WebExtensionRpcTransport({
    onError: (error, { moduleName, methodName, event }) => {
      const method = methodName == null ? "" : `.${String(methodName)}`;
      const eventName = event == null ? "" : `:${String(event)}`;
      bgModules.errorHandling.events.emitDetached({
        type: "captureError",
        error,
        options: {
          context: `unified-ui-rpc-failure:${String(moduleName)}${method}${eventName}`,
          errorClass: "red",
        },
      });
    },
  });
  const bgModules =
    createRpcClient<BackgroundModuleRemoteInterfaces>(rpcTransport);
  const services = setupContentScriptServices({
    window,
    webExtAPIs: chrome,
    document,
    bgModules,
    runtimeConfig: createAppRuntimeConfig(),
  });
  return { rpcTransport, bgModules, services };
}

function App({
  rpcTransport,
  bgModules,
  services,
  initialThemePreference,
  permissionReason,
}: ReturnType<typeof createPromptDependencies> & {
  initialThemePreference: UIThemePreference;
  permissionReason: PermissionReason | null;
}) {
  const { logic: globalLogic, state: globalState } = useLogic({
    LogicClass: OptionsScriptGlobalUILogic,
    deps: {
      services,
      bgModules,
      rpcTransport,
      createPluginFactories: createGlobalUIPluginFactories,
    },
    initialInputs: {
      initialTheme: resolveUIThemePreference(initialThemePreference),
      initialThemePreference,
      closeTab: () => window.close(),
    },
  });

  return (
    <ExtUIContextProvider
      services={services}
      bgModules={bgModules}
      globalLogic={globalLogic}
      globalState={globalState}
      events={globalLogic.events}
      uiCapabilities={uiCapabilities}
    >
      <MemexThemeProvider
        theme={globalState.colorTheme}
        defaultTheme={resolveUIThemePreference(initialThemePreference)}
        iconsService={services.icons}
      >
        <FontLoader />
        {permissionReason ? (
          <PermissionPrompt
            reason={permissionReason}
            permissionPrompt={permissionPrompt}
          />
        ) : (
          <ExtensionConnectPrompt connectPrompt={connectPrompt} />
        )}
        <ResponsiveToastProvider isAboveOverlays>
          <ErrorBox />
        </ResponsiveToastProvider>
      </MemexThemeProvider>
    </ExtUIContextProvider>
  );
}

function mountPrompt(rootEl: HTMLElement): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => initializeExtensionBackendProfile(),
      catch: (error) => error,
    });
    const deps = createPromptDependencies();
    const [initialThemePreference] = yield* Effect.all(
      [
        loadStoredThemePreference({
          settings: deps.bgModules.settings,
          logger,
        }),
        Effect.tryPromise({
          try: () => deps.services.siteLogics.initialize(),
          catch: (error) => error,
        }),
      ],
      { concurrency: "unbounded" },
    );
    ReactDOM.createRoot(rootEl).render(
      <OverlayEnvironmentProvider anchor={rootEl}>
        <UIFrontendAppProvider
          context={{ services: deps.services, bgModules: deps.bgModules }}
        >
          <App
            {...deps}
            initialThemePreference={initialThemePreference}
            permissionReason={getPermissionReason()}
          />
        </UIFrontendAppProvider>
      </OverlayEnvironmentProvider>,
    );
  });
}

const rootEl = document.getElementById("app");
if (!rootEl) {
  throw new Error("Root element not found");
}

setupExtensionBackendProfileConfig();
void runBoundaryEffect(mountPrompt(rootEl)).catch((error: unknown) => {
  logger.error("Failed to initialize the extension prompt", { error });
  rootEl.textContent =
    "Could not load the selected Memex instance. Reload the extension to try again.";
});
