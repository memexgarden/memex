import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bucket,
  defineRailway,
  empty,
  project,
  ref,
  service,
  type BucketRegion,
  type ServiceConfigInput,
  volume,
} from "railway/iac";
import {
  parseEnvironment,
  readOptionalTextFile,
  requireRailpackSource,
  withoutSingleHostValues,
} from "./environment.mjs";
import {
  buildNativeDeploymentPlan,
  type DeploymentPlan,
} from "./native-deployment-plan.ts";
import { LAUNCHER_CACHE_DIR, railpackServiceSpecs } from "./railpack-specs.mjs";

export const DEFAULT_RAILWAY_REGION = "europe-west4-drams3a";
export const DEFAULT_RAILWAY_BUCKET_REGION: BucketRegion = "ams";
const DEFAULT_VOLUME_SIZE_MB = 50000;
const VALID_BUCKET_REGIONS = new Set<BucketRegion>([
  "sjc",
  "iad",
  "ams",
  "sin",
]);

type EnvPassThroughSpec = {
  keys?: readonly string[];
  prefixes?: readonly string[];
  excludeKeys?: ReadonlySet<string>;
  excludePrefixes?: readonly string[];
};

const runtimeEnvironmentKeys = [
  "MEMEX_ADMIN_EMAILS",
  "MEMEX_AI_CHAT_ENABLED",
  "MEMEX_COMPATIBILITY_RECORD_ID",
  "MEMEX_CORS_ALLOWED_ORIGINS",
  "MEMEX_EMAIL_AUTH_ENABLED",
  "MEMEX_EXTENSION_IDS",
  "MEMEX_INSTANCE_ID",
  "MEMEX_INSTANCE_NAME",
  "MEMEX_MAX_REQUEST_BODY_BYTES",
  "MEMEX_MEDIA_TRANSCRIPTION_ENABLED",
  "MEMEX_MIN_EXTENSION_VERSION",
  "MEMEX_OAUTH_PROVIDERS",
  "MEMEX_RECOMMENDED_EXTENSION_VERSION",
  "MEMEX_RELEASE_CHANNEL",
  "MEMEX_RELEASE_KEY_ID",
  "MEMEX_RELEASE_MANIFEST_URL",
  "MEMEX_SCHEMA_VERSION",
  "MEMEX_SERVER_VERSION",
  "MEMEX_SOCIAL_PROVIDER_MODE",
  "MEMEX_SOCIAL_PROVIDER_OPERATIONS",
  "MEMEX_SOCIAL_PROVIDER_TIMEOUT_MS",
  "MEMEX_SOCIAL_RAPIDAPI_HOST",
  "MEMEX_UPDATE_HELP_URL",
  "MEMEX_USAGE_DATA_ENABLED",
  "MEMEX_WEB_APP_ORIGIN",
] as const;

export const ENV_PASSTHROUGH_GROUPS = {
  aiProviders: [
    "OPENROUTER_API_KEY",
    "OPEN_ROUTER_API_KEY",
    "OPENROUTER_CHAT_URL",
    "OPENROUTER_HTTP_REFERER",
    "OPENROUTER_X_TITLE",
    "OPENROUTER_KEY_ENCRYPTION_KEY",
    "OPEN_ROUTER_REQUEST_TIMEOUT_MS",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GROQ_API_KEY",
    "XAI_API_KEY",
    "XAI_SPEECH_TO_TEXT_REQUEST_TIMEOUT_MS",
    "XAI_FILE_STT_AUDIO_EXTRACTION_TIMEOUT_MS",
    "XAI_FILE_STT_FETCH_TIMEOUT_MS",
    "XAI_FILE_STT_MAX_ATTEMPTS",
    "DEEPINFRA_API_KEY",
    "ELEVENLABS_API_KEY",
    "ELEVENLABS_STT_FETCH_TIMEOUT_MS",
    "ASSEMBLY_AI_API_KEY",
    "TYPESAFE_API_KEY",
    "TYPESAFE_MODEL",
    "TYPESAFE_REQUEST_TIMEOUT_MS",
    "SUPERMEMORY_API_KEY",
  ],
  qdrantClient: [
    "QDRANT_URL",
    "QDRANT_API_KEY",
    "QDRANT_READ_API_KEY",
    "QDRANT_COLLECTION",
    "QDRANT_PRIVATE_HTTP_HOST",
    "QDRANT_DIRECT_USER_SCOPE_ENABLED",
  ],
  qdrantWorker: [
    "QDRANT_SYNC_ENABLED",
    "QDRANT_SYNC_BATCH_SIZE",
    "QDRANT_SYNC_CONCURRENCY",
    "QDRANT_SNAPSHOTS_ENABLED",
    "QDRANT_SNAPSHOT_INTERVAL_MS",
    "QDRANT_SNAPSHOT_RETENTION",
  ],
  searchTuning: [
    "SEARCH_FTS_LENGTH_NORMALIZATION",
    "SEARCH_FTS_PARENT_AGGREGATION",
    "SEARCH_FTS_REMAINDER_DISCOUNT",
    "SEARCH_LIGHTWEIGHT_RANKING_MODE",
    "SEARCH_PARENT_CHILD_GROUPING_MODE",
    "SEARCH_PG_POOL_MAX",
    "SEARCH_QUERY_REWRITE_MODEL",
    "SEARCH_RERANK_PROVIDER",
    "SEARCH_REWRITE_CACHE_ENABLED",
    "SEARCH_REWRITE_DECISION_MODE",
    "SEARCH_SEMANTIC_ANCHOR_ELIGIBILITY_MODE",
    "SEARCH_SESSION_CACHE_MAX_MB",
    "SEARCH_TIMING_LOGS",
    "PGRST_DB_MAX_ROWS",
  ],
  observability: [
    "SENTRY_DSN",
    "SENTRY_ENVIRONMENT",
    "SENTRY_RELEASE",
    "SENTRY_TRACES_SAMPLE_RATE",
    "POSTHOG_API_KEY",
    "POSTHOG_HOST",
    "APP_ENV",
  ],
  billing: [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_PRICE_IDS",
    "STRIPE_ONBOARDING_OFFER_COUPON_ID_DEV",
    "STRIPE_ONBOARDING_OFFER_COUPON_ID_PROD",
    "REVENUECAT_SECRET_API_KEY",
    "REVENUECAT_WEBHOOK_AUTH_TOKEN",
    "REVENUECAT_ALLOW_SANDBOX_PURCHASES",
  ],
  email: [
    "RESEND_API_KEY",
    "RESEND_FROM_EMAIL",
    "SMTP_HOST",
    "SMTP_PORT",
    "SMTP_USER",
    "SMTP_PASS",
    "SMTP_ADMIN_EMAIL",
    "SMTP_SENDER_NAME",
    "EMAIL_FROM",
  ],
  socialAndScraping: [
    "FIRECRAWL_API_KEY",
    "FIRECRAWL_API_BASE_URL",
    "FIRECRAWL_SCRAPE_CONCURRENCY",
    "SOCIALCRAWL_API_KEY",
    "SOCIALCRAWL_BASE_URL",
    "RAPIDAPI_KEY",
    "GOOGLE_BOOKS_API_KEY",
    "X_API_BEARER_TOKEN",
    "X_API_SECRET_TOKEN",
    "X_BEARER_TOKEN",
    "X_OAUTH_CLIENT_ID",
    "X_OAUTH_CLIENT_SECRET",
    "X_SYNC_WEBHOOK_ID",
    "TWITTER_BEARER_TOKEN",
    "TWITTER_REQUEST_TIMEOUT_MS",
    "TWITTER_BOT_ACCESS_TOKEN",
    "TWITTER_BOT_ACCESS_TOKEN_SECRET",
    "TWITTER_BOT_API_BASE_URL",
    "TWITTER_BOT_API_KEY",
    "TWITTER_BOT_API_KEY_SECRET",
    "TWITTER_BOT_BEARER_TOKEN",
    "TWITTER_BOT_DEBUG_WEBHOOK",
    "TWITTER_BOT_DISPLAY_NAME",
    "TWITTER_BOT_DRY_RUN",
    "TWITTER_BOT_HANDLE",
    "TWITTER_BOT_PROCESSING_STALE_MS",
    "TWITTER_BOT_REQUEST_TIMEOUT_MS",
    "TWITTER_BOT_USER_ID",
    "TWITTER_BOT_WEBHOOK_SECRET",
  ],
  webhooksAndIntegrations: [
    "RAILWAY_WEBHOOK_SECRET",
    "OUTRANK_WEBHOOK_KEY",
    "CLOUDFLARE_DEPLOY_HOOK",
    "FEATUREBASE_API_KEY",
    "FEATUREBASE_JWT_SECRET",
    "AIRTABLE_API_KEY",
    "AIRTABLE_BASE_ID",
    "AIRTABLE_TABLE_ID",
  ],
  oauthAndDemo: [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "LANDING_DEMO_PASSWORD",
    "LANDING_DEMO_ALLOWED_SLUGS",
    "LANDING_DEMO_ENABLE_LOCAL_FALLBACK",
  ],
  migrations: [
    "MIGRATION_WORKER_TOKEN",
    "V1_FIREBASE_API_KEY",
    "V1_FIREBASE_PROJECT_ID",
    "V1_FIREBASE_SERVICE_ACCOUNT_JSON",
    "FIREBASE_PROJECT_ID",
    "FIREBASE_CLIENT_EMAIL",
    "FIREBASE_PRIVATE_KEY",
    "FIREBASE_SERVICE_ACCOUNT_JSON",
    "FIREBASE_STORAGE_BUCKET",
    "GCP_PROJECT_ID",
    "GCP_CLIENT_EMAIL",
    "GCP_PRIVATE_KEY",
  ],
  internalRuntime: [
    "PROVIDER_RUNTIME_INTERNAL_TOKEN",
    "PROVIDER_RUNTIME_URL",
    "AGENT_RUNTIME_INTERNAL_TOKEN",
    "AGENT_SERVICE_TOKEN",
    "AI_ACTION_SIGNING_KEY",
    "ALWAYS_ON_FUNCTIONS_ORIGIN",
    "SERVERLESS_FUNCTIONS_ORIGIN",
    "AUTO_TAGGING_BACKFILL_WORKER_URL",
    "PDF_INGESTION_WORKER_URL",
    "SAVE_CONTENT_BULK_IMPORT_WORKER_URL",
    "MEDIA_TRANSCRIPTION_WORKER_URL",
    "IMAGE_CONVERSION_SERVICE_URL",
    "MEDIA_IMAGE_CONVERSION_SERVICE_URL",
    "MEMEX_FUNCTIONS_API_KEY",
    "MEMEX_PUBLISHABLE_KEYS",
    "MEMEX_SECRET_KEYS",
  ],
  workerTuning: [
    "ENABLED_BACKGROUND_RUNNERS",
    "BACKGROUND_WORKERS_URL",
    "MEMEX_PDF_RENDERER_ENTRY_PATH",
    "SAVE_CONTENT_ENTITY_FUNCTION_URL",
    "MEDIA_TRANSCRIPTION_ENABLE_TEST_MODE",
    "MEDIA_TRANSCRIPTION_CONCURRENCY",
    "HLS_VERY_LONG_FORM_DURATION_THRESHOLD_MS",
    "HLS_VERY_LONG_FORM_PIPELINE_CONCURRENCY",
    "HLS_CHUNK_REMUX_MAX_CONCURRENCY",
    "HLS_LONG_FORM_UPLOAD_CONCURRENCY",
    "HLS_ENABLE_SILENCE_ANALYSIS_MAX_DURATION_MS",
    "HLS_LONG_FORM_DURATION_THRESHOLD_MS",
    "HLS_LONG_TARGET_CHUNK_DURATION_MS",
    "HLS_SINGLE_PASS_REMUX_TIMEOUT_MS",
    "IMAGE_CONVERSION_MAX_INPUT_BYTES",
    "IMAGE_CONVERSION_TIMEOUT_MS",
    "REMOTE_IMAGE_CONVERSION_DEFAULT_MAX_DIMENSION",
    "PDF_AUTO_TAG_TRIGGER_TIMEOUT_MS",
    "PDF_INDEX_TRIGGER_TIMEOUT_MS",
    "PDF_INGESTION_PAGE_CLAIM_BATCH_SIZE",
    "PDF_INGESTION_PAGE_MAX_ATTEMPTS",
    "PDF_INGESTION_RUNNER_CLAIM_BATCH_SIZE",
    "PDF_SOURCE_FETCH_TIMEOUT_MS",
    "PDF_SOURCE_STORAGE_BUCKET",
    "AUTO_TAGGING_BACKFILL_CONCURRENCY",
    "NAMED_ENTITY_EXTRACTION_BATCH_CONCURRENCY",
    "NAMED_ENTITY_EXTRACTION_JOB_LIMIT",
    "SAVE_CONTENT_BULK_IMPORT_CONCURRENCY",
  ],
  auth: [
    "MEMEX_AUTH_MODE",
    "MEMEX_AUTH_REDIRECT_URLS",
    "BETTER_AUTH_SECRET",
    "MEMEX_AUTH_GATEWAY_SECRET",
    "MEMEX_DATABASE_SSL",
    "MEMEX_CORS_ALLOWED_ORIGINS",
    "MEMEX_EXTENSION_IDS",
    "PROVIDER_RUNTIME_URL",
    "PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_ID",
    "PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_SECRET",
    "PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_ID",
    "PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_SECRET",
    "PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_ID",
    "PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_SECRET",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_SECRET",
    "GITHUB_CLIENT_ID",
    "GITHUB_CLIENT_SECRET",
    "GITHUB_SECRET",
    "APPLE_CLIENT_ID",
    "APPLE_CLIENT_SECRET",
    "APPLE_SECRET",
    "TWITTER_CLIENT_ID",
    "TWITTER_CLIENT_SECRET",
    "TWITTER_SECRET",
    "FACEBOOK_CLIENT_ID",
    "FACEBOOK_CLIENT_SECRET",
    "FACEBOOK_SECRET",
  ],
  serverGateway: [
    "MEMEX_PAIRING_TTL_SECONDS",
    "MEMEX_STORAGE_WRITES_PAUSED",
    "MEMEX_STORAGE_GATEWAY_SECRET",
    "STORAGE_GATEWAY_SECRET",
    "MEMEX_AUTH_GATEWAY_SECRET",
    "IMAGE_BUCKET",
    "REST_ORIGIN",
    "STORAGE_ORIGIN",
    "REALTIME_ORIGIN",
    "FUNCTIONS_ORIGIN",
    "ALWAYS_ON_FUNCTIONS_ORIGIN",
    "SERVERLESS_FUNCTIONS_ORIGIN",
    "PROVIDER_RUNTIME_ORIGIN",
    "TRANSCRIPTION_ORIGIN",
    "HUGGING_FACE_ORIGIN",
    "MEMEX_MODEL_ORIGIN",
  ],
  storageGateway: [
    "MEMEX_STORAGE_GATEWAY_SECRET",
    "STORAGE_GATEWAY_SECRET",
    "MEMEX_AUTH_GATEWAY_SECRET",
    "MEMEX_PUBLISHABLE_KEY",
    "MEMEX_SECRET_KEY",
  ],
} as const;

const FUNCTIONS_ENV_PASS_THROUGH: EnvPassThroughSpec = {
  keys: [
    ...ENV_PASSTHROUGH_GROUPS.aiProviders,
    ...ENV_PASSTHROUGH_GROUPS.qdrantClient,
    ...ENV_PASSTHROUGH_GROUPS.searchTuning,
    "CONTENT_EMBEDDING_CONCURRENCY",
    ...ENV_PASSTHROUGH_GROUPS.observability,
    ...ENV_PASSTHROUGH_GROUPS.billing,
    ...ENV_PASSTHROUGH_GROUPS.email,
    ...ENV_PASSTHROUGH_GROUPS.socialAndScraping,
    ...ENV_PASSTHROUGH_GROUPS.webhooksAndIntegrations,
    ...ENV_PASSTHROUGH_GROUPS.oauthAndDemo,
    ...ENV_PASSTHROUGH_GROUPS.migrations,
    ...ENV_PASSTHROUGH_GROUPS.internalRuntime,
  ],
  prefixes: [
    "QDRANT_",
    "SENTRY_",
    "POSTHOG_",
    "STRIPE_",
    "REVENUECAT_",
    "RESEND_",
    "SMTP_",
    "EMAIL_",
    "FIRECRAWL_",
    "EXA_",
    "TAVILY_",
    "JINA_",
    "APIFY_",
    "REDDIT_",
    "YOUTUBE_",
    "TWITTER_",
    "SOCIALCRAWL_",
    "MEMEX_SOCIAL_",
    "SEARCH_",
    "X_API_",
    "X_OAUTH_",
    "X_SYNC_",
    "FIREBASE_",
    "V1_FIREBASE_",
    "GCP_",
  ],
  excludePrefixes: ["QDRANT__", "QDRANT_SYNC_", "QDRANT_SNAPSHOT"],
};

const WORKERS_ENV_PASS_THROUGH: EnvPassThroughSpec = {
  keys: [
    ...ENV_PASSTHROUGH_GROUPS.aiProviders,
    ...ENV_PASSTHROUGH_GROUPS.qdrantClient,
    ...ENV_PASSTHROUGH_GROUPS.qdrantWorker,
    ...ENV_PASSTHROUGH_GROUPS.searchTuning,
    ...ENV_PASSTHROUGH_GROUPS.observability,
    ...ENV_PASSTHROUGH_GROUPS.socialAndScraping,
    ...ENV_PASSTHROUGH_GROUPS.oauthAndDemo,
    ...ENV_PASSTHROUGH_GROUPS.migrations,
    ...ENV_PASSTHROUGH_GROUPS.internalRuntime,
    ...ENV_PASSTHROUGH_GROUPS.workerTuning,
  ],
  prefixes: [
    "QDRANT_",
    "SENTRY_",
    "POSTHOG_",
    "MEMEX_SOCIAL_",
    "SOCIALCRAWL_",
    "FIRECRAWL_",
    "EXA_",
    "TAVILY_",
    "JINA_",
    "APIFY_",
    "REDDIT_",
    "YOUTUBE_",
    "TWITTER_",
    "X_API_",
    "X_OAUTH_",
    "HLS_",
    "IMAGE_CONVERSION_",
    "REMOTE_IMAGE_CONVERSION_",
    "PDF_",
    "MEDIA_TRANSCRIPTION_",
    "AUTO_TAGGING_BACKFILL_",
    "NAMED_ENTITY_",
    "SAVE_CONTENT_BULK_IMPORT_",
    "USER_DATA_MIGRATION_",
    "SEARCH_",
    "FIREBASE_",
    "V1_FIREBASE_",
    "GCP_",
  ],
  excludePrefixes: ["QDRANT__"],
};

const AUTH_ENV_PASS_THROUGH: EnvPassThroughSpec = {
  keys: [
    ...ENV_PASSTHROUGH_GROUPS.auth,
    ...ENV_PASSTHROUGH_GROUPS.observability,
    ...ENV_PASSTHROUGH_GROUPS.email,
  ],
  prefixes: [
    "AUTH_EXTERNAL_",
    "GITHUB_",
    "APPLE_",
    "FACEBOOK_",
    "SENTRY_",
    "POSTHOG_",
    "RESEND_",
    "SMTP_",
    "EMAIL_",
  ],
};

const SERVER_ENV_PASS_THROUGH: EnvPassThroughSpec = {
  keys: [
    ...ENV_PASSTHROUGH_GROUPS.serverGateway,
    "RAPIDAPI_KEY",
    "X_API_BEARER_TOKEN",
    ...ENV_PASSTHROUGH_GROUPS.observability,
  ],
  prefixes: ["SENTRY_", "POSTHOG_", "MEMEX_SOCIAL_", "SOCIALCRAWL_"],
};

const STORAGE_GATEWAY_ENV_PASS_THROUGH: EnvPassThroughSpec = {
  keys: [
    ...ENV_PASSTHROUGH_GROUPS.storageGateway,
    ...ENV_PASSTHROUGH_GROUPS.observability,
  ],
  prefixes: ["SENTRY_", "POSTHOG_"],
};

const PROVIDER_RUNTIME_ENV_PASS_THROUGH: EnvPassThroughSpec = {
  keys: [...ENV_PASSTHROUGH_GROUPS.observability],
  prefixes: ["PROVIDER_RUNTIME_", "SENTRY_", "POSTHOG_"],
};

const functionServiceNames = new Set([
  "memex-functions",
  "functions-always-on",
  "functions-serverless",
]);

const gatewayOnlyMemexServices = new Set([
  "memex-auth",
  "memex-caddy",
  "memex-realtime-gateway",
  "memex-storage-gateway",
]);

const alwaysAwakeServices = new Set([
  "db",
  "rest",
  "memex-gateway",
  "realtime",
  "qdrant",
  "memex-caddy",
  "memex-core",
  "memex-server",
  "memex-auth",
  "memex-storage-gateway",
  "memex-realtime-gateway",
  "memex-workers",
  "memex-functions",
  "functions-always-on",
]);

const serverlessSleepServices = new Set(["functions-serverless"]);

const gracefulDrainServices = new Set([
  "memex-core",
  "memex-functions",
  "functions-always-on",
  "functions-serverless",
  "memex-provider-runtime",
]);

const extraEnvTargetServices = new Set([
  "memex-core",
  "memex-server",
  "memex-functions",
  "functions-always-on",
  "functions-serverless",
  "memex-workers",
  "memex-auth",
  "memex-provider-runtime",
]);

function sealed(value: string) {
  return { value, isSealed: true };
}

function shouldResolvePrivateHost(key: string): boolean {
  return (
    key.endsWith("_URL") || key.endsWith("_ORIGIN") || key.endsWith("_HOST")
  );
}

function parseExtraEnvKeys(raw: string): string[] {
  const keys = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const key of keys) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
      throw new Error(
        `MEMEX_RAILWAY_EXTRA_ENV_KEYS contains invalid environment variable name "${key}"`,
      );
    }
  }
  return [...new Set(keys)];
}

function applyPassThroughEnvironment(
  serviceEnvironment: NonNullable<ServiceConfigInput["env"]>,
  environment: Record<string, string>,
  spec: EnvPassThroughSpec,
  resolveServiceValue: (value: string) => string,
) {
  const isExcluded = (key: string) =>
    Boolean(
      spec.excludeKeys?.has(key) ||
      spec.excludePrefixes?.some((prefix) => key.startsWith(prefix)),
    );

  const setIfNonEmpty = (key: string) => {
    if (isExcluded(key)) return;
    const raw = environment[key];
    if (raw === undefined || raw === "") return;
    const resolved = shouldResolvePrivateHost(key)
      ? resolveServiceValue(raw)
      : raw;
    serviceEnvironment[key] = sealed(resolved);
  };

  for (const key of spec.keys ?? []) {
    setIfNonEmpty(key);
  }
  if (spec.prefixes?.length) {
    for (const key of Object.keys(environment)) {
      if (spec.prefixes.some((prefix) => key.startsWith(prefix))) {
        setIfNonEmpty(key);
      }
    }
  }
}

export function buildRailwayProject() {
  const railwayRoot = path.dirname(fileURLToPath(import.meta.url));
  const bundleRoot = path.resolve(
    process.env.MEMEX_RAILWAY_BUNDLE_DIR ?? path.join(railwayRoot, ".."),
  );
  const environmentPath = path.resolve(
    process.env.MEMEX_RAILWAY_ENV_FILE ?? path.join(bundleRoot, ".env"),
  );
  const explicitPlanPath = process.env.MEMEX_RAILWAY_PLAN_FILE?.trim();

  const releaseEnvPath = path.join(bundleRoot, "release.env");
  const environment: Record<string, string> = {
    ...(existsSync(releaseEnvPath)
      ? parseEnvironment(readFileSync(releaseEnvPath, "utf8"))
      : {}),
    ...withoutSingleHostValues(
      parseEnvironment(readFileSync(environmentPath, "utf8")),
    ),
  };
  const plan: DeploymentPlan =
    explicitPlanPath && existsSync(path.resolve(explicitPlanPath))
      ? (JSON.parse(
          readFileSync(path.resolve(explicitPlanPath), "utf8"),
        ) as DeploymentPlan)
      : buildNativeDeploymentPlan();
  // The distributed Railway directory sits beside server/. In a checkout
  // this file lives in client/touchpoints/self-hosting/railway instead.
  const requireLauncher = createRequire(import.meta.url);
  const loadLauncherModule = <T>(relPath: string): T =>
    requireLauncher(
      existsSync(path.join(bundleRoot, relPath))
        ? path.join(bundleRoot, relPath)
        : path.resolve(railwayRoot, "../../../..", relPath),
    ) as T;
  const { deriveInstanceCredentials, deriveObjectStorageCredentials } =
    loadLauncherModule<{
      deriveInstanceCredentials(env: Record<string, string>): {
        serviceSecrets: Record<string, string>;
      };
      deriveObjectStorageCredentials(
        jwtSecret: string,
        env: Record<string, string>,
      ): { accessKeyId: string; secretAccessKey: string };
    }>("server/launcher/instance-credentials.mjs");
  const { serviceAccess, withoutInstallationAccess } = loadLauncherModule<{
    serviceAccess(
      env: Record<string, string>,
      url: string,
      layout: { combined: boolean },
    ): Record<string, Record<string, string>>;
    withoutInstallationAccess(env: object): object;
  }>("server/launcher/service-access.mjs");

  if (!environment.MEMEX_AUTH_GATEWAY_SECRET && environment.JWT_SECRET) {
    environment.MEMEX_AUTH_GATEWAY_SECRET =
      deriveInstanceCredentials(
        environment,
      ).serviceSecrets.MEMEX_AUTH_GATEWAY_SECRET;
  }
  if (plan.schemaVersion !== 1) {
    throw new Error(`Unsupported Memex deployment plan ${plan.schemaVersion}`);
  }

  function environmentValue(name: string, seen = new Set<string>()): string {
    if (name in environment) return environment[name];
    if (seen.has(name)) {
      throw new Error(`Circular deployment variable default for ${name}`);
    }
    const variable = plan.variables[name];
    if (!variable || (!variable.defaultValue && variable.required)) {
      throw new Error(`Railway deployment is missing ${name}`);
    }
    seen.add(name);
    return variable.defaultValue.replaceAll(
      /\$\{([A-Z][A-Z0-9_]*)\}/g,
      (_match, referencedName: string) =>
        environmentValue(referencedName, seen),
    );
  }

  function optionalEnvironmentValue(name: string): string | undefined {
    if (name in environment) return environment[name] || undefined;
    if (!(name in plan.variables)) return undefined;
    const variable = plan.variables[name];
    if (!variable.defaultValue) return undefined;
    return environmentValue(name) || undefined;
  }

  function resolveTemplate(value: string): string {
    return value.replaceAll(
      /\{\{([A-Z][A-Z0-9_]*)\}\}/g,
      (_match, name: string) => environmentValue(name),
    );
  }

  const access = serviceAccess(
    environment,
    `postgresql://db.railway.internal:5432/${environmentValue("POSTGRES_DB")}`,
    { combined: Boolean(plan.services["memex-core"]) },
  );
  const runtimeNames: Record<string, string> = {
    "memex-core": "core",
    "memex-workers": "workers",
    "memex-provider-runtime": "provider-runtime",
    "memex-auth": "auth",
    "memex-storage-gateway": "storage-gateway",
    "memex-functions": "functions-always-on",
    "functions-always-on": "functions-always-on",
    "functions-serverless": "functions-serverless",
    "memex-gateway": "gateway",
    realtime: "realtime",
    rest: "rest",
  };
  if (plan.railway.migrationService !== "migrate" || !plan.services.migrate) {
    throw new Error("Use the Railway plan with a dedicated migration service");
  }
  const privateServiceNames = new Set(Object.keys(plan.services));
  function resolveServiceValue(value: string): string {
    let resolved = resolveTemplate(value);
    for (const serviceName of privateServiceNames) {
      const privateHost = `${serviceName}.railway.internal`;
      const escapedName = serviceName.replaceAll("-", "\\-");
      if (resolved === serviceName) {
        resolved = privateHost;
        continue;
      }
      resolved = resolved
        .replaceAll(
          new RegExp(`(https?:\\/\\/|@)${escapedName}(?=[:/?#]|$)`, "g"),
          `$1${privateHost}`,
        )
        .replaceAll(
          new RegExp(`\\b${escapedName}(?=:\\d+\\b)`, "g"),
          privateHost,
        );
    }
    return resolved;
  }

  const enabledProfiles = new Set(
    (environment.MEMEX_PROFILES ?? environment.COMPOSE_PROFILES ?? "")
      .split(",")
      .map((profile) => profile.trim())
      .filter(Boolean),
  );
  const railwayProfiles = new Set([
    "agents",
    "transcription",
    "qdrant",
    "object-storage",
  ]);
  for (const profile of enabledProfiles) {
    if (!railwayProfiles.has(profile)) {
      throw new Error(
        `Profile ${profile} is not supported by the Railway adapter`,
      );
    }
  }

  const railwayRegion =
    environment.MEMEX_RAILWAY_REGION?.trim() ||
    process.env.MEMEX_RAILWAY_REGION?.trim() ||
    DEFAULT_RAILWAY_REGION;
  const volumeRegion =
    environment.MEMEX_RAILWAY_VOLUME_REGION?.trim() ||
    process.env.MEMEX_RAILWAY_VOLUME_REGION?.trim() ||
    railwayRegion;
  const bucketRegionRaw = (environment.MEMEX_RAILWAY_BUCKET_REGION?.trim() ||
    process.env.MEMEX_RAILWAY_BUCKET_REGION?.trim() ||
    DEFAULT_RAILWAY_BUCKET_REGION) as BucketRegion;
  if (!VALID_BUCKET_REGIONS.has(bucketRegionRaw)) {
    throw new Error(
      `MEMEX_RAILWAY_BUCKET_REGION must be one of sjc, iad, ams, sin (got "${bucketRegionRaw}")`,
    );
  }
  const configuredVolumeSizeMB = Number(
    environment.MEMEX_RAILWAY_VOLUME_SIZE_MB?.trim() ||
      process.env.MEMEX_RAILWAY_VOLUME_SIZE_MB?.trim(),
  );
  const volumeSizeMB =
    Number.isInteger(configuredVolumeSizeMB) && configuredVolumeSizeMB > 0
      ? configuredVolumeSizeMB
      : DEFAULT_VOLUME_SIZE_MB;

  const storageBucket = bucket("memex-storage", {
    region: bucketRegionRaw,
  });
  const volumeResources = new Map<string, ReturnType<typeof volume>>();
  const volumeFor = (name: string) => {
    const existing = volumeResources.get(name);
    if (existing) return existing;
    const created = volume(name, {
      region: volumeRegion,
      sizeMB: volumeSizeMB,
    });
    volumeResources.set(name, created);
    return created;
  };

  const publicOrigin = new URL(environment.MEMEX_PUBLIC_ORIGIN);
  if (publicOrigin.protocol !== "https:") {
    throw new Error("Railway deployments require an HTTPS public origin");
  }
  const useExistingRailwayDomain =
    (environment.MEMEX_RAILWAY_USE_EXISTING_DOMAIN ??
      process.env.MEMEX_RAILWAY_USE_EXISTING_DOMAIN) === "true";
  requireRailpackSource(
    environment.MEMEX_RAILWAY_SOURCE_MODE?.trim() ||
      process.env.MEMEX_RAILWAY_SOURCE_MODE?.trim(),
  );

  const managedDeployment =
    (environment.MEMEX_MANAGED_DEPLOYMENT ??
      process.env.MEMEX_MANAGED_DEPLOYMENT) !== "false" &&
    (environment.MEMEX_ENABLE_SELF_HOSTED_OPS ??
      process.env.MEMEX_ENABLE_SELF_HOSTED_OPS) !== "false";

  const releasePublicKey =
    environment.MEMEX_RELEASE_PUBLIC_KEY?.trim() ||
    readOptionalTextFile(
      path.join(bundleRoot, "secrets/memex-release-public-key.pem"),
    );

  const backupPassphrase =
    environment.MEMEX_BACKUP_PASSPHRASE?.trim() ||
    readOptionalTextFile(
      environment.MEMEX_BACKUP_PASSPHRASE_FILE ||
        path.join(bundleRoot, "memex-state/backup-recovery-key"),
    );
  const railwayProjectToken =
    environment.MEMEX_RAILWAY_PROJECT_TOKEN?.trim() ||
    environment.RAILWAY_TOKEN?.trim() ||
    process.env.MEMEX_RAILWAY_PROJECT_TOKEN?.trim() ||
    process.env.RAILWAY_TOKEN?.trim();
  if (managedDeployment) {
    if (!backupPassphrase) {
      throw new Error("Railway deployment is missing the backup recovery key");
    }
    if (!railwayProjectToken) {
      throw new Error(
        "Railway deployment requires a project token for automatic backups and updates",
      );
    }
  }

  const backupRetentionCount = Math.min(
    Math.max(Number(environment.MEMEX_BACKUP_RETENTION_COUNT) || 7, 2),
    7,
  );

  const {
    accessKeyId: objectStorageAccessKeyId,
    secretAccessKey: objectStorageSecretAccessKey,
  } = deriveObjectStorageCredentials(environmentValue("JWT_SECRET"), {
    MEMEX_OBJECT_STORAGE_ACCESS_KEY_ID:
      environment.MEMEX_OBJECT_STORAGE_ACCESS_KEY_ID,
    MEMEX_OBJECT_STORAGE_SECRET_ACCESS_KEY:
      environment.MEMEX_OBJECT_STORAGE_SECRET_ACCESS_KEY,
  });

  const extraEnvKeys = parseExtraEnvKeys(
    environment.MEMEX_RAILWAY_EXTRA_ENV_KEYS ??
      process.env.MEMEX_RAILWAY_EXTRA_ENV_KEYS ??
      "",
  );
  const hasSeparateRealtimeGateway =
    "memex-realtime-gateway" in plan.services &&
    !plan.railway.excludedServices.includes("memex-realtime-gateway");
  const retiredServices = new Set(["memex-imgproxy", "object-storage"]);

  const resources = Object.entries(plan.services).flatMap(
    ([name, definition]) => {
      if (
        plan.railway.excludedServices.includes(name) ||
        retiredServices.has(name)
      ) {
        return [];
      }
      if (
        definition.profiles.length > 0 &&
        !definition.profiles.some((profile) => enabledProfiles.has(profile))
      ) {
        return [];
      }

      const railwayManagedStorageKeys = new Set([
        "MEMEX_S3_ENDPOINT",
        "MEMEX_S3_REGION",
        "MEMEX_S3_BUCKET",
        "MEMEX_S3_ACCESS_KEY_ID",
        "MEMEX_S3_SECRET_ACCESS_KEY",
        "MEMEX_S3_FORCE_PATH_STYLE",
      ]);
      const serviceEnvironment: NonNullable<ServiceConfigInput["env"]> =
        Object.fromEntries(
          Object.entries(definition.environment)
            .filter(
              ([key]) =>
                !(
                  railwayManagedStorageKeys.has(key) &&
                  (name === plan.railway.storageService ||
                    !(key in environment))
                ),
            )
            .map(([key, value]) => [
              key,
              sealed(
                name === "realtime" && key === "APP_NAME"
                  ? resolveTemplate(String(value))
                  : resolveServiceValue(String(value)),
              ),
            ]),
        );

      const isMemexRuntimeService =
        (name.startsWith("memex-") && !gatewayOnlyMemexServices.has(name)) ||
        functionServiceNames.has(name);

      if (isMemexRuntimeService) {
        delete serviceEnvironment.MEMEX_RELEASE_PUBLIC_KEY_FILE;
        serviceEnvironment.MEMEX_STORAGE_MODE = "s3";
        if (releasePublicKey) {
          serviceEnvironment.MEMEX_RELEASE_PUBLIC_KEY =
            sealed(releasePublicKey);
        }
        if (name !== "memex-provider-runtime") {
          for (const key of runtimeEnvironmentKeys) {
            if (environment[key] !== undefined) {
              serviceEnvironment[key] = sealed(environment[key]);
            }
          }
        }
      }

      if (
        name === "memex-core" ||
        name === "memex-server" ||
        name === "memex-workers" ||
        functionServiceNames.has(name)
      ) {
        for (const key of [
          "BACKGROUND_WORKER_SERVICE_TOKEN",
          "MEDIA_TRANSCRIPTION_SERVICE_TOKEN",
        ]) {
          serviceEnvironment[key] = sealed(environmentValue(key));
        }
      }

      if (name === "memex-core" || functionServiceNames.has(name)) {
        applyPassThroughEnvironment(
          serviceEnvironment,
          environment,
          FUNCTIONS_ENV_PASS_THROUGH,
          resolveServiceValue,
        );
      }

      if (name === "memex-workers") {
        applyPassThroughEnvironment(
          serviceEnvironment,
          environment,
          WORKERS_ENV_PASS_THROUGH,
          resolveServiceValue,
        );
      }

      if (name === "memex-core" || name === "memex-auth") {
        applyPassThroughEnvironment(
          serviceEnvironment,
          environment,
          AUTH_ENV_PASS_THROUGH,
          resolveServiceValue,
        );
      }

      if (name === "memex-core" || name === "memex-storage-gateway") {
        applyPassThroughEnvironment(
          serviceEnvironment,
          environment,
          STORAGE_GATEWAY_ENV_PASS_THROUGH,
          resolveServiceValue,
        );
        serviceEnvironment.BACKGROUND_WORKER_SERVICE_TOKEN = sealed(
          environmentValue("BACKGROUND_WORKER_SERVICE_TOKEN"),
        );
      }

      if (name === "memex-core" || name === "memex-server") {
        applyPassThroughEnvironment(
          serviceEnvironment,
          environment,
          SERVER_ENV_PASS_THROUGH,
          resolveServiceValue,
        );
        Object.assign(serviceEnvironment, {
          MEMEX_WRITABLE_ROOTS: sealed("/var/lib/memex"),
          MEMEX_INSTALL_ROOT: sealed("/opt/memex"),
          MEMEX_MANAGED_DEPLOYMENT: managedDeployment ? "true" : "false",
          MEMEX_INTERNAL_READINESS_URL: `${publicOrigin.origin}/readyz`,
        });
        if (managedDeployment && backupPassphrase && railwayProjectToken) {
          Object.assign(serviceEnvironment, {
            MEMEX_BACKUP_PASSPHRASE: sealed(backupPassphrase),
            MEMEX_BACKUP_INTERVAL_HOURS:
              environment.MEMEX_BACKUP_INTERVAL_HOURS?.trim() || "24",
            MEMEX_BACKUP_RETENTION_COUNT: String(backupRetentionCount),
            MEMEX_RAILWAY_PROJECT_TOKEN: sealed(railwayProjectToken),
          });
        }
        const providerEncryptionKey = optionalEnvironmentValue(
          "PROVIDER_RUNTIME_ENCRYPTION_KEY",
        );
        if (providerEncryptionKey) {
          serviceEnvironment.PROVIDER_RUNTIME_ENCRYPTION_KEY = sealed(
            providerEncryptionKey,
          );
        }
        const providerInternalToken = optionalEnvironmentValue(
          "PROVIDER_RUNTIME_INTERNAL_TOKEN",
        );
        if (providerInternalToken) {
          serviceEnvironment.PROVIDER_RUNTIME_INTERNAL_TOKEN = sealed(
            providerInternalToken,
          );
        }
      }

      if (name === "memex-provider-runtime") {
        applyPassThroughEnvironment(
          serviceEnvironment,
          environment,
          PROVIDER_RUNTIME_ENV_PASS_THROUGH,
          resolveServiceValue,
        );
        serviceEnvironment.MEMEX_WRITABLE_ROOTS = sealed(
          "/var/lib/memex-provider",
        );
        serviceEnvironment.PROVIDER_RUNTIME_ENCRYPTION_KEY = sealed(
          environmentValue("PROVIDER_RUNTIME_ENCRYPTION_KEY"),
        );
        serviceEnvironment.PROVIDER_RUNTIME_INTERNAL_TOKEN = sealed(
          environmentValue("PROVIDER_RUNTIME_INTERNAL_TOKEN"),
        );
      }

      if (name === "realtime") {
        serviceEnvironment.APP_NAME = sealed("realtime");
        serviceEnvironment.POD_IP = "127.0.0.1";
        for (const key of [
          "ANON_KEY",
          "MEMEX_PUBLISHABLE_KEY",
          "SELF_HOST_TENANT_NAME",
        ]) {
          if (
            !(key in serviceEnvironment) &&
            environment[key] !== undefined &&
            environment[key] !== ""
          ) {
            serviceEnvironment[key] = sealed(environment[key]);
          }
        }
      }

      if (name === "qdrant") {
        applyPassThroughEnvironment(
          serviceEnvironment,
          environment,
          { prefixes: ["QDRANT__"] },
          resolveServiceValue,
        );
        const writeKey =
          environment.QDRANT__SERVICE__API_KEY?.trim() ||
          environment.QDRANT_API_KEY?.trim();
        if (writeKey) {
          serviceEnvironment.QDRANT__SERVICE__API_KEY = sealed(writeKey);
        }
        const readKey =
          environment.QDRANT__SERVICE__READ_ONLY_API_KEY?.trim() ||
          environment.QDRANT_READ_API_KEY?.trim();
        if (readKey) {
          serviceEnvironment.QDRANT__SERVICE__READ_ONLY_API_KEY =
            sealed(readKey);
        }
      }

      const explicitExternalS3Bucket =
        environment.MEMEX_OBJECT_STORAGE_S3_BUCKET?.trim() || "";
      const explicitExternalS3Region =
        environment.MEMEX_OBJECT_STORAGE_S3_REGION?.trim() || "";

      if (name === plan.railway.storageService) {
        Object.assign(serviceEnvironment, {
          MEMEX_S3_ENDPOINT: "http://object-storage.railway.internal:7070",
          MEMEX_S3_REGION: explicitExternalS3Region
            ? sealed(explicitExternalS3Region)
            : ref(storageBucket, "REGION"),
          MEMEX_S3_BUCKET: explicitExternalS3Bucket
            ? sealed(explicitExternalS3Bucket)
            : ref(storageBucket, "BUCKET"),
          MEMEX_S3_ACCESS_KEY_ID: sealed(objectStorageAccessKeyId),
          MEMEX_S3_SECRET_ACCESS_KEY: sealed(objectStorageSecretAccessKey),
          MEMEX_S3_FORCE_PATH_STYLE: "true",
          BACKGROUND_WORKERS_URL: "http://memex-workers.railway.internal:8082",
        });
      }

      if (name === plan.railway.publicService) {
        Object.assign(serviceEnvironment, {
          MEMEX_CADDY_SITE_ADDRESS: `:${plan.railway.publicPort}`,
        });
      }

      if (name === "db") {
        Object.assign(serviceEnvironment, {
          MEMEX_LAUNCHER_DATA_DIR: "/var/lib/postgresql/data",
          PGDATA: "/var/lib/postgresql/data/pgdata",
          POSTGRES_PORT: "5432",
        });
      }

      if (extraEnvKeys.length > 0 && extraEnvTargetServices.has(name)) {
        applyPassThroughEnvironment(
          serviceEnvironment,
          environment,
          { keys: extraEnvKeys },
          resolveServiceValue,
        );
      }

      // Pass-through and extra variables must not override the access boundary.
      const runtime = runtimeNames[name];
      if (runtime) {
        if (!["gateway", "realtime", "rest"].includes(runtime)) {
          const allowed = withoutInstallationAccess(serviceEnvironment);
          for (const key of Object.keys(serviceEnvironment)) {
            if (
              !(key in allowed) &&
              !(
                runtime === "core" &&
                (key.startsWith("MEMEX_S3_") ||
                  key === "MEMEX_RAILWAY_PROJECT_TOKEN" ||
                  key === "MEMEX_BACKUP_PASSPHRASE" ||
                  key === "MEMEX_AUTH_GATEWAY_SECRET")
              )
            ) {
              delete serviceEnvironment[key];
            }
          }
        }
        for (const [key, value] of Object.entries(access[runtime])) {
          serviceEnvironment[key] = sealed(value);
        }
      }

      const volumeMounts = Object.fromEntries(
        definition.volumes
          .filter(
            ({ name: volumeName }) => !volumeName.startsWith("memex-caddy-"),
          )
          .map(({ name: volumeName, target }) => [
            target,
            volumeFor(volumeName),
          ]),
      );
      if (name === "memex-core" || name === "memex-server") {
        volumeMounts["/var/lib/memex"] = volumeFor("memex-state");
      }
      if (name === "qdrant" && !("/qdrant/storage" in volumeMounts)) {
        volumeMounts["/qdrant/storage"] = volumeFor("memex-qdrant-data");
      }

      const railpackSpec = railpackServiceSpecs[name];
      if (!railpackSpec) {
        throw new Error(
          `Railway service "${name}" is missing a Railpack service spec`,
        );
      }

      serviceEnvironment.MEMEX_LAUNCHER_MODE = "railway";
      serviceEnvironment.MEMEX_LAUNCHER_CACHE_DIR = LAUNCHER_CACHE_DIR;
      serviceEnvironment.RAILPACK_CONFIG_FILE = railpackSpec.railpackConfigPath;

      const healthcheckPath =
        name === "memex-core" ||
        name === "memex-server" ||
        name === "memex-auth" ||
        name === "memex-storage-gateway" ||
        name === "memex-realtime-gateway" ||
        (name === "realtime" && !hasSeparateRealtimeGateway)
          ? "/healthz"
          : name === "memex-workers" || functionServiceNames.has(name)
            ? "/ping"
            : name === "qdrant"
              ? "/readyz"
              : name === "memex-provider-runtime"
                ? "/health"
                : name === "rest"
                  ? "/"
                  : undefined;

      const rawIdleSleepMinutes =
        environment.MEMEX_IDLE_SLEEP_MINUTES?.trim() ?? "";
      const idleSleepEnabled =
        /^\d+$/.test(rawIdleSleepMinutes) &&
        Number.parseInt(rawIdleSleepMinutes, 10) > 0;

      const sleepApplication = serverlessSleepServices.has(name)
        ? true
        : name === "qdrant" && idleSleepEnabled
          ? true
          : alwaysAwakeServices.has(name)
            ? false
            : undefined;

      return [
        service(name, {
          source: empty(),
          build: {
            builder: "RAILPACK",
            ...(railpackSpec.buildCommand
              ? { buildCommand: railpackSpec.buildCommand }
              : {}),
          },
          start: railpackSpec.startCommand,
          healthcheck: healthcheckPath,
          domains:
            name === plan.railway.publicService && !useExistingRailwayDomain
              ? [
                  {
                    domain: publicOrigin.hostname,
                    port: plan.railway.publicPort,
                  },
                ]
              : undefined,
          env: serviceEnvironment,
          volumeMounts,
          deploy: {
            multiRegionConfig: {
              [railwayRegion]: { numReplicas: 1 },
            },
            ...(railpackSpec.preDeployCommand
              ? {
                  preDeployCommand: railpackSpec.preDeployCommand,
                }
              : {}),
            ...(sleepApplication !== undefined ? { sleepApplication } : {}),
            ...(gracefulDrainServices.has(name) ? { drainingSeconds: 60 } : {}),
            ...(name === "migrate"
              ? { restartPolicyType: "NEVER" as const }
              : {
                  restartPolicyType: "ON_FAILURE" as const,
                  restartPolicyMaxRetries: 20,
                }),
          },
        }),
      ];
    },
  );

  // Unified storage layer everywhere: versitygw automatically detects the
  // wired Railway bucket (ENDPOINT/REGION/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY)
  // unless explicit MEMEX_OBJECT_STORAGE_S3_* overrides are provided in .env.
  const objectStorageSpec = railpackServiceSpecs["object-storage"];
  const objectStorageEnv: NonNullable<ServiceConfigInput["env"]> = {
    MEMEX_LAUNCHER_MODE: "railway",
    MEMEX_LAUNCHER_CACHE_DIR: LAUNCHER_CACHE_DIR,
    RAILPACK_CONFIG_FILE: objectStorageSpec.railpackConfigPath,
    MEMEX_OBJECT_STORAGE_PORT: "7070",
    MEMEX_OBJECT_STORAGE_ACCESS_KEY_ID: sealed(objectStorageAccessKeyId),
    MEMEX_OBJECT_STORAGE_SECRET_ACCESS_KEY: sealed(
      objectStorageSecretAccessKey,
    ),
    ENDPOINT: ref(storageBucket, "ENDPOINT"),
    REGION: ref(storageBucket, "REGION"),
    BUCKET: ref(storageBucket, "BUCKET"),
    ACCESS_KEY_ID: ref(storageBucket, "ACCESS_KEY_ID"),
    SECRET_ACCESS_KEY: ref(storageBucket, "SECRET_ACCESS_KEY"),
  };
  for (const key of [
    "MEMEX_OBJECT_STORAGE_BACKEND",
    "MEMEX_OBJECT_STORAGE_REGION",
    "MEMEX_OBJECT_STORAGE_BUCKET",
    "MEMEX_OBJECT_STORAGE_S3_ENDPOINT",
    "MEMEX_OBJECT_STORAGE_S3_REGION",
    "MEMEX_OBJECT_STORAGE_S3_BUCKET",
    "MEMEX_OBJECT_STORAGE_S3_ACCESS_KEY_ID",
    "MEMEX_OBJECT_STORAGE_S3_SECRET_ACCESS_KEY",
    "MEMEX_OBJECT_STORAGE_S3_FORCE_PATH_STYLE",
    "MEMEX_OBJECT_STORAGE_S3_DISABLE_DATA_INTEGRITY_CHECK",
  ]) {
    const value = environment[key]?.trim();
    if (value) {
      objectStorageEnv[key] = sealed(value);
    }
  }
  const objectStorageService = service("object-storage", {
    source: empty(),
    build: {
      builder: "RAILPACK",
      buildCommand: objectStorageSpec.buildCommand,
    },
    start: objectStorageSpec.startCommand,
    healthcheck: "/healthz",
    env: objectStorageEnv,
    deploy: {
      multiRegionConfig: {
        [railwayRegion]: { numReplicas: 1 },
      },
      sleepApplication: false,
      restartPolicyType: "ON_FAILURE",
      restartPolicyMaxRetries: 20,
    },
  });

  return project(
    environment.MEMEX_RAILWAY_PROJECT_NAME?.trim() ||
      process.env.MEMEX_RAILWAY_PROJECT_NAME?.trim() ||
      "memex-self-hosted",
    {
      resources: [
        storageBucket,
        ...volumeResources.values(),
        objectStorageService,
        ...resources,
      ],
    },
  );
}

export default defineRailway(() => buildRailwayProject());
