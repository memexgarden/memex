import { statfs } from "node:fs/promises";
import path from "node:path";
import { Effect, type Scope } from "effect";
import { parseIdleSleepMinutes } from "@app/common/features/core/utils/runtime-idle-sleep";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import { createObjectStorageService } from "~/features/core/live/object-storage";
import type { SelfHostedServerConfig } from "./config";
import {
  readJsonFile,
  readOperations,
  type ReportUnreadable,
} from "./operation-records";
import type { ReleaseRuntime } from "./release-runtime";
import { captureBackendSentryException } from "../../core/errors/process-error-handler";

type DiagnosticCheck = {
  ok: boolean;
  message: string;
  details?: Record<string, unknown>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The result of a check that could not run is its failure. */
function reportFailure(
  check: Effect.Effect<DiagnosticCheck, unknown, Scope.Scope>,
): Effect.Effect<DiagnosticCheck> {
  return Effect.catch(Effect.scoped(check), (error) =>
    Effect.succeed({ ok: false, message: errorMessage(error) }),
  );
}

/** Stops with its body when the check ends, or after the timeout. */
function fetchWithTimeout(
  input: () => string | URL,
  options: { timeoutMs: number; headers?: Record<string, string> },
): Effect.Effect<Response, unknown, Scope.Scope> {
  return Effect.gen(function* () {
    const signal = yield* Effect.abortSignal;
    return yield* Effect.tryPromise({
      try: () =>
        fetch(input(), {
          ...(options.headers ? { headers: options.headers } : {}),
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(options.timeoutMs),
          ]),
        }),
      catch: (error) => error,
    });
  });
}

/** The JSON body, or null when the service sent no valid JSON. */
function readBody<T>(response: Response): Effect.Effect<T | null> {
  return Effect.tryPromise({
    try: () => response.json() as Promise<T>,
    catch: (error) => error,
  }).pipe(Effect.catch(() => Effect.succeed(null)));
}

/** The settings that only the diagnostics use. */
function readDiagnosticsSettings(environment: NodeJS.ProcessEnv) {
  return {
    authKey: environment.MEMEX_ANON_KEY?.trim(),
    workersEnabled: environment.MEMEX_WORKERS_ENABLED !== "false",
    workersUrl: environment.BACKGROUND_WORKERS_URL,
    providerRuntimeUrl: environment.PROVIDER_RUNTIME_URL,
    transcriptionUrl: environment.MEDIA_TRANSCRIPTION_SERVICE_URL,
    storageMode:
      environment.MEMEX_STORAGE_MODE ??
      (environment.MEMEX_OBJECT_STORAGE_BACKEND === "s3" ? "s3" : "local"),
    // Workers and provider runtime sleep when idle on the native launcher and
    // under systemd (not on Railway), behind a socket that wakes them on the
    // next connection, so a probe would wake them. Same rule as the launcher's
    // resolveServiceIdleSleepMinutes.
    sleepsWhenIdle:
      environment.MEMEX_RUNTIME_MODE !== "railway" &&
      parseIdleSleepMinutes(environment.MEMEX_IDLE_SLEEP_MINUTES) !== null,
  };
}

export function createDiagnosticsRuntime(params: {
  config: SelfHostedServerConfig;
  releaseRuntime: ReleaseRuntime;
  logger: LoggerServiceInterface;
}) {
  const settings = readDiagnosticsSettings(process.env);

  // Readiness asks often, so each file is reported once per process.
  const reported = new Set<string>();
  const reportUnreadable: ReportUnreadable = (name, error) => {
    if (reported.has(name)) return;
    reported.add(name);
    void captureBackendSentryException(error, {
      context: "self-hosting:operations-unreadable",
    });
  };

  const checkHttpService = (input: {
    name: string;
    url: string | null;
    enabled?: boolean;
  }): Effect.Effect<DiagnosticCheck> => {
    if (input.enabled === false) {
      return Effect.succeed({
        ok: true,
        message: `${input.name} is disabled`,
        details: { enabled: false },
      });
    }
    if (!input.url) {
      return Effect.succeed({
        ok: false,
        message: `${input.name} URL is missing`,
      });
    }
    const { url } = input;
    return reportFailure(
      Effect.gen(function* () {
        const response = yield* fetchWithTimeout(() => url, {
          timeoutMs: 5_000,
        });
        return response.ok
          ? { ok: true, message: `${input.name} is reachable` }
          : {
              ok: false,
              message: `${input.name} returned ${response.status}`,
            };
      }),
    );
  };

  const checkSleepingService = (input: {
    name: string;
    url: string | null;
    deep: boolean;
    enabled?: boolean;
  }): Effect.Effect<DiagnosticCheck> => {
    if (
      input.enabled === false ||
      input.deep ||
      !settings.sleepsWhenIdle ||
      !input.url
    ) {
      return checkHttpService(input);
    }
    return Effect.succeed({
      ok: true,
      message: `${input.name} sleeps when idle and wakes on demand; not probed`,
      details: { sleepsWhenIdle: true },
    });
  };

  // The deep check (`/health`) also asks Memex Auth to reach its database,
  // which loads Better Auth. Readiness uses the liveness route.
  const checkAuth = (deep: boolean): Effect.Effect<DiagnosticCheck> => {
    return reportFailure(
      Effect.gen(function* () {
        const authUrl = params.config.upstreams.auth;
        const apiKey = settings.authKey;
        if (!authUrl || !apiKey) {
          return {
            ok: false,
            message: "Memex Auth environment is missing",
          };
        }
        const response = yield* fetchWithTimeout(
          () =>
            new URL(
              deep ? "/api/v1/auth/health" : "/api/v1/auth/healthz",
              authUrl,
            ),
          { headers: { "x-memex-key": apiKey }, timeoutMs: 5_000 },
        );
        if (!response.ok) {
          return {
            ok: false,
            message: `Memex Auth health returned ${response.status}`,
          };
        }
        const health = yield* readBody<{
          status?: string;
          authority?: string;
          mode?: string;
        }>(response);
        if (
          health?.status !== "ok" ||
          health?.authority !== "better-auth" ||
          health?.mode !== "serve"
        ) {
          return {
            ok: false,
            message: `Unexpected Memex Auth health state (${health?.authority ?? "unknown"}/${health?.mode ?? "unknown"})`,
          };
        }
        return {
          ok: true,
          message: deep
            ? "Memex Better Auth is reachable and serving"
            : "Memex Better Auth is reachable",
        };
      }),
    );
  };

  const checkStorage = (): Effect.Effect<DiagnosticCheck> => {
    return reportFailure(
      Effect.gen(function* () {
        const { data, error } = yield* Effect.tryPromise({
          try: () =>
            createObjectStorageService({ logger: params.logger }).listBuckets(),
          catch: (listError) => listError,
        });
        if (error) return yield* Effect.fail(error);
        const names = new Set((data ?? []).map((bucket) => bucket.name));
        const required = ["images", "media", "pdf-assets", "content-bodies"];
        const missing = required.filter((name) => !names.has(name));
        return missing.length === 0
          ? {
              ok: true,
              message: "Required storage buckets exist",
              details: { buckets: required },
            }
          : {
              ok: false,
              message: `Missing storage buckets: ${missing.join(", ")}`,
              details: { missing },
            };
      }),
    );
  };

  const checkMigrations = (): Effect.Effect<DiagnosticCheck> => {
    return reportFailure(
      Effect.gen(function* () {
        const status = yield* readJsonFile(
          path.join(params.config.stateRoot, "migration-status.json"),
        );
        if (!status) {
          return {
            ok: false,
            message: "Migration completion marker is missing",
          };
        }
        return {
          ok: true,
          message: "Database migrations completed",
          details: status as Record<string, unknown>,
        };
      }),
    );
  };

  const checkDisk = (): Effect.Effect<DiagnosticCheck> => {
    return reportFailure(
      Effect.gen(function* () {
        const result = yield* Effect.tryPromise({
          try: () => statfs(params.config.stateRoot),
          catch: (error) => error,
        });
        const freeBytes = result.bavail * result.bsize;
        return {
          ok: freeBytes >= 1024 * 1024 * 1024,
          message:
            freeBytes >= 1024 * 1024 * 1024
              ? "State volume has at least 1 GiB free"
              : "State volume has less than 1 GiB free",
          details: { freeBytes },
        };
      }),
    );
  };

  const checkFunctionsService = (input: {
    name: string;
    url: string | null;
    expectedTier?: "always-on" | "serverless";
    timeoutMs?: number;
  }): Effect.Effect<DiagnosticCheck> => {
    if (!input.url) {
      return Effect.succeed({
        ok: false,
        message: `${input.name} URL is missing`,
      });
    }
    const { url } = input;
    return reportFailure(
      Effect.gen(function* () {
        const response = yield* fetchWithTimeout(() => new URL("/ping", url), {
          timeoutMs: input.timeoutMs ?? 5_000,
        });
        if (!response.ok) {
          return {
            ok: false,
            message: `${input.name} returned ${response.status}`,
          };
        }
        const payload = yield* readBody<{
          tier?: unknown;
          functions?: unknown;
          snapshot?: unknown;
        }>(response);
        if (input.expectedTier && payload?.tier !== input.expectedTier) {
          return {
            ok: false,
            message: `${input.name} reported unexpected tier (${String(payload?.tier ?? "unknown")}, expected ${input.expectedTier})`,
            details: {
              expectedTier: input.expectedTier,
              actualTier: payload?.tier ?? null,
            },
          };
        }
        if (
          payload !== null &&
          typeof payload.functions === "number" &&
          payload.functions <= 0
        ) {
          return {
            ok: false,
            message: `${input.name} has no loaded functions`,
            details: {
              tier: payload.tier ?? null,
              functions: payload.functions,
            },
          };
        }
        return {
          ok: true,
          message: `${input.name} is reachable`,
          ...(payload && typeof payload.tier === "string"
            ? {
                details: {
                  tier: payload.tier,
                  functions:
                    typeof payload.functions === "number"
                      ? payload.functions
                      : null,
                  snapshot:
                    typeof payload.snapshot === "string"
                      ? payload.snapshot
                      : null,
                },
              }
            : {}),
        };
      }),
    );
  };

  // `deep` probes every service, waking sleeping ones, and checks the auth
  // database. Admin status and diagnostics use it; readiness does not.
  const collect = (deep: boolean) =>
    Effect.gen(function* () {
      const hasSplitFunctions = Boolean(
        params.config.upstreams.alwaysOnFunctions ||
        params.config.upstreams.serverlessFunctions,
      );
      const legacyFunctionsUrl = hasSplitFunctions
        ? null
        : (params.config.upstreams.functions ?? null);
      const [
        auth,
        storage,
        migrations,
        disk,
        functionsAlwaysOn,
        functionsServerless,
        functions,
        backgroundWorkers,
        providerRuntime,
        transcription,
        update,
        operations,
      ] = yield* Effect.all(
        [
          checkAuth(deep),
          checkStorage(),
          checkMigrations(),
          checkDisk(),
          hasSplitFunctions
            ? checkFunctionsService({
                name: "Functions (always-on)",
                url: params.config.upstreams.alwaysOnFunctions ?? null,
                expectedTier: "always-on",
                timeoutMs: 5_000,
              })
            : Effect.succeed(null),
          hasSplitFunctions
            ? checkFunctionsService({
                name: "Functions (serverless)",
                url: params.config.upstreams.serverlessFunctions ?? null,
                expectedTier: "serverless",
                timeoutMs: 15_000,
              })
            : Effect.succeed(null),
          legacyFunctionsUrl
            ? checkFunctionsService({
                name: "Functions runtime",
                url: legacyFunctionsUrl,
                timeoutMs: 5_000,
              })
            : Effect.succeed(null),
          checkSleepingService({
            name: "Background workers",
            enabled: settings.workersEnabled,
            deep,
            url: settings.workersUrl
              ? new URL("/ping", settings.workersUrl).toString()
              : null,
          }),
          checkSleepingService({
            name: "Provider runtime",
            enabled: params.config.discovery.capabilities.providerRuntime,
            deep,
            url: settings.providerRuntimeUrl
              ? new URL("/health", settings.providerRuntimeUrl).toString()
              : null,
          }),
          checkHttpService({
            name: "Transcription runtime",
            enabled:
              params.config.discovery.capabilities.mediaTranscription === true,
            url: settings.transcriptionUrl
              ? new URL("/ping", settings.transcriptionUrl).toString()
              : null,
          }),
          params.releaseRuntime.current(),
          readOperations(params.config.stateRoot, reportUnreadable),
        ],
        { concurrency: "unbounded" },
      );
      const checks: Record<string, DiagnosticCheck> = {
        auth,
        storage,
        migrations,
        disk,
        ...(functionsAlwaysOn ? { functionsAlwaysOn } : {}),
        ...(functionsServerless ? { functionsServerless } : {}),
        ...(functions ? { functions } : {}),
        backgroundWorkers,
        providerRuntime,
        transcription,
      };
      const ready = Object.values(checks).every((check) => check.ok);
      const warnings: Record<string, DiagnosticCheck> =
        operations.unreadable.length > 0
          ? {
              operations: {
                ok: false,
                message: `Memex cannot read these operation files: ${operations.unreadable.join(", ")}`,
              },
            }
          : {};

      return {
        generatedAt: new Date().toISOString(),
        ready,
        instance: {
          instanceId: params.config.discovery.instanceId,
          displayName: params.config.discovery.displayName,
          publicOrigin: params.config.discovery.publicOrigin,
          serverVersion: params.config.discovery.serverVersion,
          protocolVersion: params.config.discovery.protocolVersion,
          schemaVersion: params.config.schemaVersion,
        },
        runtime: {
          nodeVersion: process.version,
          platform: process.platform,
          architecture: process.arch,
          uptimeSeconds: Math.round(process.uptime()),
          memory: process.memoryUsage(),
          storageMode: settings.storageMode,
        },
        checks,
        warnings,
        update: update.state,
        operations,
        capabilities: params.config.discovery.capabilities,
      };
    });

  return {
    snapshot: () =>
      Effect.map(collect(true), ({ warnings, ...status }) => ({
        ...status,
        checks: { ...status.checks, ...warnings },
      })),
    publicReadiness() {
      return Effect.map(collect(false), (status) => ({
        ready: status.ready,
        instanceId: status.instance.instanceId,
        checks: Object.fromEntries(
          Object.entries(status.checks).map(([key, value]) => [key, value.ok]),
        ),
      }));
    },
  };
}

export type DiagnosticsRuntime = ReturnType<typeof createDiagnosticsRuntime>;
