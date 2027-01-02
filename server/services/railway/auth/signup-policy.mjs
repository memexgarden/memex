import { readFile } from "node:fs/promises";
import path from "node:path";
import { APIError } from "better-auth/api";
import { Effect } from "effect";
import { attempt } from "./operation.mjs";
import { authError } from "./session-wire.mjs";

const SIGNUP_DISABLED_CODE = "SIGNUP_DISABLED";
const SIGNUP_UNAVAILABLE_CODE = "SERVICE_UNAVAILABLE";
export const SIGNUP_DISABLED_WIRE_CODE = "signup_disabled";
export const SIGNUP_DISABLED_MESSAGE =
  "Sign-up is closed on this server. Ask the administrator to open it.";
export const SIGNUP_UNAVAILABLE_WIRE_CODE = "service_unavailable";
export const SIGNUP_UNAVAILABLE_MESSAGE =
  "Sign-up availability cannot be checked right now. Try again in a moment.";

const INVITE_VALIDATION_TIMEOUT_MS = 5000;

export class SignUpPolicyError extends Error {
  constructor({ status, wireCode, nativeCode, message }) {
    super(message);
    this.status = status;
    this.wireCode = wireCode;
    this.nativeCode = nativeCode;
  }

  toApiError() {
    return new APIError(
      this.status === 503 ? "SERVICE_UNAVAILABLE" : "FORBIDDEN",
      {
        code: this.nativeCode,
        message: this.message,
      },
    );
  }

  toAuthResponse() {
    return authError(this.status, this.wireCode, this.message);
  }
}

const closedError = () =>
  new SignUpPolicyError({
    status: 403,
    wireCode: SIGNUP_DISABLED_WIRE_CODE,
    nativeCode: SIGNUP_DISABLED_CODE,
    message: SIGNUP_DISABLED_MESSAGE,
  });

const unavailableError = () =>
  new SignUpPolicyError({
    status: 503,
    wireCode: SIGNUP_UNAVAILABLE_WIRE_CODE,
    nativeCode: SIGNUP_UNAVAILABLE_CODE,
    message: SIGNUP_UNAVAILABLE_MESSAGE,
  });

export const signUpClosedApiError = () => closedError().toApiError();
export const signUpUnavailableApiError = () => unavailableError().toApiError();

function parseAdminEmails(raw) {
  return String(raw || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function unquoteEnvValue(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseAdminEmailsFromEnvSource(source) {
  let last = "";
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?MEMEX_ADMIN_EMAILS=(.*)$/.exec(trimmed);
    if (match) last = unquoteEnvValue(match[1]);
  }
  return parseAdminEmails(last);
}

function isMissingFile(error) {
  return Boolean(error && typeof error === "object" && error.code === "ENOENT");
}

function resolveSharedInviteEndpoint(env) {
  const serverlessOrigin = env.SERVERLESS_FUNCTIONS_ORIGIN?.trim();
  if (serverlessOrigin) {
    return `${serverlessOrigin.replace(/\/+$/, "")}/api/v1/functions/resolve-shared-invite`;
  }
  const functionsUrl = env.MEMEX_FUNCTIONS_URL?.trim();
  if (functionsUrl) {
    return `${functionsUrl.replace(/\/+$/, "")}/resolve-shared-invite`;
  }
  return null;
}

function isKnownInvalidInviteResponse(status, body) {
  if (!body || typeof body !== "object") return false;
  return (
    (status === 404 && body.errorCode === "SHARED_INVITE_NOT_FOUND") ||
    (status === 400 && body.errorCode === "SHARED_INVITE_KEY_REQUIRED")
  );
}

export function createSignUpPolicy({
  env,
  accountStorage,
  logger,
  fetchFn = globalThis.fetch,
}) {
  // Hosted Memex has no MEMEX_INSTANCE_ID. The local dev launcher and E2E
  // namespaces also set MEMEX_INSTANCE_ID and have an admin account, so
  // MEMEX_RUNTIME_MODE=local stays open to avoid breaking local dev and
  // parallel E2E sign-up scenarios.
  const isSelfHosted =
    Boolean(env.MEMEX_INSTANCE_ID?.trim()) &&
    env.MEMEX_RUNTIME_MODE !== "local";
  const stateRoot = env.MEMEX_STATE_ROOT?.trim() || "/var/lib/memex";
  const settingsPath = path.join(stateRoot, "signup-settings.json");
  const envFile =
    env.MEMEX_RUNTIME_MODE === "self-hosted"
      ? env.MEMEX_ENV_FILE?.trim() || null
      : null;
  const configuredAdminEmails = parseAdminEmails(env.MEMEX_ADMIN_EMAILS);
  const sharedInviteEndpoint = resolveSharedInviteEndpoint(env);

  const readSignUpSetting = Effect.gen(function* () {
    const raw = yield* attempt(() => readFile(settingsPath, "utf8")).pipe(
      Effect.catch((error) => {
        if (isMissingFile(error)) return Effect.succeed(null);
        logger.warn(
          "Memex Auth could not read sign-up setting",
          error instanceof Error ? error.name : "UnknownError",
        );
        return Effect.fail(unavailableError());
      }),
    );
    if (raw === null) return false;
    try {
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        typeof parsed.allowSignUp === "boolean"
      ) {
        return parsed.allowSignUp;
      }
    } catch {
      // Handled below as an unreadable setting.
    }
    logger.warn("Memex Auth found an invalid sign-up setting", settingsPath);
    return yield* Effect.fail(unavailableError());
  });

  const readAdminEmails = Effect.gen(function* () {
    if (!envFile) return configuredAdminEmails;
    const source = yield* attempt(() => readFile(envFile, "utf8")).pipe(
      Effect.catch((error) => {
        logger.warn(
          "Memex Auth could not read instance admin list",
          error instanceof Error ? error.name : "UnknownError",
        );
        return Effect.fail(unavailableError());
      }),
    );
    return Array.from(
      new Set([
        ...configuredAdminEmails,
        ...parseAdminEmailsFromEnvSource(source),
      ]),
    );
  });

  const checkHasAdmin = Effect.fnUntraced(
    function* (adminEmails, internalAdapter) {
      const read = internalAdapter
        ? accountStorage.hasAdminInTransaction({ internalAdapter, adminEmails })
        : accountStorage.hasAdminAccount(adminEmails);
      return yield* read.pipe(
        Effect.catch((error) => {
          logger.warn(
            "Memex Auth could not check administrator account",
            error instanceof Error ? error.name : "UnknownError",
          );
          return Effect.fail(unavailableError());
        }),
      );
    },
  );

  const validateSharedInvite = Effect.fnUntraced(function* (sharedInviteKey) {
    if (!sharedInviteEndpoint) {
      logger.warn(
        "Memex Auth cannot check shared invite: functions origin is not configured",
      );
      return yield* Effect.fail(unavailableError());
    }
    const response = yield* attempt(() =>
      fetchFn(sharedInviteEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: sharedInviteKey }),
        redirect: "error",
        signal: AbortSignal.timeout(INVITE_VALIDATION_TIMEOUT_MS),
      }),
    ).pipe(
      Effect.catch((error) => {
        logger.warn(
          "Memex Auth could not reach shared invite check",
          error instanceof Error ? error.name : "UnknownError",
        );
        return Effect.fail(unavailableError());
      }),
    );
    if (response.status === 400 || response.status === 404) {
      const errorBody = yield* attempt(() => response.json()).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (isKnownInvalidInviteResponse(response.status, errorBody)) {
        return false;
      }
      logger.warn(
        "Memex Auth shared invite check returned unexpected error",
        String(response.status),
      );
      return yield* Effect.fail(unavailableError());
    }
    if (response.status !== 200) {
      logger.warn(
        "Memex Auth shared invite check returned unexpected status",
        String(response.status),
      );
      return yield* Effect.fail(unavailableError());
    }
    const body = yield* attempt(() => response.json()).pipe(
      Effect.catch((error) => {
        logger.warn(
          "Memex Auth shared invite check returned invalid JSON",
          error instanceof Error ? error.name : "UnknownError",
        );
        return Effect.fail(unavailableError());
      }),
    );
    if (body && typeof body === "object") {
      // Only public share links allow anonymous visitors; personal invites
      // require signing in to an account.
      if (body.kind === "public_resource") return true;
      if (body.kind === "shared_resource_invite") return false;
    }
    logger.warn("Memex Auth shared invite check returned unexpected body");
    return yield* Effect.fail(unavailableError());
  });

  const isSignUpOpen = Effect.gen(function* () {
    if (!isSelfHosted) return true;
    const allowSignUp = yield* readSignUpSetting;
    const adminEmails = yield* readAdminEmails;
    const hasAdmin = yield* checkHasAdmin(adminEmails);
    return allowSignUp || !hasAdmin;
  });

  const assertSignUpOpen = Effect.fnUntraced(function* () {
    if (!(yield* isSignUpOpen)) return yield* Effect.fail(closedError());
  });

  // Resolve share links before the transaction. At creation, the hook reads
  // the settings again and uses the transaction to check for a new admin.
  const prepareUserCreate = Effect.fnUntraced(function* ({
    anonymous = false,
    sharedInviteKey = "",
  } = {}) {
    if (!isSelfHosted) {
      return {
        hasAdmin: false,
        allowed: true,
        validPublicInvite: false,
      };
    }
    const allowSignUp = yield* readSignUpSetting;
    const adminEmails = yield* readAdminEmails;
    const hasAdmin = yield* checkHasAdmin(adminEmails);
    if (allowSignUp || !hasAdmin) {
      return {
        hasAdmin,
        allowed: true,
        validPublicInvite: false,
      };
    }
    const trimmedKey =
      typeof sharedInviteKey === "string" ? sharedInviteKey.trim() : "";
    const validPublicInvite =
      anonymous && trimmedKey ? yield* validateSharedInvite(trimmedKey) : false;
    return {
      hasAdmin,
      allowed: validPublicInvite,
      validPublicInvite,
    };
  });

  // The first administrator may have signed up during a provider exchange.
  const recheckAtUserCreate = Effect.fnUntraced(
    function* (prechecked, internalAdapter) {
      if (!isSelfHosted) return;
      const allowSignUp = yield* readSignUpSetting;
      const adminEmails = yield* readAdminEmails;
      if (allowSignUp || prechecked?.validPublicInvite) return;
      if (
        prechecked?.hasAdmin ||
        (yield* checkHasAdmin(adminEmails, internalAdapter))
      ) {
        return yield* Effect.fail(closedError());
      }
    },
  );

  return {
    isSignUpOpen,
    assertSignUpOpen,
    prepareUserCreate,
    recheckAtUserCreate,
  };
}
