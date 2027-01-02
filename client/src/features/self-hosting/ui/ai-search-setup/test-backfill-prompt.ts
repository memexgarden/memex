import { afterEach, vi } from "vitest";
import type { AuthServiceInterface } from "@app/common/features/auth/services/types";
import type { InstanceFeatureSettings } from "@app/common/features/self-hosting/utils/feature-settings";
import type { ErrorHandlingBackgroundRemoteInterface } from "@/features/error-handling/logic/types";
import { AdminUpdateService } from "../../services/admin-update-service";
import { FeatureSettingsGlobalPlugin } from "../feature-settings-global-plugin";
import { FeatureSettingsLogic } from "../feature-settings-logic";
import { MemexAccountLogic } from "../memex-account/logic";
import { AiSearchSetupLogic } from "./logic";

export const ORIGIN = window.location.origin;
export const auth = {
  refreshIdToken: async () => ({ accessToken: "token-1" }),
} as unknown as Pick<AuthServiceInterface, "refreshIdToken">;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup();
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

export function createHarness(options: {
  initialSettings: InstanceFeatureSettings;
  afterSaveSettings?: InstanceFeatureSettings;
  unindexedItems: number;
  pdfsWithoutKey?: number;
  balanceMicros?: number | null;
  failFirstCount?: boolean;
  failDisconnect?: boolean;
  failConnectionRefresh?: boolean;
  failDisconnectRefresh?: boolean;
  pendingCount?: Promise<Response>;
}) {
  let currentSettings = options.initialSettings;
  let failRead: "shared" | "setup" | undefined;
  const requests: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn((input: string, init?: RequestInit) => {
      const { pathname } = new URL(input);
      const method = init?.method ?? "GET";
      requests.push(`${method} ${pathname}`);

      if (pathname === "/api/admin/features" && method === "GET") {
        // Separate the cache refresh from setup's independent read even
        // when both requests reach the server at the same time.
        const reader =
          new Headers(init?.headers).get("Authorization") ===
          "Bearer shared-session"
            ? "shared"
            : "setup";
        if (failRead === reader) {
          failRead = undefined;
          return Promise.resolve(new Response(null, { status: 503 }));
        }
        return Promise.resolve(Response.json(currentSettings));
      }
      if (pathname === "/api/admin/features" && method === "PUT") {
        if (JSON.parse(String(init?.body)).apiKey === "") {
          currentSettings = NO_KEY_SETTINGS;
        } else if (options.afterSaveSettings) {
          currentSettings = options.afterSaveSettings;
          if (options.failConnectionRefresh) failRead = "setup";
        }
        return Promise.resolve(Response.json(currentSettings));
      }
      if (pathname === "/api/admin/memex-services" && method === "DELETE") {
        if (options.failDisconnect)
          return Promise.resolve(new Response(null, { status: 503 }));
        currentSettings = {
          ...currentSettings,
          memexServices: { connected: false },
        };
        if (options.failDisconnectRefresh) failRead = "shared";
        return Promise.resolve(
          Response.json({ balanceMicros: null, kind: null }),
        );
      }
      if (pathname === "/api/admin/memex-services" && method === "GET") {
        return Promise.resolve(
          Response.json({
            balanceMicros: options.balanceMicros ?? null,
            kind: "instance",
          }),
        );
      }
      if (
        pathname === "/api/admin/memex-services/api-key" &&
        method === "PUT"
      ) {
        if (options.afterSaveSettings) {
          currentSettings = options.afterSaveSettings;
          if (options.failConnectionRefresh) failRead = "shared";
        }
        return Promise.resolve(
          Response.json({
            balanceMicros: options.balanceMicros ?? 100_000,
            kind: "instance",
          }),
        );
      }
      if (pathname === "/api/admin/memex-services/prices" && method === "GET") {
        return Promise.resolve(Response.json({ catalog: null }));
      }
      if (pathname === "/api/admin/search-backfill" && method === "GET") {
        if (
          options.failFirstCount &&
          requests.filter((entry) => entry === "GET /api/admin/search-backfill")
            .length === 1
        )
          return Promise.resolve(new Response(null, { status: 503 }));
        if (options.pendingCount) return options.pendingCount;
        return Promise.resolve(
          Response.json({
            unindexedItems: options.unindexedItems,
            pdfsWithoutKey: options.pdfsWithoutKey ?? 0,
          }),
        );
      }
      if (pathname === "/api/admin/search-backfill" && method === "POST") {
        return Promise.resolve(
          Response.json({
            unindexedItems: options.unindexedItems,
            pdfsWithoutKey: options.pdfsWithoutKey ?? 0,
          }),
        );
      }
      if (pathname === "/api/admin/restart" && method === "POST") {
        currentSettings = {
          ...currentSettings,
          startedAt: currentSettings.startedAt + 1,
          openRouter: {
            ...currentSettings.openRouter,
            restartRequired: false,
          },
        };
        return Promise.resolve(Response.json({ restarting: true }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }),
  );

  const errorHandling = {
    events: { emitDetached: vi.fn() },
  } as unknown as ErrorHandlingBackgroundRemoteInterface;
  const adminUpdate = new AdminUpdateService();
  const plugin = new FeatureSettingsGlobalPlugin({
    services: {
      adminUpdate,
      auth: {
        getCurrentSession: async () => ({ accessToken: "shared-session" }),
      },
    },
    api: { background: { errorHandling } },
  } as never);
  cleanups.push(() => plugin.cleanup());

  const onReady = vi.fn();
  const aiSearchSetup = new AiSearchSetupLogic({
    auth,
    adminUpdate,
    errorHandling,
    features: plugin.reader,
    initialInputs: {
      publicOrigin: ORIGIN,
      onReady,
    },
  });
  cleanups.push(() => aiSearchSetup.cleanup());

  const featureSettings = new FeatureSettingsLogic({
    adminUpdate,
    errorHandling,
    features: plugin.reader,
    initialInputs: {
      auth,
      publicOrigin: ORIGIN,
      onKeyAdded: () => void aiSearchSetup.offerBackfill(),
    },
  });
  cleanups.push(() => featureSettings.cleanup());

  const memexAccount = new MemexAccountLogic({
    adminUpdate,
    errorHandling,
    features: plugin.reader,
    initialInputs: {
      auth,
      publicOrigin: ORIGIN,
      onChange: featureSettings.load,
      onKeyAdded: () => void aiSearchSetup.offerBackfill(),
      connected: currentSettings.memexServices.connected,
    },
  });
  cleanups.push(() => memexAccount.cleanup());

  const backfillPostCount = () =>
    requests.filter((entry) => entry === "POST /api/admin/search-backfill")
      .length;

  return {
    plugin,
    aiSearchSetup,
    featureSettings,
    memexAccount,
    onReady,
    requests,
    backfillPostCount,
  };
}

export const NO_KEY_SETTINGS: InstanceFeatureSettings = {
  editable: true,
  startedAt: 1,
  openRouter: { configured: false, restartRequired: false },
  memexServices: { connected: false },
  signIn: { allowSignUp: false, clientIds: {}, restartRequired: false },
};

export const ACTIVE_KEY_SETTINGS: InstanceFeatureSettings = {
  editable: true,
  startedAt: 1,
  openRouter: { configured: true, restartRequired: false },
  memexServices: { connected: false },
  signIn: { allowSignUp: false, clientIds: {}, restartRequired: false },
};

export const KEY_NEEDS_RESTART_SETTINGS: InstanceFeatureSettings = {
  editable: true,
  startedAt: 1,
  openRouter: { configured: true, restartRequired: true },
  memexServices: { connected: false },
  signIn: { allowSignUp: false, clientIds: {}, restartRequired: false },
};

export const MEMEX_CREDITS_SETTINGS: InstanceFeatureSettings = {
  editable: true,
  startedAt: 1,
  openRouter: { configured: false, restartRequired: false },
  memexServices: { connected: true },
  signIn: { allowSignUp: false, clientIds: {}, restartRequired: false },
};

export const fakeSubmitEvent = () => ({ preventDefault: () => undefined });
