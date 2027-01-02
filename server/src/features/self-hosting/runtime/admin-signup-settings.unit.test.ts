import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { InstanceSetupStorage } from "../storage/instance-setup-storage";
import { createAdminRuntime } from "./admin-runtime";
import type { SelfHostedServerConfig } from "./config";

async function startServer(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function setupAdminApi({
  callerEmail = "admin@example.com",
  writableEnv = true,
  readCredentialKind = () => Effect.succeed(null),
}: {
  callerEmail?: string;
  writableEnv?: boolean;
  readCredentialKind?: () => Effect.Effect<null, unknown>;
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "memex-admin-signup-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const stateRoot = path.join(root, "state");
  const envPath = writableEnv ? path.join(root, "memex.env") : undefined;
  await mkdir(stateRoot);
  if (envPath) await writeFile(envPath, "");

  const authOrigin = await startServer((_request, response: ServerResponse) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "user-1",
        email: callerEmail,
        email_confirmed_at: "2026-01-01T00:00:00.000Z",
        is_anonymous: false,
      }),
    );
  });

  const config = {
    allowedCorsOrigins: [],
    allowedExtensionOrigins: [],
    adminEmails: ["admin@example.com"],
    memexServicesOrigin: "https://memex.garden",
    backgroundWorkerServiceToken: "worker-token",
    stateRoot,
    operationsDirectory: path.join(stateRoot, "operations"),
    upstreams: {
      auth: authOrigin,
      backgroundWorkers: "http://127.0.0.1:1",
    },
    discovery: {
      instanceId: "instance-1",
      publicOrigin: "http://127.0.0.1",
      publishableKey: "pub-key",
      serverVersion: "1.0.0",
      capabilities: { providerRuntime: false },
    },
  } as unknown as SelfHostedServerConfig;

  const storage = new InstanceSetupStorage({
    stateRoot,
    envPath,
    database: {} as never,
  });
  const runtime = createAdminRuntime({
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
      credentials: {
        readCredentialKind,
      } as never,
      createClient: () => ({}) as never,
    },
  });

  const origin = await startServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void runtime.handle({ request, response, url });
  });

  const call = (pathname: string, init?: { method: string; body: unknown }) =>
    fetch(`${origin}${pathname}`, {
      method: init?.method ?? "GET",
      headers: { Authorization: "Bearer valid-token" },
      ...(init ? { body: JSON.stringify(init.body) } : {}),
    });

  return { stateRoot, call };
}

it("defaults allowSignUp to false and lets an administrator toggle it without a writable env file", async () => {
  const { stateRoot, call } = await setupAdminApi({ writableEnv: false });

  const initial = await call("/api/admin/features");
  expect(initial.status).toBe(200);
  expect(await initial.json()).toMatchObject({
    editable: false,
    signIn: { allowSignUp: false },
  });

  const opened = await call("/api/admin/features", {
    method: "PUT",
    body: { setting: "signUp", allowSignUp: true },
  });
  expect(opened.status).toBe(200);
  expect(await opened.json()).toMatchObject({
    signIn: { allowSignUp: true },
  });
  expect(
    JSON.parse(
      await readFile(path.join(stateRoot, "signup-settings.json"), "utf8"),
    ),
  ).toEqual({ allowSignUp: true });

  const closed = await call("/api/admin/features", {
    method: "PUT",
    body: { setting: "signUp", allowSignUp: false },
  });
  expect(closed.status).toBe(200);
  expect(await closed.json()).toMatchObject({
    signIn: { allowSignUp: false },
  });
});

it("refuses a non-admin who tries to change the sign-up setting", async () => {
  const { stateRoot, call } = await setupAdminApi({
    callerEmail: "member@example.com",
  });

  const refused = await call("/api/admin/features", {
    method: "PUT",
    body: { setting: "signUp", allowSignUp: true },
  });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ code: "NOT_INSTANCE_ADMIN" });
  await expect(
    readFile(path.join(stateRoot, "signup-settings.json"), "utf8"),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps feature settings readable and repairable when signup-settings.json is malformed", async () => {
  const { stateRoot, call } = await setupAdminApi({ writableEnv: false });
  await writeFile(path.join(stateRoot, "signup-settings.json"), "{corrupt");

  const loaded = await call("/api/admin/features");
  expect(loaded.status).toBe(200);
  expect(await loaded.json()).toMatchObject({
    signIn: { allowSignUp: false },
  });

  const repaired = await call("/api/admin/features", {
    method: "PUT",
    body: { setting: "signUp", allowSignUp: true },
  });
  expect(repaired.status).toBe(200);
  expect(await repaired.json()).toMatchObject({
    signIn: { allowSignUp: true },
  });
  expect(
    JSON.parse(
      await readFile(path.join(stateRoot, "signup-settings.json"), "utf8"),
    ),
  ).toEqual({ allowSignUp: true });
});

it("does not write signup-settings.json when reading unrelated settings fails", async () => {
  let failRead = false;
  const { stateRoot, call } = await setupAdminApi({
    writableEnv: false,
    readCredentialKind: () =>
      failRead
        ? Effect.fail(new Error("Credential store offline"))
        : Effect.succeed(null),
  });

  expect((await call("/api/admin/features")).status).toBe(200);
  failRead = true;

  const failed = await call("/api/admin/features", {
    method: "PUT",
    body: { setting: "signUp", allowSignUp: true },
  });
  expect(failed.status).toBeGreaterThanOrEqual(500);
  await expect(
    readFile(path.join(stateRoot, "signup-settings.json"), "utf8"),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("returns allowSignUp as null when signup-settings.json hits an I/O read error", async () => {
  const { stateRoot, call } = await setupAdminApi({ writableEnv: false });
  await mkdir(path.join(stateRoot, "signup-settings.json"));

  const loaded = await call("/api/admin/features");
  expect(loaded.status).toBe(200);
  expect(await loaded.json()).toMatchObject({
    signIn: { allowSignUp: null },
  });
});
