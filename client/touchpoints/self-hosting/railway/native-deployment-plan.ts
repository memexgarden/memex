type PlanService = {
  environment: Record<string, string>;
  profiles: string[];
  volumes: Array<{ name: string; target: string }>;
};

export type DeploymentPlan = {
  schemaVersion: number;
  variables: Record<string, { required: boolean; defaultValue: string }>;
  railway: {
    publicService: string;
    publicPort: number;
    storageService: string;
    excludedServices: string[];
    migrationService: string;
  };
  services: Record<string, PlanService>;
};

export function buildNativeDeploymentPlan(): DeploymentPlan {
  const sharedEnv: Record<string, string> = {
    NODE_ENV: "production",
    MEMEX_PUBLIC_ORIGIN: "{{MEMEX_PUBLIC_ORIGIN}}",
    AUTH_ORIGIN: "http://memex-core.railway.internal:9999",
    MEMEX_API_URL: "http://memex-gateway.railway.internal:8000",
    MEMEX_INTERNAL_REST_URL: "http://memex-gateway.railway.internal:8000",
    MEMEX_INTERNAL_STORAGE_URL: "http://memex-core.railway.internal:8083",
    MEMEX_STORAGE_GATEWAY_SECRET: "{{MEMEX_STORAGE_GATEWAY_SECRET}}",
    MEMEX_PUBLIC_API_URL: "{{MEMEX_PUBLIC_ORIGIN}}",
    ALWAYS_ON_FUNCTIONS_ORIGIN: "http://memex-core.railway.internal:18081",
    SERVERLESS_FUNCTIONS_ORIGIN: "http://memex-core.railway.internal:8085",
    PUBLIC_FUNCTIONS_URL: "{{MEMEX_PUBLIC_ORIGIN}}/api/v1/functions",
    MEMEX_MCP_AUTH_URL: "{{MEMEX_PUBLIC_ORIGIN}}/auth",
    QDRANT_URL: "{{QDRANT_URL}}",
    QDRANT_PRIVATE_HTTP_HOST: "{{QDRANT_PRIVATE_HTTP_HOST}}",
    QDRANT_API_KEY: "{{QDRANT_API_KEY}}",
    QDRANT_READ_API_KEY: "{{QDRANT_READ_API_KEY}}",
    QDRANT_COLLECTION: "{{QDRANT_COLLECTION}}",
    MEMEX_ANON_KEY: "{{MEMEX_PUBLISHABLE_KEY}}",
    ANON_KEY: "{{ANON_KEY}}",
    MEMEX_PUBLISHABLE_KEY: "{{MEMEX_PUBLISHABLE_KEY}}",
    HOME: "/tmp/memex-home",
  };

  return {
    schemaVersion: 1,
    variables: {
      ANON_KEY: { required: true, defaultValue: "" },
      ANON_KEY_ASYMMETRIC: { required: false, defaultValue: "" },
      APPLE_CLIENT_ID: { required: false, defaultValue: "" },
      APPLE_CLIENT_SECRET: { required: false, defaultValue: "" },
      BACKGROUND_WORKER_SERVICE_TOKEN: {
        required: true,
        defaultValue: "",
      },
      BETTER_AUTH_SECRET: { required: false, defaultValue: "" },
      ENABLED_BACKGROUND_RUNNERS: {
        required: false,
        defaultValue:
          "pdf-ingestion,auto-tagging-backfill,named-entity-indexing,save-content-bulk-import,media-transcription,x-history-import,qdrant-search-sync",
      },
      FACEBOOK_CLIENT_ID: { required: false, defaultValue: "" },
      FACEBOOK_CLIENT_SECRET: { required: false, defaultValue: "" },
      GITHUB_CLIENT_ID: { required: false, defaultValue: "" },
      GITHUB_CLIENT_SECRET: { required: false, defaultValue: "" },
      GITHUB_SECRET: { required: false, defaultValue: "" },
      GOOGLE_CLIENT_ID: { required: false, defaultValue: "" },
      GOOGLE_CLIENT_SECRET: { required: false, defaultValue: "" },
      GOOGLE_SECRET: { required: false, defaultValue: "" },
      JWT_SECRET: { required: true, defaultValue: "" },
      MEDIA_TRANSCRIPTION_SERVICE_TOKEN: {
        required: true,
        defaultValue: "",
      },
      MEMEX_AUTH_DATABASE_PASSWORD: { required: false, defaultValue: "" },
      MEMEX_AUTH_GATEWAY_SECRET: { required: false, defaultValue: "" },
      MEMEX_AUTH_MODE: { required: false, defaultValue: "serve" },
      MEMEX_AUTH_REDIRECT_URLS: { required: false, defaultValue: "" },
      MEMEX_CADDY_SITE_ADDRESS: {
        required: false,
        defaultValue: ":8080",
      },
      MEMEX_CORS_ALLOWED_ORIGINS: { required: false, defaultValue: "" },
      MEMEX_EXTENSION_IDS: {
        required: false,
        defaultValue: "jafcdndekgfbdajgmkiogbjackacckdp",
      },
      MEMEX_MODEL_ORIGIN: {
        required: false,
        defaultValue: "https://huggingface.co",
      },
      MEMEX_PITR_MODE: { required: false, defaultValue: "off" },
      MEMEX_PITR_S3_ENDPOINT: { required: false, defaultValue: "" },
      MEMEX_PUBLIC_ORIGIN: { required: true, defaultValue: "" },
      MEMEX_PUBLISHABLE_KEY: { required: false, defaultValue: "" },
      MEMEX_REST_DATABASE_PASSWORD: { required: true, defaultValue: "" },
      MEMEX_SECRET_KEY: { required: false, defaultValue: "" },
      MEMEX_SERVER_UPSTREAM: {
        required: false,
        defaultValue: "memex-core.railway.internal:3210",
      },
      MEMEX_STORAGE_GATEWAY_SECRET: { required: true, defaultValue: "" },
      PGBACKREST_REPO1_S3_BUCKET: { required: false, defaultValue: "" },
      PGBACKREST_REPO1_S3_KEY: { required: false, defaultValue: "" },
      PGBACKREST_REPO1_S3_KEY_SECRET: {
        required: false,
        defaultValue: "",
      },
      PGBACKREST_REPO1_S3_REGION: { required: false, defaultValue: "" },
      PGRST_DB_EXTRA_SEARCH_PATH: {
        required: false,
        defaultValue: "public,extensions",
      },
      PGRST_DB_MAX_ROWS: { required: false, defaultValue: "1000" },
      POSTGRES_DB: { required: false, defaultValue: "postgres" },
      POSTGRES_PASSWORD: { required: true, defaultValue: "" },
      PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_ID: {
        required: false,
        defaultValue: "",
      },
      PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_SECRET: {
        required: false,
        defaultValue: "",
      },
      PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_ID: {
        required: false,
        defaultValue: "",
      },
      PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_SECRET: {
        required: false,
        defaultValue: "",
      },
      PROVIDER_RUNTIME_ENCRYPTION_KEY: {
        required: false,
        defaultValue: "",
      },
      PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_ID: {
        required: false,
        defaultValue: "",
      },
      PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_SECRET: {
        required: false,
        defaultValue: "",
      },
      PROVIDER_RUNTIME_INTERNAL_TOKEN: {
        required: false,
        defaultValue: "",
      },
      QDRANT_API_KEY: { required: true, defaultValue: "" },
      QDRANT_COLLECTION: {
        required: false,
        defaultValue: "memex_search_v1",
      },
      QDRANT_PRIVATE_HTTP_HOST: {
        required: false,
        defaultValue: "qdrant.railway.internal",
      },
      QDRANT_READ_API_KEY: { required: false, defaultValue: "" },
      QDRANT_SYNC_ENABLED: { required: false, defaultValue: "true" },
      QDRANT_URL: {
        required: false,
        defaultValue: "http://qdrant.railway.internal:6333",
      },
      REALTIME_DB_ENC_KEY: { required: true, defaultValue: "" },
      SECRET_KEY_BASE: { required: true, defaultValue: "" },
      SERVICE_ROLE_KEY: { required: true, defaultValue: "" },
      SERVICE_ROLE_KEY_ASYMMETRIC: { required: false, defaultValue: "" },
      TWITTER_CLIENT_ID: { required: false, defaultValue: "" },
      TWITTER_CLIENT_SECRET: { required: false, defaultValue: "" },
    },
    railway: {
      publicService: "memex-caddy",
      publicPort: 8080,
      storageService: "memex-core",
      excludedServices: [],
      migrationService: "migrate",
    },
    services: {
      migrate: {
        profiles: [],
        volumes: [],
        environment: {
          POSTGRES_HOST: "db.railway.internal",
          POSTGRES_PORT: "5432",
          POSTGRES_DB: "{{POSTGRES_DB}}",
          POSTGRES_PASSWORD: "{{POSTGRES_PASSWORD}}",
          MEMEX_AUTH_DATABASE_PASSWORD: "{{MEMEX_AUTH_DATABASE_PASSWORD}}",
          MEMEX_REST_DATABASE_PASSWORD: "{{MEMEX_REST_DATABASE_PASSWORD}}",
          JWT_SECRET: "{{JWT_SECRET}}",
          SERVICE_ROLE_KEY: "{{SERVICE_ROLE_KEY}}",
          ANON_KEY: "{{ANON_KEY}}",
          SECRET_KEY_BASE: "{{SECRET_KEY_BASE}}",
          REALTIME_DB_ENC_KEY: "{{REALTIME_DB_ENC_KEY}}",
        },
      },
      db: {
        profiles: [],
        volumes: [
          {
            name: "memex-database",
            target: "/var/lib/postgresql/data",
          },
        ],
        environment: {
          POSTGRES_PASSWORD: "{{POSTGRES_PASSWORD}}",
          POSTGRES_DB: "{{POSTGRES_DB}}",
          MEMEX_PITR_MODE: "{{MEMEX_PITR_MODE}}",
          MEMEX_PITR_S3_ENDPOINT: "{{MEMEX_PITR_S3_ENDPOINT}}",
          PGBACKREST_REPO1_S3_BUCKET: "{{PGBACKREST_REPO1_S3_BUCKET}}",
          PGBACKREST_REPO1_S3_REGION: "{{PGBACKREST_REPO1_S3_REGION}}",
          PGBACKREST_REPO1_S3_KEY: "{{PGBACKREST_REPO1_S3_KEY}}",
          PGBACKREST_REPO1_S3_KEY_SECRET: "{{PGBACKREST_REPO1_S3_KEY_SECRET}}",
        },
      },
      realtime: {
        profiles: [],
        volumes: [],
        environment: {
          PORT: "8080",
          REALTIME_INTERNAL_PORT: "4000",
          SELF_HOST_TENANT_NAME: "realtime-dev",
          DB_HOST: "db.railway.internal",
          DB_PORT: "5432",
          DB_IP_VERSION: "ipv6",
          DB_NAME: "{{POSTGRES_DB}}",
          DB_ENC_KEY: "{{REALTIME_DB_ENC_KEY}}",
          DB_AFTER_CONNECT_QUERY: "SET search_path TO _realtime",
          SECRET_KEY_BASE: "{{SECRET_KEY_BASE}}",
          APP_NAME: "realtime",
          SEED_SELF_HOST: "true",
          RUN_JANITOR: "true",
          RLIMIT_NOFILE: "10000",
          DISABLE_HEALTHCHECK_LOGGING: "true",
          ANON_KEY: "{{ANON_KEY}}",
          MEMEX_PUBLISHABLE_KEY: "{{MEMEX_PUBLISHABLE_KEY}}",
        },
      },
      rest: {
        profiles: [],
        volumes: [],
        environment: {
          PGRST_DB_URI:
            "postgres://authenticator:{{MEMEX_REST_DATABASE_PASSWORD}}@db.railway.internal:5432/{{POSTGRES_DB}}",
          PGRST_SERVER_PORT: "3000",
          PGRST_ADMIN_SERVER_HOST: "localhost",
          PGRST_ADMIN_SERVER_PORT: "3001",
          PGRST_DB_ANON_ROLE: "anon",
          PGRST_DB_SCHEMAS: "public",
          PGRST_DB_EXTRA_SEARCH_PATH: "{{PGRST_DB_EXTRA_SEARCH_PATH}}",
          PGRST_DB_MAX_ROWS: "{{PGRST_DB_MAX_ROWS}}",
        },
      },
      qdrant: {
        profiles: [],
        volumes: [{ name: "memex-qdrant-storage", target: "/qdrant/storage" }],
        environment: {
          PORT: "6333",
          QDRANT__SERVICE__HTTP_PORT: "6333",
          QDRANT__SERVICE__API_KEY: "{{QDRANT_API_KEY}}",
          QDRANT__SERVICE__READ_ONLY_API_KEY: "{{QDRANT_READ_API_KEY}}",
          QDRANT_API_KEY: "{{QDRANT_API_KEY}}",
          QDRANT_READ_API_KEY: "{{QDRANT_READ_API_KEY}}",
          QDRANT_COLLECTION: "{{QDRANT_COLLECTION}}",
          QDRANT__STORAGE__STORAGE_PATH: "/qdrant/storage/data",
          QDRANT__STORAGE__SNAPSHOTS_PATH: "/qdrant/storage/snapshots",
          QDRANT__TELEMETRY_DISABLED: "true",
        },
      },
      "memex-gateway": {
        profiles: [],
        volumes: [],
        environment: {
          PORT: "8000",
          ANON_KEY: "{{ANON_KEY}}",
          SERVICE_ROLE_KEY: "{{SERVICE_ROLE_KEY}}",
          MEMEX_PUBLISHABLE_KEY: "{{MEMEX_PUBLISHABLE_KEY}}",
          MEMEX_SECRET_KEY: "{{MEMEX_SECRET_KEY}}",
          ANON_KEY_ASYMMETRIC: "{{ANON_KEY_ASYMMETRIC}}",
          SERVICE_ROLE_KEY_ASYMMETRIC: "{{SERVICE_ROLE_KEY_ASYMMETRIC}}",
          MEMEX_STORAGE_GATEWAY_SECRET: "{{MEMEX_STORAGE_GATEWAY_SECRET}}",
          MEMEX_GATEWAY_AUTH_UPSTREAM: "memex-core.railway.internal:9999",
          MEMEX_GATEWAY_REST_UPSTREAM: "rest.railway.internal:3000",
          MEMEX_GATEWAY_REALTIME_UPSTREAM: "realtime.railway.internal:4000",
          MEMEX_GATEWAY_STORAGE_UPSTREAM: "memex-core.railway.internal:8083",
          MEMEX_GATEWAY_FUNCTIONS_UPSTREAM: "memex-core.railway.internal:18081",
          MEMEX_GATEWAY_FUNCTIONS_SERVERLESS_UPSTREAM:
            "memex-core.railway.internal:8085",
        },
      },
      "memex-core": {
        profiles: [],
        volumes: [{ name: "memex-state", target: "/var/lib/memex" }],
        environment: {
          ...sharedEnv,
          HOST: "::",
          PORT: "3210",
          MEMEX_RUNTIME_ROOT: "/app/dist/server/self-hosted",
          MEMEX_WEB_ROOT: "/app/dist/server/self-hosted/web",
          MEMEX_CORE_ENABLE_AUTH: "true",
          MEMEX_CORE_ENABLE_STORAGE: "true",
          MEMEX_CORE_ENABLE_FUNCTIONS: "true",
          MEMEX_CORE_ENABLE_SERVER: "true",
          MEMEX_CORE_AUTH_PORT: "9999",
          MEMEX_CORE_STORAGE_PORT: "8083",
          MEMEX_CORE_FUNCTIONS_ALWAYS_ON_PORT: "18081",
          MEMEX_CORE_FUNCTIONS_SERVERLESS_PORT: "8085",
          MEMEX_CORE_SERVER_PORT: "3210",
          AUTH_ORIGIN: "http://127.0.0.1:9999",
          MEMEX_INTERNAL_STORAGE_URL: "http://127.0.0.1:8083",
          STORAGE_ORIGIN: "http://127.0.0.1:8083",
          ALWAYS_ON_FUNCTIONS_ORIGIN: "http://127.0.0.1:18081",
          SERVERLESS_FUNCTIONS_ORIGIN: "http://127.0.0.1:8085",
          REST_ORIGIN: "http://memex-gateway.railway.internal:8000",
          REALTIME_ORIGIN: "http://realtime.railway.internal:8080",
          MEMEX_AUTH_GATEWAY_SECRET: "{{MEMEX_AUTH_GATEWAY_SECRET}}",
          MEMEX_AUTH_PGHOST: "db.railway.internal",
          MEMEX_AUTH_PGPORT: "5432",
          MEMEX_AUTH_PGDATABASE: "{{POSTGRES_DB}}",
          MEMEX_AUTH_PGUSER: "memex_auth_service",
          MEMEX_AUTH_PGPASSWORD: "{{MEMEX_AUTH_DATABASE_PASSWORD}}",
          MEMEX_AUTH_MODE: "{{MEMEX_AUTH_MODE}}",
          MEMEX_AUTH_REDIRECT_URLS: "{{MEMEX_AUTH_REDIRECT_URLS}}",
          BETTER_AUTH_SECRET: "{{BETTER_AUTH_SECRET}}",
          MEMEX_CORS_ALLOWED_ORIGINS: "{{MEMEX_CORS_ALLOWED_ORIGINS}}",
          MEMEX_EXTENSION_IDS: "{{MEMEX_EXTENSION_IDS}}",
          BACKGROUND_WORKERS_URL: "http://memex-workers.railway.internal:8082",
          BACKGROUND_WORKER_SERVICE_TOKEN:
            "{{BACKGROUND_WORKER_SERVICE_TOKEN}}",
          MEDIA_TRANSCRIPTION_SERVICE_URL:
            "http://memex-workers.railway.internal:8082/transcribe",
          MEMEX_TRANSCRIPTION_RUNTIME_URL:
            "http://memex-workers.railway.internal:8082",
          PROVIDER_RUNTIME_URL:
            "http://memex-provider-runtime.railway.internal:8084",
          PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_ID:
            "{{PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_ID}}",
          PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_SECRET:
            "{{PROVIDER_RUNTIME_CHATGPT_LOGIN_CLIENT_SECRET}}",
          PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_ID:
            "{{PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_ID}}",
          PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_SECRET:
            "{{PROVIDER_RUNTIME_CLAUDE_LOGIN_CLIENT_SECRET}}",
          PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_ID:
            "{{PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_ID}}",
          PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_SECRET:
            "{{PROVIDER_RUNTIME_GROK_LOGIN_CLIENT_SECRET}}",
          GOOGLE_SECRET: "{{GOOGLE_SECRET}}",
          GITHUB_CLIENT_ID: "{{GITHUB_CLIENT_ID}}",
          GITHUB_CLIENT_SECRET: "{{GITHUB_CLIENT_SECRET}}",
          GITHUB_SECRET: "{{GITHUB_SECRET}}",
          APPLE_CLIENT_ID: "{{APPLE_CLIENT_ID}}",
          APPLE_CLIENT_SECRET: "{{APPLE_CLIENT_SECRET}}",
          TWITTER_CLIENT_ID: "{{TWITTER_CLIENT_ID}}",
          TWITTER_CLIENT_SECRET: "{{TWITTER_CLIENT_SECRET}}",
          FACEBOOK_CLIENT_ID: "{{FACEBOOK_CLIENT_ID}}",
          FACEBOOK_CLIENT_SECRET: "{{FACEBOOK_CLIENT_SECRET}}",
          MEMEX_MODEL_ORIGIN: "{{MEMEX_MODEL_ORIGIN}}",
        },
      },
      "memex-workers": {
        profiles: [],
        volumes: [],
        environment: {
          ...sharedEnv,
          PORT: "8082",
          MEDIA_TRANSCRIPTION_SERVICE_URL: "http://127.0.0.1:8082/transcribe",
          QDRANT_SYNC_ENABLED: "{{QDRANT_SYNC_ENABLED}}",
          ENABLED_BACKGROUND_RUNNERS: "{{ENABLED_BACKGROUND_RUNNERS}}",
        },
      },
      "memex-provider-runtime": {
        profiles: ["agents"],
        volumes: [
          {
            name: "memex-provider-data",
            target: "/var/lib/memex-provider",
          },
        ],
        environment: {
          MEMEX_API_URL: sharedEnv.MEMEX_API_URL,
          MEMEX_PUBLIC_ORIGIN: sharedEnv.MEMEX_PUBLIC_ORIGIN,
          MEMEX_ANON_KEY: sharedEnv.MEMEX_ANON_KEY,
          AUTH_ORIGIN: sharedEnv.AUTH_ORIGIN,
          PORT: "8084",
          PROVIDER_RUNTIME_ALLOWED_ORIGIN: "{{MEMEX_PUBLIC_ORIGIN}}",
          PROVIDER_RUNTIME_STATE_ROOT: "/var/lib/memex-provider/state",
          PROVIDER_RUNTIME_AUTH_ROOT: "/var/lib/memex-provider/auth",
          PROVIDER_RUNTIME_WORKSPACE_ROOT: "/var/lib/memex-provider/workspaces",
          PROVIDER_RUNTIME_MEMEX_MCP_URL:
            "http://memex-core.railway.internal:18081/api/v1/functions/mcp-server",
        },
      },
      "memex-caddy": {
        profiles: [],
        volumes: [],
        environment: {
          MEMEX_CADDY_SITE_ADDRESS: "{{MEMEX_CADDY_SITE_ADDRESS}}",
          MEMEX_AUTH_GATEWAY_SECRET: "{{MEMEX_AUTH_GATEWAY_SECRET}}",
          MEMEX_SERVER_UPSTREAM: "{{MEMEX_SERVER_UPSTREAM}}",
        },
      },
    },
  };
}
