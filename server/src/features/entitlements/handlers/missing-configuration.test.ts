/** A server without a setting must not blame the credentials of the caller. */
import { Effect } from "effect";
import { expect, it } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { agentCreateUser } from "./agent-create-user";
import { revenueCatWebhook } from "./revenuecat-webhook";

function createDeps(headers: Record<string, string>) {
  return {
    request: new Request("https://memex.test", { method: "POST", headers }),
    services: { logger: new MemoryLoggerService() },
    agentCreateUserWorkflow: { serviceToken: "" },
    revenueCatWebhookWorkflow: { expectedToken: "" },
  } as unknown as FunctionHandlerDeps;
}

it("says that agent sign-up is unavailable without its service token", async () => {
  const response = await Effect.runPromise(
    agentCreateUser(
      { targetUserEmail: "reader@example.com" },
      createDeps({ "x-agent-service-token": "token" }),
    ),
  );

  if (!(response instanceof Response)) throw new Error("Expected a refusal");
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({
    errorCode: "AGENT_SIGNUP_NOT_CONFIGURED",
  });
});

it("answers RevenueCat with a server error without the webhook token", async () => {
  const response = await Effect.runPromise(
    revenueCatWebhook(null, createDeps({ authorization: "Bearer token" })),
  );

  expect(response.status).toBe(500);
});
