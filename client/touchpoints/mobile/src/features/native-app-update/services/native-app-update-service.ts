import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import {
  attempt,
  withRequestLimit,
} from "~/features/core/utils/with-request-limit";
import type {
  NativeAppUpdateCheckResult,
  NativeAppUpdateLookupResult,
  NativeAppUpdatePlatform,
  NativeAppUpdateServiceInterface,
} from "./types";

interface NativeAppUpdateServiceDeps {
  platform: NativeAppUpdatePlatform;
  currentVersion: string;
  fetch: typeof fetch;
  isEnabled: boolean;
  androidNativeUpdateModule?: AndroidNativeAppUpdateModule;
  iosBundleIdentifier?: string;
  iosLookupUrl?: string;
  iosStoreUrl: string;
  androidPackageName?: string;
  androidStoreUrl: string;
}

interface AppleLookupResult {
  resultCount?: unknown;
  results?: unknown;
}

interface AppleLookupAppResult {
  bundleId?: unknown;
  trackViewUrl?: unknown;
  version?: unknown;
}

interface AndroidNativeAppUpdateModule {
  checkForUpdate(): Promise<AndroidNativeAppUpdateResult>;
}

interface AndroidNativeAppUpdateResult {
  isAvailable?: unknown;
  availableVersionCode?: unknown;
}

const DEFAULT_IOS_LOOKUP_URL = "https://itunes.apple.com/lookup";

function getString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export class NativeAppUpdateService implements NativeAppUpdateServiceInterface {
  constructor(private readonly deps: NativeAppUpdateServiceDeps) {}

  async checkForUpdate(): Promise<NativeAppUpdateLookupResult> {
    const currentVersion = this.deps.currentVersion.trim();

    if (!this.deps.isEnabled || !currentVersion) {
      return { status: "not_available" };
    }

    if (this.deps.platform === "ios") {
      return runBoundaryEffect(this.checkIosStoreVersion(currentVersion));
    }

    return this.checkAndroidNativeUpdate(currentVersion);
  }

  private checkIosStoreVersion(
    currentVersion: string,
  ): Effect.Effect<NativeAppUpdateLookupResult, unknown> {
    return Effect.gen({ self: this }, function* () {
      const bundleIdentifier = this.deps.iosBundleIdentifier?.trim();

      if (!bundleIdentifier) {
        return { status: "not_available" as const };
      }

      const lookupUrl = yield* Effect.try({
        try: () => new URL(this.deps.iosLookupUrl ?? DEFAULT_IOS_LOOKUP_URL),
        catch: (error) => error,
      });
      lookupUrl.searchParams.set("bundleId", bundleIdentifier);
      lookupUrl.searchParams.set("country", "us");

      const payload = yield* this.lookUpIosApp(lookupUrl.toString());
      const result = Array.isArray(payload.results)
        ? payload.results.find((candidate) => {
            const app = candidate as AppleLookupAppResult;
            return getString(app.bundleId) === bundleIdentifier;
          })
        : undefined;
      const appResult = result as AppleLookupAppResult | undefined;
      const latestVersion = getString(appResult?.version);

      if (!latestVersion) {
        return { status: "not_available" as const };
      }

      return {
        status: "ios_store_version" as const,
        currentVersion,
        latestVersion,
        storeUrl: getString(appResult?.trackViewUrl) ?? this.deps.iosStoreUrl,
      };
    });
  }

  private lookUpIosApp(url: string): Effect.Effect<AppleLookupResult, unknown> {
    return withRequestLimit({
      timeoutMs: 30_000,
      timeoutMessage: "Apple app lookup timed out",
      request: (signal) =>
        Effect.gen({ self: this }, function* () {
          const response = yield* attempt(() =>
            this.deps.fetch(url, { cache: "no-store", signal }),
          );
          if (!response.ok) {
            return yield* Effect.fail(
              new Error(
                `Apple app lookup failed with status ${response.status}`,
              ),
            );
          }
          return yield* attempt((): Promise<AppleLookupResult> =>
            response.json(),
          );
        }),
    });
  }

  private async checkAndroidNativeUpdate(
    currentVersion: string,
  ): Promise<NativeAppUpdateCheckResult> {
    const androidPackageName = this.deps.androidPackageName?.trim();
    const androidNativeUpdateModule = this.deps.androidNativeUpdateModule;

    if (!androidPackageName) {
      return { status: "not_available" };
    }

    if (!androidNativeUpdateModule) {
      throw new Error("Native Android app update module unavailable");
    }

    const result = await androidNativeUpdateModule.checkForUpdate();
    if (result.isAvailable !== true) {
      return { status: "not_available" };
    }

    const latestVersion =
      typeof result.availableVersionCode === "number"
        ? result.availableVersionCode.toString()
        : "available";

    return {
      status: "available",
      platform: "android",
      currentVersion,
      latestVersion,
      storeUrl: this.deps.androidStoreUrl,
    };
  }
}
