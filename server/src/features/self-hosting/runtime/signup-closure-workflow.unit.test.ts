import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { InstanceSetupStorage } from "../storage/instance-setup-storage";
import { createPgliteAuthHarness } from "../storage/test-memex-auth-pglite";
import { createAdminRuntime } from "./admin-runtime";
import type { SelfHostedServerConfig } from "./config";
import { createInstanceAuthAdminService } from "./instance-auth-service";
import { createProviderVerification } from "./provider-verification";
import { createSetupRuntime } from "./setup-runtime";

async function startHttpServer(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function readBody(
  request: Parameters<RequestListener>[0],
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

it("claims an existing account, closes sign-up and reopens it in admin Settings", async () => {
  const authHarness = await createPgliteAuthHarness({
    runEffect: Effect.runPromise,
    selfHosted: true,
    runtimeMode: "self-hosted",
    withEnvFile: true,
  });

  const authOrigin = await startHttpServer(async (request, response) => {
    const pathname = (request.url ?? "/").replace(/^\/api\/v1\/auth/, "");
    const rawBody = await readBody(request);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (typeof value === "string") headers[key] = value;
    }
    const result = await authHarness.request(pathname, {
      method: request.method,
      headers,
      ...(rawBody.length ? { body: JSON.parse(rawBody.toString("utf8")) } : {}),
    });
    response.writeHead(result.status, {
      "content-type": result.headers.get("content-type") ?? "application/json",
    });
    response.end(Buffer.from(await result.arrayBuffer()));
  });

  const envPath = authHarness.envFile!;
  const admin = { email: "admin@example.com", password: "admin-password-123" };
  const account = await authHarness.createAdminUser(
    admin.email,
    admin.password,
    {},
  );

  const config = {
    allowedCorsOrigins: [],
    allowedExtensionOrigins: [],
    adminEmails: [],
    memexServicesOrigin: "https://memex.garden",
    backgroundWorkerServiceToken: "worker-token",
    stateRoot: authHarness.stateRoot,
    operationsDirectory: path.join(authHarness.stateRoot, "operations"),
    upstreams: {
      auth: authOrigin,
      backgroundWorkers: "http://127.0.0.1:1",
    },
    discovery: {
      instanceId: "instance-1",
      publicOrigin: "http://127.0.0.1",
      publishableKey: "pub-key",
      serverVersion: "1.0.0",
      capabilities: { providerRuntime: false, oauthProviders: [] },
    },
  } as unknown as SelfHostedServerConfig;

  const storage = new InstanceSetupStorage({
    stateRoot: authHarness.stateRoot,
    envPath,
    database: {} as never,
  });
  const authAdmin = createInstanceAuthAdminService(
    config,
    authHarness.adminKey,
  );
  const setupRuntime = createSetupRuntime({
    config,
    storage,
    authAdmin,
    providerVerification: createProviderVerification(authAdmin),
    restartService: {
      restart: () => Effect.void,
      managedBySystemd: () => Effect.succeed(false),
    },
  });
  const adminRuntime = createAdminRuntime({
    config,
    releaseRuntime: {} as never,
    diagnosticsRuntime: {} as never,
    performanceRuntime: {} as never,
    backupRuntime: {} as never,
    settingsDependencies: {
      storage,
      restartService: {} as never,
      providerVerification: {} as never,
    },
    memexServices: {
      credentials: { readCredentialKind: () => Effect.succeed(null) } as never,
      createClient: () => ({}) as never,
    },
  });

  const serverOrigin = await startHttpServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/api/setup/")) {
      await setupRuntime.handle({ request, response, url });
      return;
    }
    if (url.pathname.startsWith("/api/admin/")) {
      await adminRuntime.handle({ request, response, url });
      return;
    }
    response.writeHead(404);
    response.end();
  });

  const claim = await fetch(`${serverOrigin}/api/setup/admin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(admin),
  });
  expect(claim.status).toBe(201);
  // Read before /settings can backfill a missing marker from the configured email.
  const marker = await authHarness.db.query(
    'SELECT user_metadata FROM memex_auth."user" WHERE id = $1',
    [account.id],
  );
  expect(marker.rows).toEqual([{ user_metadata: { selfHostedAdmin: true } }]);

  const closedState = await fetch(`${serverOrigin}/api/setup/state`);
  expect(closedState.status).toBe(200);
  expect(await closedState.json()).toMatchObject({
    needsAdmin: false,
    signUpOpen: false,
  });

  const refusedVisitor = await fetch(`${authOrigin}/api/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "visitor@example.com",
      password: "visitor-password-123",
    }),
  });
  expect(refusedVisitor.status).toBe(403);
  expect(await refusedVisitor.json()).toMatchObject({
    code: "signup_disabled",
  });

  const adminLogin = await fetch(
    `${authOrigin}/api/v1/auth/token?grant_type=password`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "admin@example.com",
        password: "admin-password-123",
      }),
    },
  );
  expect(adminLogin.status).toBe(200);
  const adminSession = (await adminLogin.json()) as { access_token: string };

  const opened = await fetch(`${serverOrigin}/api/admin/features`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${adminSession.access_token}`,
    },
    body: JSON.stringify({ setting: "signUp", allowSignUp: true }),
  });
  expect(opened.status).toBe(200);
  expect(await opened.json()).toMatchObject({
    signIn: { allowSignUp: true },
  });

  const openState = await fetch(`${serverOrigin}/api/setup/state`);
  expect(openState.status).toBe(200);
  expect(await openState.json()).toMatchObject({
    needsAdmin: false,
    signUpOpen: true,
  });

  const allowedVisitor = await fetch(`${authOrigin}/api/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "visitor@example.com",
      password: "visitor-password-123",
    }),
  });
  expect(allowedVisitor.status).toBe(200);
});
