import http, {
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import { Cause, Effect } from "effect";
import { attempt, attemptSync } from "../../core/utils/attempt";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import type { MigrationWorkerResponse } from "../types";

type MigrationStartHandler = (
  token: string | undefined,
  payload: unknown,
) => MigrationWorkerResponse;

function readJsonBody(
  request: IncomingMessage,
): Effect.Effect<unknown, unknown> {
  return attempt(async () => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > 16_384) throw new Error("Request body is too large");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  });
}

interface MigrationWorkerHttpServiceInterface {
  createServer(startRun: MigrationStartHandler): Server;
}

export class MigrationWorkerHttpService implements MigrationWorkerHttpServiceInterface {
  constructor(private readonly deps: { logger: LoggerServiceInterface }) {}

  createServer(startRun: MigrationStartHandler): Server {
    return http.createServer((request, response) => {
      void runBoundaryEffect(this.answer({ request, response, startRun }));
    });
  }

  /** Has no failure, because nothing can receive one at the listener. */
  private answer({
    request,
    response,
    startRun,
  }: {
    request: IncomingMessage;
    response: ServerResponse;
    startRun: MigrationStartHandler;
  }): Effect.Effect<void> {
    return Effect.suspend(() => this.route(request, startRun)).pipe(
      Effect.map(({ status, body }) => ({
        status,
        text: JSON.stringify(body),
      })),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          this.deps.logger.error(
            "[user-data-migration-worker] request failed",
            { route: request.url, error: Cause.squash(cause) },
          );
          return {
            status: 500,
            text: JSON.stringify({ error: "internal_error" }),
          };
        }),
      ),
      Effect.map(({ status, text }) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(text);
      }),
    );
  }

  private route(
    request: IncomingMessage,
    startRun: MigrationStartHandler,
  ): Effect.Effect<MigrationWorkerResponse, unknown> {
    const { headers, method, url: route = "" } = request;
    if (method === "GET" && route === "/ping") {
      return Effect.succeed({
        status: 200,
        body: { ok: true, worker: "user-data-migration" },
      });
    }
    if (method === "POST" && route === "/admin/run-migration") {
      const token = headers["x-memex-migration-worker-token"];
      return readJsonBody(request).pipe(
        // An unreadable body names no run, which the handler refuses.
        Effect.orElseSucceed(() => undefined),
        Effect.flatMap((payload) =>
          attemptSync(() =>
            startRun(typeof token === "string" ? token : undefined, payload),
          ),
        ),
      );
    }
    return Effect.succeed({ status: 404, body: { error: "not_found" } });
  }
}
