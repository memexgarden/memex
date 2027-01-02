import type ExpoConstants from "expo-constants";
import type * as ExpoLinking from "expo-linking";
import type { getShareExtensionKey } from "expo-share-intent";
import { canonicalMobileBackendOrigin } from "~/features/core/utils/backend-origin";
import {
  buildMobileWebAppRuntimeUrl,
  normalizeLocalUrlForPlatform,
} from "../utils/mobile-web-app-url";
import type {
  MobilePlatform,
  MobileWebAppPathname,
  NativeRuntimeServiceInterface,
} from "./types";
import { resolveMemexPublicEndpoints } from "@app/common/features/core/utils/public-endpoints";
import {
  DEFAULT_LOCAL_MEMEX_GATEWAY_ORIGIN,
  HOSTED_MEMEX_PUBLIC_ORIGIN,
  type MemexInstanceDiscovery,
  type MemexWebRuntimeConfig,
  MEMEX_RUNTIME_CONFIG_GLOBAL,
} from "@app/common/features/self-hosting/types";

const PRODUCTION_PUBLISHABLE_KEY =
  "mx_publishable_oF2D-C0HqeerVe-bj9ly1YoAx2Vl5giJ";

/** Build settings as the start file reads them, before any cleanup. */
export interface NativeRuntimeEnvironment {
  webAppOrigin?: string;
  oauthRedirectUrl?: string;
  publicOrigin?: string;
  publishableKey?: string;
  googleWebClientId?: string;
  googleIosClientId?: string;
  localBackendHost?: string;
  publicLocalBackendHost?: string;
  useProductionBackend?: string;
}

export interface NativeRuntimeServiceDependencies {
  environment: NativeRuntimeEnvironment;
  instance?: MemexInstanceDiscovery;
  webRuntimeConfig?: MemexWebRuntimeConfig;
  localWebPort?: string;
  platform: MobilePlatform;
  osVersion?: string;
  constants: typeof ExpoConstants;
  /** The app config inside the installed app: an object on iOS, JSON on Android. */
  installedAppConfig?: unknown;
  linking: Pick<typeof ExpoLinking, "createURL">;
  getShareExtensionKey: typeof getShareExtensionKey;
  isDevelopment: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractHost(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const parsed = new URL(value.includes("://") ? value : `http://${value}`);
    return parsed.hostname || undefined;
  } catch {
    return value.split(":")[0]?.trim() || undefined;
  }
}

export class NativeRuntimeService implements NativeRuntimeServiceInterface {
  readonly platform: MobilePlatform;
  readonly osVersion: string | undefined;
  readonly webBackendConfigScript: string;

  constructor(private readonly deps: NativeRuntimeServiceDependencies) {
    this.platform = deps.platform;
    this.osVersion = deps.osVersion;
    const globals = {
      MEMEX_PUBLIC_ORIGIN: this.getNativeMobilePublicOrigin(),
      MEMEX_PUBLISHABLE_KEY: this.getNativeMobilePublishableKey(),
      [MEMEX_RUNTIME_CONFIG_GLOBAL]: deps.webRuntimeConfig,
    };
    this.webBackendConfigScript = `Object.assign(globalThis, ${JSON.stringify(globals).replaceAll("<", "\\u003c")});`;
  }

  get isDevelopment(): boolean {
    return this.deps.isDevelopment;
  }

  get appVersion(): string {
    return this.deps.constants.expoConfig?.version ?? "1.0.3";
  }

  /**
   * The version that the store installed, or an empty string when unknown.
   * `appVersion` changes with every over-the-air update, so only this one can
   * be compared with the version in the store.
   */
  get installedAppVersion(): string {
    const { installedAppConfig } = this.deps;
    const config: unknown =
      typeof installedAppConfig === "string" && installedAppConfig
        ? JSON.parse(installedAppConfig)
        : installedAppConfig;
    return isObject(config) && typeof config.version === "string"
      ? config.version
      : "";
  }

  get androidPackageName(): string | undefined {
    return this.deps.constants.expoConfig?.android?.package;
  }

  get iosBundleIdentifier(): string | undefined {
    return this.deps.constants.expoConfig?.ios?.bundleIdentifier;
  }

  get shareExtensionKey(): string {
    return this.deps.getShareExtensionKey({ scheme: "memex" });
  }

  getMobileWebAppHostCandidates(): (string | undefined)[] {
    return [
      this.deps.constants.expoConfig?.hostUri,
      (
        this.deps.constants.expoGoConfig as {
          debuggerHost?: string;
        } | null
      )?.debuggerHost,
      (
        this.deps.constants.manifest2 as {
          extra?: { expoClient?: { hostUri?: string } };
        } | null
      )?.extra?.expoClient?.hostUri,
      (() => {
        try {
          return this.deps.linking.createURL("/");
        } catch {
          return undefined;
        }
      })(),
    ];
  }

  getMobileWebAppUrl(pathname: MobileWebAppPathname): string {
    const configuredWebAppOrigin = (
      this.deps.environment.webAppOrigin || ""
    ).trim();
    const publicOrigin =
      this.deps.instance || this.shouldUseProductionBackend()
        ? this.getNativeMobilePublicOrigin()
        : configuredWebAppOrigin || this.configuredPublicOrigin;
    return buildMobileWebAppRuntimeUrl({
      pathname,
      platform: this.platform,
      overrideUrl: publicOrigin,
      useProductionBackend: this.shouldUseProductionBackend(),
      isDev: this.deps.isDevelopment,
      hostCandidates: this.getMobileWebAppHostCandidates(),
      localWebPort: this.deps.localWebPort,
    });
  }

  getExpoHostedOAuthCallbackUrl(): string | null {
    if (!this.isExpoGoApp()) {
      return null;
    }

    const expoGoDebuggerHost = (
      this.deps.constants.expoGoConfig as {
        debuggerHost?: string;
      } | null
    )?.debuggerHost;

    const hostUri = [
      expoGoDebuggerHost,
      (
        this.deps.constants.manifest2 as {
          extra?: { expoClient?: { hostUri?: string } };
        } | null
      )?.extra?.expoClient?.hostUri,
      this.deps.constants.expoConfig?.hostUri,
    ].find((candidate) => !!candidate);
    if (!hostUri) {
      return null;
    }
    return `exp://${hostUri.replace(/^exp:\/\//, "").replace(/^https?:\/\//, "")}/--/auth/callback`;
  }

  getMobileOAuthCallbackUrl(): string {
    const explicitRedirect = this.deps.environment.oauthRedirectUrl?.trim();
    if (explicitRedirect) {
      const callback = new URL(explicitRedirect);
      if (callback.protocol === "https:" || callback.protocol === "http:") {
        const instanceCallback = new URL(this.getNativeMobilePublicOrigin());
        instanceCallback.pathname = callback.pathname;
        instanceCallback.search = callback.search;
        return instanceCallback.href;
      }
      return explicitRedirect;
    }
    return (
      this.getExpoHostedOAuthCallbackUrl() ??
      this.deps.linking.createURL("auth/callback", { scheme: "memex" })
    );
  }

  getNativeMobileApiUrl(platform: MobilePlatform = this.platform): string {
    return this.getNativeMobilePublicOrigin(platform);
  }

  private get configuredPublicOrigin(): string | undefined {
    const manifestOrigin: unknown =
      this.deps.constants.expoConfig?.extra?.memexPublicOrigin;
    return (
      this.deps.instance?.publicOrigin ||
      (typeof manifestOrigin === "string" && manifestOrigin.trim()) ||
      this.deps.environment.publicOrigin?.trim()
    );
  }

  getNativeMobilePublicOrigin(
    platform: MobilePlatform = this.platform,
  ): string {
    const url =
      this.configuredPublicOrigin ||
      (this.shouldUseProductionBackend()
        ? HOSTED_MEMEX_PUBLIC_ORIGIN
        : DEFAULT_LOCAL_MEMEX_GATEWAY_ORIGIN);
    return canonicalMobileBackendOrigin(
      normalizeLocalUrlForPlatform({
        url: resolveMemexPublicEndpoints(url).publicOrigin,
        platform,
        host: this.getNativeMobileRuntimeHost(),
      }),
    );
  }

  getNativeMobileFunctionsUrl(
    platform: MobilePlatform = this.platform,
  ): string {
    const publicOrigin = this.getNativeMobilePublicOrigin(platform);
    return resolveMemexPublicEndpoints(publicOrigin).functionsUrl;
  }

  getNativeMobilePublishableKey(): string {
    return (
      this.deps.instance?.publishableKey ||
      this.deps.constants.expoConfig?.extra?.memexPublishableKey ||
      this.deps.environment.publishableKey?.trim() ||
      (this.getNativeMobilePublicOrigin() === HOSTED_MEMEX_PUBLIC_ORIGIN
        ? PRODUCTION_PUBLISHABLE_KEY
        : "")
    );
  }

  getNativeMobileGoogleWebClientId(): string {
    return (this.deps.environment.googleWebClientId || "").trim();
  }

  getNativeMobileGoogleIosClientId(): string {
    return (this.deps.environment.googleIosClientId || "").trim();
  }

  shouldUseProductionBackend(): boolean {
    if (
      this.deps.environment.localBackendHost?.trim() ||
      this.deps.environment.publicLocalBackendHost?.trim()
    ) {
      return false;
    }
    const configured = this.deps.environment.useProductionBackend;
    return configured == null ? !this.deps.isDevelopment : configured === "1";
  }

  isExpoGoApp(): boolean {
    return this.deps.constants.appOwnership === "expo";
  }

  private getNativeMobileRuntimeHost(): string | undefined {
    return [
      this.deps.environment.localBackendHost,
      this.deps.environment.publicLocalBackendHost,
      ...this.getMobileWebAppHostCandidates(),
    ]
      .map((candidate) => extractHost(candidate))
      .find((candidate) => Boolean(candidate));
  }
}
