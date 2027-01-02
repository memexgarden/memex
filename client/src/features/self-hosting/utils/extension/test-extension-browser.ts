/**
 * The browser and server sides of the extension backend profiles, for tests:
 * permissions, messages, tabs, windows, instance discovery and the auth server's account
 * answer like the real ones. The items of the extension storage are in the
 * local storage of a page. The profile store lock is Node's `navigator.locks`.
 */
import { Window } from "happy-dom";
import { vi } from "vitest";
import type { MemexInstanceDiscovery } from "@app/common/features/self-hosting/utils/contracts";
import type { ExtensionUpdateServiceInterface } from "../../services/types";

export const EXTENSION_ID = "jafcdndekgfbdajgmkiogbjackacckdp";
export const EXTENSION_VERSION = "3.4.5";

type Sender = chrome.runtime.MessageSender;
type MessageListener = (
  message: unknown,
  sender: Sender,
  sendResponse: (response: unknown) => void,
) => boolean;

export function instanceDiscovery(
  origin: string,
  instanceId: string,
  overrides: Partial<MemexInstanceDiscovery> = {},
): MemexInstanceDiscovery {
  return {
    schemaVersion: 2,
    instanceId,
    displayName: "Team Memex",
    serverVersion: "2.1.0",
    protocolVersion: 1,
    minExtensionVersion: "1.0.0",
    maxExtensionVersion: null,
    recommendedExtensionVersion: "3.0.0",
    compatibilityUrl: `${origin}/api/compatibility`,
    publicOrigin: origin,
    appUrl: `${origin}/dashboard`,
    apiUrl: `${origin}/api`,
    functionsUrl: `${origin}/api/v1/functions`,
    providerRuntimeUrl: `${origin}/api/provider`,
    transcriptionUrl: `${origin}/api/transcription`,
    publishableKey: "mx_publishable_team",
    authUrl: `${origin}/auth`,
    extensionPairingUrl: `${origin}/auth/extension-pairing`,
    adminUrl: `${origin}/settings`,
    serverUpdateUrl: `${origin}/settings`,
    authApiUrl: `${origin}/api/v1/auth`,
    storageUrl: `${origin}/api/v1/storage`,
    realtimeUrl: `${origin.replace(/^http/, "ws")}/api/v1/realtime`,
    imagesUrl: `${origin}/media`,
    mediaUrl: `${origin}/media`,
    permissionOrigins: [`${origin}/*`],
    extensionIds: [EXTENSION_ID],
    capabilities: {},
    ...overrides,
  };
}

type StorageChangeListener = (
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  areaName: string,
) => void;

function createStorageArea(
  items: Window["localStorage"],
  listeners: StorageChangeListener[],
) {
  const notify = (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  ) => listeners.forEach((listener) => listener(changes, "local"));
  return {
    get: async (key: string) => {
      const value = items.getItem(key);
      return value === null ? {} : { [key]: JSON.parse(value) };
    },
    set: async (values: Record<string, unknown>) => {
      const changes: Record<
        string,
        { oldValue?: unknown; newValue?: unknown }
      > = {};
      for (const [key, value] of Object.entries(values)) {
        const prev = items.getItem(key);
        items.setItem(key, JSON.stringify(value));
        changes[key] = {
          oldValue: prev === null ? undefined : JSON.parse(prev),
          newValue: value,
        };
      }
      notify(changes);
    },
    remove: async (key: string) => {
      const prev = items.getItem(key);
      items.removeItem(key);
      if (prev !== null) notify({ [key]: { oldValue: JSON.parse(prev) } });
    },
  };
}

/** The tokens of an account, which the auth server double reads again. */
export function sessionTokens(accountId: string) {
  const claims = {
    sub: accountId,
    session_id: `session-${accountId}`,
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return {
    accessToken: `header.${payload}.signature`,
    refreshToken: `refresh-${accountId}`,
    expiresAt: null,
  };
}

function accountOfRequest(init?: RequestInit): string {
  const authorization = new Headers(init?.headers).get("authorization") ?? "";
  const [, payload] = authorization.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString()).sub;
}

function createExtensionUpdate() {
  return {
    getExtensionVersion: () => EXTENSION_VERSION,
    canRequestUpdate: () => false as boolean,
    requestUpdate: vi.fn(async () => undefined),
    setBadgeText: vi.fn(async () => undefined),
    setTitle: vi.fn(async () => undefined),
    openExtensionPage: vi.fn(async () => undefined),
    isExtensionPageOpen: async () => false,
    createAlarm: async () => undefined,
    clearAlarm: async () => true,
    onAlarm: vi.fn<ExtensionUpdateServiceInterface["onAlarm"]>(),
    onUpdateAvailable:
      vi.fn<ExtensionUpdateServiceInterface["onUpdateAvailable"]>(),
    reload: vi.fn(),
  } satisfies ExtensionUpdateServiceInterface;
}

export function installExtensionBrowser() {
  const items = new Window({ url: "https://extension.example" }).localStorage;
  const storageListeners: StorageChangeListener[] = [];
  const grantedOrigins = new Set<string>();
  const instances = new Map<string, MemexInstanceDiscovery>();
  const linkedAccounts = new Map<string, string>();
  const heldDiscoveries = new Map<
    string,
    {
      started: PromiseWithResolvers<RequestInit["signal"]>;
      released: Promise<void>;
    }
  >();
  let areOriginsRequired = false;
  const messageListeners: MessageListener[] = [];
  const windowListeners: ((windowId: number) => void)[] = [];
  const windows = new Map<number, { url: string; focusCount: number }>();
  let windowCount = 0;
  const menus = new Map<string, { title: string; contexts: string[] }>();
  const openedTabs: string[] = [];
  const reload = vi.fn();
  const extensionUrl = (path: string) =>
    `chrome-extension://${EXTENSION_ID}/${path.replace(/^\//, "")}`;

  vi.stubGlobal("chrome", {
    storage: {
      local: createStorageArea(items, storageListeners),
      onChanged: {
        addListener: (listener: StorageChangeListener) =>
          storageListeners.push(listener),
        removeListener: (listener: StorageChangeListener) => {
          const index = storageListeners.indexOf(listener);
          if (index >= 0) storageListeners.splice(index, 1);
        },
      },
    },
    permissions: {
      contains: async ({ origins }: { origins: string[] }) =>
        origins.every((origin) => grantedOrigins.has(origin)),
      remove: async ({ origins }: { origins: string[] }) => {
        if (areOriginsRequired) {
          throw new Error("You cannot remove required permissions.");
        }
        return origins
          .map((origin) => grantedOrigins.delete(origin))
          .every(Boolean);
      },
    },
    contextMenus: {
      create: ({ id, title, contexts }: chrome.contextMenus.CreateProperties) =>
        menus.set(String(id), { title: title ?? "", contexts: [...contexts!] }),
      remove: (id: string, callback: () => void) => {
        menus.delete(id);
        callback();
      },
      onClicked: {
        addListener: () => undefined,
        removeListener: () => undefined,
      },
    },
    tabs: {
      create: async ({ url }: { url: string }) => {
        openedTabs.push(url);
        return { id: openedTabs.length };
      },
      query: async ({ url }: { url?: string }) =>
        [...windows]
          .filter(([, page]) => page.url === url)
          .map(([windowId]) => ({ windowId })),
    },
    windows: {
      create: async ({ url }: { url: string }) => {
        windowCount += 1;
        windows.set(windowCount, { url, focusCount: 1 });
        return { id: windowCount };
      },
      update: async (windowId: number, { focused }: { focused: boolean }) => {
        const page = windows.get(windowId);
        if (!page) throw new Error(`No window with id: ${windowId}.`);
        if (focused) page.focusCount += 1;
      },
      onRemoved: {
        addListener: (listener: (typeof windowListeners)[number]) =>
          windowListeners.push(listener),
      },
    },
    runtime: {
      id: EXTENSION_ID,
      reload,
      getURL: extensionUrl,
      getManifest: () => ({ version: EXTENSION_VERSION }),
      onMessage: {
        addListener: (listener: MessageListener) =>
          messageListeners.push(listener),
        removeListener: (listener: MessageListener) =>
          messageListeners.splice(messageListeners.indexOf(listener), 1),
      },
      onUpdateAvailable: {
        addListener: () => undefined,
        removeListener: () => undefined,
      },
    },
  });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const discovery = instances.get(url.origin);
    if (!discovery) throw new TypeError("fetch failed");
    if (url.pathname === "/api/v1/auth/user") {
      return Response.json({ id: accountOfRequest(init) });
    }
    if (url.pathname === "/api/v1/auth/extension-link") {
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/v1/auth/extension-link/session") {
      const accountId = linkedAccounts.get(url.origin);
      if (!accountId) {
        return Response.json(
          {
            code: "extension_link_not_found",
            error: "extension_link_not_found",
          },
          { status: 401 },
        );
      }
      const { accessToken, refreshToken } = sessionTokens(accountId);
      return Response.json({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
    }
    if (url.pathname !== "/.well-known/mem") {
      return new Response("Not found", { status: 404 });
    }
    const held = heldDiscoveries.get(url.origin);
    held?.started.resolve(init?.signal);
    await held?.released;
    return Response.json(discovery);
  });

  return {
    grantedOrigins,
    instances,
    linkedAccounts,
    /** Chrome's answer for an extension that requires `<all_urls>`. */
    requireAllOrigins: () => {
      areOriginsRequired = true;
    },
    /** The server does not answer until the returned function runs. */
    holdDiscovery: (origin: string): (() => void) => {
      const released = Promise.withResolvers<void>();
      heldDiscoveries.set(origin, {
        started: Promise.withResolvers<RequestInit["signal"]>(),
        released: released.promise,
      });
      return released.resolve;
    },
    discoveryStarted: (origin: string) =>
      heldDiscoveries.get(origin)!.started.promise,
    menus,
    openedTabs,
    /** The open popup windows. */
    windows,
    closeWindow: (windowId: number): void => {
      windows.delete(windowId);
      windowListeners.forEach((listener) => listener(windowId));
    },
    reload,
    extensionUpdate: createExtensionUpdate(),
    extensionPage: {
      id: EXTENSION_ID,
      url: extensionUrl("prompt.html?mode=connect"),
    } satisfies Sender,
    stored: (key: string): unknown => {
      const value = items.getItem(key);
      return value === null ? undefined : JSON.parse(value);
    },
    store: (key: string, value: unknown) =>
      items.setItem(key, JSON.stringify(value)),
    /** Chrome stops the service worker, which ends its listeners. */
    stopWorker: (): void => {
      messageListeners.length = 0;
      windowListeners.length = 0;
    },
    /** The response of the first listener that keeps the channel open. */
    send: (message: unknown, sender: Sender): Promise<unknown> =>
      new Promise((resolve) => {
        const open = [...messageListeners].map((listener) =>
          listener(message, sender, resolve),
        );
        if (!open.includes(true)) resolve(undefined);
      }),
  };
}
