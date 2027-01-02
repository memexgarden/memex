import http from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import * as functionNames from "~/features/cloud-functions/utils/registry";
import type { BackendServicesModules } from "../types";
import { backgroundWorkerServiceAuth } from "../utils/background-worker-service-auth";
import { loadSelfHostedServerConfig } from "../../self-hosting/runtime/config";
import { createSelfHostedFunctionRuntime } from "../../self-hosting/runtime/function-runtime";
import type { TestStack } from "./index";
import { withInProcessContentQueue } from "../live/test-in-process-content-queue";
import { createTestBackendServices } from "./test-services";

/**
 * Serves the real functions from the test process on the data of the test
 * stack, so a test can replace a Service that calls an outside API.
 */
export async function startTestFunctionRuntime(
  stack: TestStack,
  services:
    | Partial<BackendServicesModules>
    | ((
        environment: Record<string, string>,
      ) => Partial<BackendServicesModules>),
  options: {
    hosted?: boolean;
    managedSocialPlatforms?: string[];
    rapidApi?: { platforms: string[]; key: string };
    xBearerToken?: string;
  } = {},
) {
  const encryptionKey = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64");
  const workerToken = crypto.randomUUID();
  const env: Record<string, string> = {
    [backgroundWorkerServiceAuth.envVar]: workerToken,
    MEMEX_API_URL: stack.apiUrl,
    // This name wins over each other REST address of the environment.
    MEMEX_INTERNAL_REST_URL: stack.apiUrl,
    MEMEX_DIRECT_DATABASE_URL: stack.databaseUrl,
    MEMEX_SERVICE_ROLE_KEY: stack.serviceRoleKey,
    MEMEX_AUTH_KEY: stack.serviceRoleKey,
    MEMEX_STORAGE_KEY: stack.serviceRoleKey,
    MEMEX_FUNCTIONS_TEST_MODE: "true",
    OPENROUTER_KEY_ENCRYPTION_KEY: encryptionKey,
    QDRANT_URL: stack.qdrantUrl,
    QDRANT_API_KEY: stack.qdrantApiKey,
  };
  // Hosted workflows read the local catalog instead of contacting Memex.
  if (options.hosted) env.MEMEX_INSTANCE_ID = "";
  if (options.managedSocialPlatforms?.length) {
    // Managed reads must use the test instance's account even on a developer
    // machine with credentials for a separate social API.
    env.MEMEX_SOCIAL_API_KEY = "";
    for (const platform of options.managedSocialPlatforms) {
      env[`MEMEX_SOCIAL_${platform.toUpperCase()}_PROVIDER_MODE`] = "memex";
    }
  }
  if (options.xBearerToken) {
    env.MEMEX_SOCIAL_X_PROVIDER_MODE = "x";
    env.X_API_BEARER_TOKEN = options.xBearerToken;
  }
  if (options.rapidApi) {
    env.RAPIDAPI_KEY = options.rapidApi.key;
    for (const platform of options.rapidApi.platforms) {
      env[`MEMEX_SOCIAL_${platform.toUpperCase()}_PROVIDER_MODE`] = "rapidapi";
    }
  }
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);

  const config = loadSelfHostedServerConfig({
    MEMEX_INSTANCE_ID: crypto.randomUUID(),
    MEMEX_PUBLIC_ORIGIN: stack.baseUrl,
    MEMEX_SERVER_VERSION: "0.0.0",
    MEMEX_MIN_EXTENSION_VERSION: "0.0.0",
    MEMEX_PUBLISHABLE_KEY: stack.publishableKey,
    MEMEX_API_URL: stack.apiUrl,
    MEMEX_SERVICE_ROLE_KEY: stack.serviceRoleKey,
    PROVIDER_RUNTIME_URL: stack.baseUrl,
    MEMEX_TRANSCRIPTION_RUNTIME_URL: stack.baseUrl,
  });
  const overrides = typeof services === "function" ? services(env) : services;
  const runtime = createSelfHostedFunctionRuntime({
    config,
    logger: new MemoryLoggerService(),
    functionNames,
    createServices: () =>
      withInProcessContentQueue({
        ...createTestBackendServices(),
        ...overrides,
      }),
  });
  const disconnected = Promise.withResolvers<void>();
  const server = http.createServer((request, response) => {
    response.once("close", () => {
      if (!response.writableFinished) disconnected.resolve();
    });
    const url = new URL(request.url ?? "/", stack.baseUrl);
    runtime
      .dispatch({ request, response, url })
      .catch((error: Error) => response.destroy(error));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    firstDisconnect: disconnected.promise,
    functionsUrl: `http://127.0.0.1:${port}/api/v1/functions`,
    workerHeaders: { [backgroundWorkerServiceAuth.headerName]: workerToken },
    waitForBackgroundTasks: runtime.waitForBackgroundTasks,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      vi.unstubAllEnvs();
    },
  };
}
