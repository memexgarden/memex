import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Effect } from "effect";
import { createAdminRequestGuard } from "./admin-request-guard";
import type { SelfHostedServerConfig } from "./config";
import {
  RequestBodyError,
  readJsonBody,
  runUntilDisconnect,
  writeJson,
} from "./http";
import {
  InstanceAuthRequestError,
  type InstanceAuthAdminService,
} from "./instance-auth-service";
import type { InstanceRestartService } from "./instance-restart-service";
import {
  InstanceRestartError,
  createInstanceSetupRuntime,
} from "./instance-setup-runtime";
import type { ProviderVerification } from "./provider-verification";
import type { InstanceSetupStorage } from "../storage/instance-setup-storage";
import { captureBackendSentryException } from "../../core/errors/process-error-handler";
import {
  RequestCancelledError,
  runBoundaryEffect,
} from "../../core/utils/boundary-effect";

const SETUP_PREFIX = "/api/setup/";
const SETUP_COOKIE = "__Secure-memex-setup";
const COOKIE_ATTRIBUTES =
  "Path=/api/setup/admin; HttpOnly; Secure; SameSite=Strict";

function verifySetupAccess(
  command: string,
  expected?: string,
  supplied?: string | null,
) {
  if (
    !expected ||
    !supplied ||
    !/^[\w-]{43}$/.test(supplied) ||
    !/^[\w-]{43}$/.test(expected) ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))
  ) {
    return Effect.fail(
      new RequestBodyError(
        `Open your private setup link. To retrieve it, run ${command} in a private terminal on your server.`,
        403,
      ),
    );
  }
  return Effect.succeed(expected);
}

// The installer secret stays out of browser requests after the redirect.
function setupProof(token: string) {
  if (!/^[\w-]{43}$/.test(token)) return undefined;
  return createHash("sha256").update(token).digest("base64url");
}

function readSetupCookie(request: IncomingMessage) {
  const prefix = `${SETUP_COOKIE}=`;
  return request.headers.cookie
    ?.split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(prefix))
    ?.slice(prefix.length);
}

type SetupAnswer = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};

const SETUP_FAILURES: Record<string, { context: string; message: string }> = {
  "/api/setup/admin": {
    context: "self-hosting:setup-admin",
    message: "Memex could not create the admin account. Try again in a moment.",
  },
  "/api/setup/provider-verification": {
    context: "self-hosting:setup-provider-verification",
    message:
      "Memex could not check the sign-up provider. Try again in a moment.",
  },
  "/api/setup/features": {
    context: "self-hosting:setup-features",
    message:
      "Memex could not save the instance settings. Try again in a moment.",
  },
};

// /api/setup/*: the first-run steps of /get-started on a self-hosted instance.
export function createSetupRuntime(params: {
  config: SelfHostedServerConfig;
  storage: InstanceSetupStorage;
  restartService: InstanceRestartService;
  authAdmin: InstanceAuthAdminService;
  providerVerification: ProviderVerification;
}) {
  const guard = createAdminRequestGuard(params.config);
  const setup = createInstanceSetupRuntime(params);

  const setupCommand = params.config.dockerIngress
    ? "docker compose exec memex bin/memex setup"
    : "sudo /opt/memex/current/bin/memex setup";

  // Read from the same file that records
  // the claim, so a failed read cannot silently disable the check.
  const readSetupToken = Effect.gen(function* () {
    if (
      !params.storage.canWriteEnvironment ||
      params.config.adminEmails.length
    ) {
      return undefined;
    }
    const current = yield* params.storage.readEnvironment();
    if (current.MEMEX_ADMIN_EMAILS?.trim()) {
      return yield* Effect.fail(
        new RequestBodyError("This instance already has an admin.", 409),
      );
    }
    return current.MEMEX_SETUP_TOKEN;
  });

  const route = (
    request: IncomingMessage,
    url: URL,
  ): Effect.Effect<SetupAnswer | null, unknown> =>
    Effect.gen(function* (): Effect.fn.Return<SetupAnswer | null, unknown> {
      switch (`${request.method} ${url.pathname}`) {
        case "GET /api/setup/state":
          return { status: 200, body: yield* setup.state() };
        case "GET /api/setup/start": {
          const token = yield* verifySetupAccess(
            setupCommand,
            yield* readSetupToken,
            url.searchParams.get("token"),
          );
          return {
            status: 303,
            body: null,
            headers: {
              Location: "/get-started",
              "Referrer-Policy": "no-referrer",
              "Set-Cookie": `${SETUP_COOKIE}=${setupProof(token)}; ${COOKIE_ATTRIBUTES}; Max-Age=1800`,
            },
          };
        }
        case "POST /api/setup/admin": {
          const token = yield* readSetupToken;
          if (token !== undefined) {
            yield* verifySetupAccess(
              setupCommand,
              setupProof(token),
              readSetupCookie(request),
            );
          }
          return {
            status: 201,
            body: yield* setup.claimAdmin(
              yield* readJsonBody(request, 16 * 1024),
            ),
            headers: token
              ? {
                  "Set-Cookie": `${SETUP_COOKIE}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`,
                }
              : undefined,
          };
        }
        case "POST /api/setup/provider-verification":
          yield* guard.authenticate(request);
          return {
            status: 200,
            body: yield* params.providerVerification.start(
              yield* readJsonBody(request, 16 * 1024),
            ),
          };
        case "GET /api/setup/provider-verification":
          yield* guard.authenticate(request);
          return {
            status: 200,
            body: yield* params.providerVerification.status(
              url.searchParams.get("id"),
            ),
          };
        case "POST /api/setup/features": {
          const admin = yield* guard.authenticate(request);
          return {
            status: 202,
            body: yield* setup.applyFeatures(
              admin.email,
              yield* readJsonBody(request, 64 * 1024),
            ),
          };
        }
        default:
          return null;
      }
    });

  return {
    async handle(input: {
      request: IncomingMessage;
      response: ServerResponse;
      url: URL;
    }): Promise<boolean> {
      if (!input.url.pathname.startsWith(SETUP_PREFIX)) return false;
      try {
        guard.assertOrigin(input.request);
        const work = route(input.request, input.url);
        // An accepted setup step finishes even if the browser leaves.
        const answer = await (input.request.method === "GET"
          ? runUntilDisconnect(input.response, work)
          : runBoundaryEffect(Effect.uninterruptible(work)));
        writeJson(
          input.response,
          answer?.status ?? 404,
          answer
            ? answer.body
            : { error: "not_found", message: "Setup route not found" },
          answer?.headers,
        );
        return true;
      } catch (error) {
        if (error instanceof RequestCancelledError) return true;
        if (error instanceof RequestBodyError) {
          writeJson(input.response, error.statusCode, {
            error: "setup_request_failed",
            message: error.message,
            ...(error.code ? { code: error.code } : {}),
          });
          return true;
        }
        if (
          error instanceof InstanceAuthRequestError &&
          error.status >= 400 &&
          error.status < 500 &&
          error.authMessage
        ) {
          writeJson(input.response, error.status, {
            error: "setup_request_failed",
            message: error.authMessage,
          });
          return true;
        }
        if (error instanceof InstanceRestartError) {
          void captureBackendSentryException(error, {
            context: "self-hosting:setup-restart",
          });
          writeJson(input.response, 500, {
            error: "setup_restart_failed",
            message: `Memex saved the settings but could not restart its services. Run "${error.command}" on the server, then continue.`,
          });
          return true;
        }
        const failure = SETUP_FAILURES[input.url.pathname] ?? {
          context: "self-hosting:setup",
          message:
            "Memex could not finish this setup step. Try again in a moment.",
        };
        void captureBackendSentryException(error, {
          context: failure.context,
        });
        writeJson(input.response, 502, {
          error: "setup_failed",
          message: failure.message,
        });
        return true;
      }
    },
  };
}
