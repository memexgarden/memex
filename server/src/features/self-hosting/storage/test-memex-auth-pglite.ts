import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Effect } from "effect";
import type { Pool } from "pg";
import { expect, onTestFinished, vi } from "vitest";

const AUTH_DIR = path.resolve(__dirname, "../../../../services/railway/auth");
export const AUTH_TEST_ORIGIN = "https://selfhosted.example";

const MEMEX_AUTH_SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS memex_auth;
CREATE TABLE memex_auth."user" (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL,
  image text,
  "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL,
  "isAnonymous" boolean,
  "twoFactorEnabled" boolean,
  app_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
  user_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
  last_sign_in_at timestamp with time zone
);
CREATE TABLE memex_auth.account (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" uuid NOT NULL REFERENCES memex_auth."user"(id) ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamp with time zone,
  "refreshTokenExpiresAt" timestamp with time zone,
  scope text,
  password text,
  "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL
);
CREATE TABLE memex_auth.session (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  "expiresAt" timestamp with time zone NOT NULL,
  token text NOT NULL UNIQUE,
  "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL,
  "ipAddress" text,
  "userAgent" text,
  "userId" uuid NOT NULL REFERENCES memex_auth."user"(id) ON DELETE CASCADE,
  "memexProvider" text,
  "memexMfaVerified" boolean
);
CREATE TABLE memex_auth."twoFactor" (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  secret text NOT NULL,
  "backupCodes" text NOT NULL,
  "userId" uuid NOT NULL REFERENCES memex_auth."user"(id) ON DELETE CASCADE,
  verified boolean,
  "failedVerificationCount" integer,
  "lockedUntil" timestamp with time zone
);
CREATE TABLE memex_auth.verification (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  "expiresAt" timestamp with time zone NOT NULL,
  "createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL
);
CREATE TABLE memex_auth.unconfirmed_legacy_password (
  user_id uuid PRIMARY KEY
);
CREATE FUNCTION memex_auth.is_demo_readonly(uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT false $$;
SET search_path TO memex_auth, public, pg_catalog;
`;

/** One-connection pool matching postgres.authPoolMax = 1. */
export async function createSingleConnectionPglitePool(acquireTimeoutMs = 500) {
  const db = new PGlite();
  await db.exec(MEMEX_AUTH_SCHEMA_SQL);
  onTestFinished(() => db.close());

  const runQuery = async (textOrConfig: unknown, values?: unknown[]) => {
    const sql =
      typeof textOrConfig === "string"
        ? textOrConfig
        : (textOrConfig as { text: string }).text;
    const params =
      typeof textOrConfig === "string"
        ? values
        : (textOrConfig as { values?: unknown[] }).values;
    const result = await db.query(sql, params);
    return {
      rows: result.rows,
      rowCount: result.affectedRows ?? result.rows.length,
    };
  };

  let busy = false;
  const waiters: Array<() => void> = [];
  const acquire = () =>
    new Promise<() => void>((resolve, reject) => {
      const grant = () => {
        busy = true;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          const next = waiters.shift();
          if (next) next();
          else busy = false;
        });
      };
      if (!busy) {
        grant();
        return;
      }
      const onReady = () => {
        clearTimeout(timer);
        grant();
      };
      const timer = setTimeout(() => {
        const index = waiters.indexOf(onReady);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error("Pool exhausted (max: 1)"));
      }, acquireTimeoutMs);
      waiters.push(onReady);
    });

  const pool = {
    query: async (textOrConfig: unknown, values?: unknown[]) => {
      const release = await acquire();
      try {
        return await runQuery(textOrConfig, values);
      } finally {
        release();
      }
    },
    connect: async () => {
      const release = await acquire();
      return { query: runQuery, release };
    },
    end: async () => {},
  };
  return { db, pool };
}

function importAuthModule<T>(filename: string): Promise<T> {
  return import(
    /* @vite-ignore */ pathToFileURL(path.join(AUTH_DIR, filename)).href
  );
}

type AuthHandler = {
  handle: (request: Request) => Effect.Effect<Response | null, unknown>;
};

interface AuthHarnessOptions {
  runEffect: <A>(effect: Effect.Effect<A, unknown>) => Promise<A>;
  selfHosted?: boolean;
  runtimeMode?: string;
  adminEmails?: string;
  withEnvFile?: boolean;
  serverlessFunctionsOrigin?: string;
  fetchFn?: typeof fetch;
  sendResetPassword?: () => Promise<void>;
  sendVerificationEmail?: () => Promise<void>;
}

export async function createPgliteAuthHarness(options: AuthHarnessOptions) {
  const { db, pool } = await createSingleConnectionPglitePool();
  const auth = await createAuthHarness({ ...options, pool });
  return { ...auth, db, pool };
}

export async function createAuthHarness({
  pool,
  runEffect,
  selfHosted = true,
  runtimeMode,
  adminEmails = "",
  withEnvFile = false,
  serverlessFunctionsOrigin,
  fetchFn,
  sendResetPassword,
  sendVerificationEmail,
}: AuthHarnessOptions & {
  pool:
    Pool | Awaited<ReturnType<typeof createSingleConnectionPglitePool>>["pool"];
}) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "memex-auth-signup-"));
  onTestFinished(() => rm(stateRoot, { recursive: true, force: true }));
  const envFile = withEnvFile ? path.join(stateRoot, "memex.env") : undefined;
  if (envFile) await writeFile(envFile, `MEMEX_ADMIN_EMAILS=${adminEmails}\n`);

  const signingKey = generateKeyPairSync("ec", {
    namedCurve: "P-256",
    privateKeyEncoding: { type: "pkcs8", format: "der" },
    publicKeyEncoding: { type: "spki", format: "der" },
  }).privateKey.toString("base64");
  const adminKey = randomBytes(32).toString("base64url");
  const secret = randomBytes(32).toString("base64url");

  const [
    { createIdentity },
    { AuthAccountStorage },
    { createSessionTransport },
    { createOAuthTransport },
    { AdminAccountLogic, createAdminTransport },
    { createSignUpPolicy },
  ] = await Promise.all([
    importAuthModule<{
      createIdentity: (
        opts: Record<string, unknown>,
      ) => Promise<{ handler: (request: Request) => Promise<Response> }>;
    }>("identity.mjs"),
    importAuthModule<{ AuthAccountStorage: new (pool: unknown) => unknown }>(
      "auth-account-storage.mjs",
    ),
    importAuthModule<{
      createSessionTransport: (opts: Record<string, unknown>) => AuthHandler;
    }>("sessions.mjs"),
    importAuthModule<{
      createOAuthTransport: (opts: Record<string, unknown>) => AuthHandler;
    }>("oauth.mjs"),
    importAuthModule<{
      AdminAccountLogic: new (deps: unknown) => unknown;
      createAdminTransport: (opts: Record<string, unknown>) => AuthHandler;
    }>("admin.mjs"),
    importAuthModule<{
      createSignUpPolicy: (
        opts: Record<string, unknown>,
      ) => Record<string, unknown>;
    }>("signup-policy.mjs"),
  ]);

  const accountStorage = new AuthAccountStorage(pool);
  const effectiveMode = runtimeMode ?? (envFile ? "self-hosted" : undefined);
  const env: Record<string, string | undefined> = {
    MEMEX_PUBLIC_ORIGIN: AUTH_TEST_ORIGIN,
    MEMEX_STATE_ROOT: stateRoot,
    ...(selfHosted ? { MEMEX_INSTANCE_ID: randomUUID() } : {}),
    ...(adminEmails ? { MEMEX_ADMIN_EMAILS: adminEmails } : {}),
    ...(effectiveMode ? { MEMEX_RUNTIME_MODE: effectiveMode } : {}),
    ...(envFile ? { MEMEX_ENV_FILE: envFile } : {}),
    ...(serverlessFunctionsOrigin
      ? { SERVERLESS_FUNCTIONS_ORIGIN: serverlessFunctionsOrigin }
      : {}),
  };
  const logger = { warn: vi.fn(), error: vi.fn() };
  const signUpPolicy = createSignUpPolicy({
    env,
    accountStorage,
    logger,
    ...(fetchFn ? { fetchFn } : {}),
  });

  const auth = await createIdentity({
    pool,
    matchesLegacyPassword: async () => false,
    needsEmailConfirmation: async () => false,
    runSignUpCheck: runEffect,
    signUpPolicy,
    publicOrigin: AUTH_TEST_ORIGIN,
    secret,
    socialProviders: {
      google: { clientId: "google-id", clientSecret: "google-secret" },
    },
    sendResetPassword,
    sendVerificationEmail,
  });

  const sessionTransport = createSessionTransport({
    auth,
    accountStorage,
    publicOrigin: AUTH_TEST_ORIGIN,
    signingKey,
    signUpPolicy,
  });
  const oauthTransport = createOAuthTransport({
    auth,
    accountStorage,
    publicOrigin: AUTH_TEST_ORIGIN,
    sessionTransport,
    signUpPolicy,
    redirectURLs: [],
  });
  const adminTransport = createAdminTransport({
    logic: new AdminAccountLogic({ auth, accountStorage }),
    adminHashes: [createHash("sha256").update(adminKey).digest("hex")],
    callers: {},
  });
  const routes = [adminTransport, oauthTransport, sessionTransport];

  async function request(
    pathname: string,
    init: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined) {
      headers.set("content-type", "application/json");
    }
    const req = new Request(`${AUTH_TEST_ORIGIN}/api/v1/auth${pathname}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    for (const route of routes) {
      const response = await runEffect(route.handle(req));
      if (response) return response;
    }
    return Response.json({ message: "Not found" }, { status: 404 });
  }

  async function createAdminUser(
    email = "admin@example.com",
    password = "admin-password-123",
    userMetadata: Record<string, unknown> = { selfHostedAdmin: true },
  ) {
    const response = await request("/admin/users", {
      method: "POST",
      headers: { authorization: `Bearer ${adminKey}` },
      body: {
        email,
        password,
        email_confirm: true,
        user_metadata: userMetadata,
      },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { id: string; email: string };
  }

  async function setSignUpSetting(content: string) {
    await writeFile(path.join(stateRoot, "signup-settings.json"), content);
  }

  return {
    auth,
    adminKey,
    signingKey,
    secret,
    stateRoot,
    envFile,
    logger,
    request,
    createAdminUser,
    setSignUpSetting,
  };
}

export function stubGoogleOAuth(profile: {
  sub: string;
  email: string;
  name: string;
}) {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const idToken = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    sub: profile.sub,
    email: profile.email,
    email_verified: true,
    name: profile.name,
  })}.signature`;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const target = String(input instanceof Request ? input.url : input);
    if (target.startsWith("https://oauth2.googleapis.com/token")) {
      return Response.json({
        access_token: "google-access-token",
        id_token: idToken,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    throw new Error(`Unexpected external fetch in test: ${target}`);
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}
