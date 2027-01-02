import type { Effect } from "effect";

export interface HealthMonitorHttpServiceInterface {
  probe(
    url: string,
    headers?: Record<string, string>,
  ): Effect.Effect<Response, unknown>;
  sendAlert(input: {
    url: string;
    body: string;
  }): Effect.Effect<Response, unknown>;
}

export interface EdgeRouterLoggerInterface {
  error(event: string, fields: Record<string, unknown>): void;
}

export type WorkerContext = {
  waitUntil(promise: Promise<unknown>): void;
};

export const HEALTH_PROBE_TIMEOUT_MS = 5_000;

export interface ViewerProxyEnv {
  MEMEX_PUBLIC_ORIGIN?: string;
  PUBLIC_ORIGIN?: string;
  AUTH_ORIGIN: string;
  STORAGE_ORIGIN: string;
  REST_ORIGIN: string;
  REALTIME_ORIGIN: string;
  ALWAYS_ON_FUNCTIONS_ORIGIN: string;
  SERVERLESS_FUNCTIONS_ORIGIN: string;
  PUBLIC_HOST: string;
  IMAGE_BUCKET: string;
  VIEWER_PROXY_USER_AGENT?: string;
  APP_ORIGIN?: string;
  ALLOWED_PARENT_ORIGINS?: string;
  VIEWER_PROXY_CLEAR_SITE_DATA?: string;
}
