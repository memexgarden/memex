import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { attempt } from "~/features/core/utils/with-request-limit";
import type {
  NativeAuthBrowserResult,
  NativeAuthBrowserServiceInterface,
} from "./types";

export interface NativeAuthBrowserModule {
  maybeCompleteAuthSession(): unknown;
  openAuthSessionAsync(
    authorizeUrl: string,
    callbackUrl: string,
    options?: {
      createTask?: boolean;
      useProxyActivity?: boolean;
    },
  ): Promise<{ type: string; url?: string }>;
}

export interface NativeAuthBrowserServiceDependencies {
  platform: "ios" | "android";
  loadWebBrowser(): Promise<NativeAuthBrowserModule>;
}

export class NativeAuthBrowserService implements NativeAuthBrowserServiceInterface {
  private webBrowserPromise: Promise<NativeAuthBrowserModule> | null = null;

  constructor(private readonly deps: NativeAuthBrowserServiceDependencies) {}

  async openAuthSession(
    authorizeUrl: string,
    callbackUrl: string,
  ): Promise<NativeAuthBrowserResult> {
    const webBrowser = await this.loadWebBrowser();
    const result = await webBrowser.openAuthSessionAsync(
      authorizeUrl,
      callbackUrl,
      this.deps.platform === "android"
        ? {
            createTask: true,
            useProxyActivity: true,
          }
        : undefined,
    );
    return {
      status:
        result.type === "success"
          ? "success"
          : result.type === "cancel"
            ? "cancelled"
            : "failed",
      url: typeof result.url === "string" ? result.url : undefined,
    };
  }

  private loadWebBrowser(): Promise<NativeAuthBrowserModule> {
    if (!this.webBrowserPromise) {
      this.webBrowserPromise = runBoundaryEffect(
        attempt(() => this.deps.loadWebBrowser()).pipe(
          Effect.tap((module) =>
            Effect.sync(() => module.maybeCompleteAuthSession()),
          ),
          // The next sign-in loads it again.
          Effect.onError(() =>
            Effect.sync(() => {
              this.webBrowserPromise = null;
            }),
          ),
        ),
      );
    }
    return this.webBrowserPromise;
  }
}
