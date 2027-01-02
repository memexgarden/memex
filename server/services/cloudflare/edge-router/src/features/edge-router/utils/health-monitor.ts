import { Effect, Result } from "effect";
import {
  HEALTH_PROBE_TIMEOUT_MS,
  type EdgeRouterLoggerInterface,
  type HealthMonitorHttpServiceInterface,
} from "../types";
import { attempt } from "./attempt";

export interface HealthMonitorEnv {
  AUTH_ORIGIN: string;
  REST_ORIGIN: string;
  ALWAYS_ON_FUNCTIONS_ORIGIN: string;
  STORAGE_ORIGIN: string;
  REALTIME_ORIGIN: string;
  MEMEX_PUBLISHABLE_KEY: string;
  PUBLIC_HOST?: string;
  MEMEX_PUBLIC_ORIGIN?: string;
  PUBLIC_ORIGIN?: string;
  HEALTH_ALERT_WEBHOOK_URL?: string;
}

type CoreServiceName =
  "auth" | "rest" | "functionsAlwaysOn" | "storage" | "realtime";

interface CoreServiceHealthResult {
  service: CoreServiceName;
  ok: boolean;
  status: number | null;
  latencyMs: number;
  error?: string;
}

interface CoreServicesHealthReport {
  ok: boolean;
  checkedAt: string;
  services: Record<CoreServiceName, CoreServiceHealthResult>;
}

interface ServiceProbeConfig {
  service: CoreServiceName;
  origin: string;
  path: string;
  headers?: Record<string, string>;
  isHealthyStatus: (status: number) => boolean;
}

// The gateway refuses its own root and keeps the root of the REST API for the
// service role. This read is open to signed-out users and reaches the database.
const REST_PROBE_PATH =
  "/api/v1/rest/rpc/is_memex_handle_available?p_handle=health-check";

const normalizeOrigin = (origin: string): string => origin.replace(/\/$/, "");

const isSuccessStatus = (status: number): boolean =>
  status >= 200 && status < 300;

const isTimeoutError = (error: unknown): boolean => {
  if (typeof error === "object" && error !== null && "name" in error) {
    return error.name === "TimeoutError" || error.name === "AbortError";
  }
  return false;
};

const resolveAlertHost = (env: HealthMonitorEnv): string => {
  const origin = env.MEMEX_PUBLIC_ORIGIN || env.PUBLIC_ORIGIN;
  if (origin) {
    try {
      return new URL(origin).host;
    } catch {
      // Fall through to PUBLIC_HOST
    }
  }
  return env.PUBLIC_HOST || "memex-edge-router";
};

const parseHttpsWebhookUrl = (
  rawUrl: string | undefined,
  logger: EdgeRouterLoggerInterface,
): string | null => {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      logger.error("edge_router.health_alert_webhook_invalid_protocol", {
        message:
          "HEALTH_ALERT_WEBHOOK_URL must use https://; skipping alert delivery",
      });
      return null;
    }
    return parsed.toString();
  } catch {
    logger.error("edge_router.health_alert_webhook_invalid_url", {
      message:
        "HEALTH_ALERT_WEBHOOK_URL is not a valid URL; skipping alert delivery",
    });
    return null;
  }
};

const probeService = (
  config: ServiceProbeConfig,
  http: HealthMonitorHttpServiceInterface,
): Effect.Effect<CoreServiceHealthResult> =>
  Effect.gen(function* () {
    const trimmedOrigin = config.origin?.trim();
    if (!trimmedOrigin) {
      return {
        service: config.service,
        ok: false,
        status: null,
        latencyMs: 0,
        error: "Origin not configured",
      };
    }

    const startedAt = Date.now();
    const probeUrl = `${normalizeOrigin(trimmedOrigin)}${config.path}`;
    const probed = yield* Effect.result(http.probe(probeUrl, config.headers));
    const latencyMs = Date.now() - startedAt;

    if (Result.isFailure(probed)) {
      const error = probed.failure;
      return {
        service: config.service,
        ok: false,
        status: null,
        latencyMs,
        error: isTimeoutError(error)
          ? `Timed out after ${HEALTH_PROBE_TIMEOUT_MS}ms`
          : error instanceof Error
            ? error.message
            : String(error),
      };
    }

    const response = probed.success;
    // Only the status counts, so a body that cannot be cancelled is no failure.
    yield* Effect.ignore(attempt(() => response.body?.cancel()));

    if (config.isHealthyStatus(response.status)) {
      return {
        service: config.service,
        ok: true,
        status: response.status,
        latencyMs,
      };
    }

    return {
      service: config.service,
      ok: false,
      status: response.status,
      latencyMs,
      error: `Unexpected HTTP ${response.status}`,
    };
  });

const sendHealthAlertWebhook = (input: {
  webhookUrl: string;
  host: string;
  report: CoreServicesHealthReport;
  failingServices: CoreServiceHealthResult[];
  http: HealthMonitorHttpServiceInterface;
  logger: EdgeRouterLoggerInterface;
}): Effect.Effect<void> => {
  const { webhookUrl, host, report, failingServices, http, logger } = input;
  const failureSummary = failingServices
    .map((result) => {
      const detail =
        result.status !== null
          ? `HTTP ${result.status}`
          : result.error || "unreachable";
      return `${result.service} (${detail}, ${result.latencyMs}ms)`;
    })
    .join(", ");

  const summaryText = `[Memex Health Alert] ${host}: ${failingServices.length} core service(s) unhealthy — ${failureSummary}`;

  const payload = {
    text: summaryText,
    content: summaryText,
    ok: false,
    checkedAt: report.checkedAt,
    host,
    failingServices,
    services: report.services,
  };

  return Effect.gen(function* () {
    const response = yield* http.sendAlert({
      url: webhookUrl,
      body: JSON.stringify(payload),
    });
    yield* Effect.ignore(attempt(() => response.body?.cancel()));
    if (!response.ok) {
      logger.error("edge_router.health_alert_webhook_http_error", {
        status: response.status,
      });
    }
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        logger.error("edge_router.health_alert_webhook_failed", {
          errorName: error instanceof Error ? error.name : "UnknownError",
          timedOut: isTimeoutError(error),
        }),
      ),
    ),
  );
};

export const checkCoreServicesHealth = Effect.fnUntraced(function* (
  env: HealthMonitorEnv,
  http: HealthMonitorHttpServiceInterface,
  logger: EdgeRouterLoggerInterface,
) {
  const checkedAt = new Date().toISOString();
  const probes: ServiceProbeConfig[] = [
    {
      service: "auth",
      origin: env.AUTH_ORIGIN,
      path: "/api/v1/auth/health",
      isHealthyStatus: isSuccessStatus,
    },
    {
      service: "rest",
      origin: env.REST_ORIGIN,
      path: REST_PROBE_PATH,
      headers: { "x-memex-key": env.MEMEX_PUBLISHABLE_KEY },
      isHealthyStatus: isSuccessStatus,
    },
    {
      service: "functionsAlwaysOn",
      origin: env.ALWAYS_ON_FUNCTIONS_ORIGIN,
      path: "/ping",
      isHealthyStatus: isSuccessStatus,
    },
    {
      service: "storage",
      origin: env.STORAGE_ORIGIN,
      path: "/healthz",
      isHealthyStatus: isSuccessStatus,
    },
    {
      service: "realtime",
      origin: env.REALTIME_ORIGIN,
      path: "/healthz",
      isHealthyStatus: isSuccessStatus,
    },
  ];

  const results = yield* Effect.all(
    probes.map((probe) => probeService(probe, http)),
    { concurrency: "unbounded" },
  );
  const services = Object.fromEntries(
    results.map((result) => [result.service, result]),
  ) as Record<CoreServiceName, CoreServiceHealthResult>;

  const failingServices = results.filter((result) => !result.ok);
  const report: CoreServicesHealthReport = {
    ok: failingServices.length === 0,
    checkedAt,
    services,
  };

  if (!report.ok) {
    const host = resolveAlertHost(env);
    logger.error("edge_router.core_services_health_unhealthy", {
      checkedAt,
      host,
      failingServices,
      services,
    });

    const webhookUrl = parseHttpsWebhookUrl(
      env.HEALTH_ALERT_WEBHOOK_URL,
      logger,
    );
    if (webhookUrl) {
      yield* sendHealthAlertWebhook({
        webhookUrl,
        host,
        report,
        failingServices,
        http,
        logger,
      });
    }
  }

  return report;
});
