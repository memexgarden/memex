import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, RequestListener } from "node:http";
import { Effect } from "effect";
import { runHandlerEffect } from "~/features/core/handlers/handler-effect";
import type { StandaloneSocialLogic } from "../logic/standalone-social-logic";
import {
  SocialContentProviderError,
  type SocialContentProviderConfig,
} from "../utils/provider-config";
import { socialApiPaths } from "../utils/requests";
import { standaloneInput, standaloneRoutes } from "../utils/standalone-routes";

const errorStatus = {
  authentication_failed: 401,
  not_found: 404,
  unsupported_operation: 422,
  rate_limited: 429,
  not_configured: 503,
  provider_unavailable: 502,
  invalid_response: 502,
} satisfies Record<SocialContentProviderError["code"], number>;

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function failure(status: number, error: string, retryAfterSeconds?: number) {
  return {
    status,
    text: JSON.stringify({ success: false, error }),
    retryAfterSeconds,
  };
}

function providerFailure(error: unknown) {
  if (error instanceof SocialContentProviderError) {
    return failure(
      errorStatus[error.code],
      error.code,
      error.retryAfterSeconds,
    );
  }
  return failure(502, "provider_unavailable");
}

export function createStandaloneSocialHandler({
  config,
  serverKey,
  logic,
}: {
  config: SocialContentProviderConfig;
  serverKey: string | undefined;
  logic: Pick<StandaloneSocialLogic, "execute">;
}): RequestListener {
  if (!serverKey?.trim()) {
    throw new Error("MEMEX_SOCIAL_SERVER_KEY is required");
  }
  const routes = standaloneRoutes(config);
  if (routes.size === 0) {
    throw new Error(
      "The standalone social API requires a local provider with at least one enabled operation",
    );
  }
  const authorization = digest(`Bearer ${serverKey.trim()}`);

  function route(
    request: IncomingMessage,
  ): Effect.Effect<ReturnType<typeof failure>, unknown> {
    const { headers, url = "", method } = request;
    if (!timingSafeEqual(authorization, digest(headers.authorization ?? ""))) {
      return Effect.succeed(failure(401, "authentication_failed"));
    }
    if (method !== "GET") return Effect.succeed(failure(405, "invalid_method"));
    if (
      headers["x-upstream-bearer-token"] !== undefined ||
      !url.startsWith("/")
    ) {
      return Effect.succeed(failure(400, "invalid_request"));
    }
    const target = new URL(`http://localhost${url}`);
    const operation = routes.get(target.pathname);
    if (!operation) {
      return Effect.succeed(
        Object.values(socialApiPaths).includes(target.pathname)
          ? failure(422, "unsupported_operation")
          : failure(404, "not_found"),
      );
    }

    const input = standaloneInput(operation, target.searchParams);
    if (!input) return Effect.succeed(failure(400, "invalid_request"));

    return logic.execute(operation, input).pipe(
      Effect.map((data) => ({
        status: 200,
        text: JSON.stringify({ success: true, data }),
        retryAfterSeconds: undefined,
      })),
    );
  }

  return (request, response) => {
    const owner = new AbortController();
    response.once("close", () => owner.abort());
    void runHandlerEffect(
      Effect.suspend(() => route(request)),
      owner,
    )
      .catch(providerFailure)
      .then(({ status, text, retryAfterSeconds }) => {
        if (response.destroyed) return;
        response.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
          ...(retryAfterSeconds
            ? { "retry-after": String(retryAfterSeconds) }
            : {}),
        });
        response.end(text);
      });
  };
}
