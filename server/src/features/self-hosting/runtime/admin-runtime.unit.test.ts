import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { MemexServicesClientInterface } from "../../memex-services/types";
import { InstanceSetupStorage } from "../storage/instance-setup-storage";
import { PerformanceSettingsStorage } from "../storage/performance-settings-storage";
import { UpdatePreferencesStorage } from "../storage/update-preferences-storage";
import performanceProfiles from "../../../../launcher/performance-profiles.json" with { type: "json" };
import { createAdminRuntime } from "./admin-runtime";
import { hasRunningBackup } from "./backup-activity";
import { createBackupRuntime } from "./backup-runtime";
import type { SelfHostedServerConfig } from "./config";
import { createDiagnosticsRuntime } from "./diagnostics-runtime";
import { createPerformanceRuntime } from "./performance-runtime";
import { createReleaseRuntime } from "./release-runtime";
import { captureBackendSentryException } from "../../core/errors/process-error-handler";

vi.mock("../../core/errors/process-error-handler", () => ({
  captureBackendSentryException: vi.fn(async () => true),
}));

beforeEach(() => {
  vi.mocked(captureBackendSentryException).mockClear();
});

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

/** The real admin routes, backups and storage on a temporary installation. */
async function setup({
  getAccount = () => Effect.never,
  answerAuth = (response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "admin-1",
        email: "admin@example.com",
        email_confirmed_at: "2026-01-01T00:00:00.000Z",
        is_anonymous: false,
      }),
    );
  },
  dockerIngress,
  releaseManifestUrl,
  functionsUrl,
}: {
  getAccount?: MemexServicesClientInterface["getAccount"];
  answerAuth?: (response: ServerResponse) => void;
  dockerIngress?: SelfHostedServerConfig["dockerIngress"];
  releaseManifestUrl?: string;
  functionsUrl?: string;
} = {}) {
  // The test environment has no transcription service; its value is not a URL.
  vi.stubEnv("MEDIA_TRANSCRIPTION_SERVICE_URL", "");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const root = await mkdtemp(path.join(tmpdir(), "memex-admin-runtime-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const stateRoot = path.join(root, "state");
  const envPath = path.join(root, "memex.env");
  const runner = path.join(
    root,
    "client/touchpoints/self-hosting/ops/runner.mjs",
  );
  await mkdir(stateRoot);
  await mkdir(path.dirname(runner), { recursive: true });
  await writeFile(envPath, "");
  // The backup runner is a separate program; this one ends at once.
  await writeFile(runner, "");

  const authOrigin = await startServer((_request, response) =>
    answerAuth(response),
  );
  const config = {
    dockerIngress,
    allowedCorsOrigins: [],
    allowedExtensionOrigins: [],
    adminEmails: ["admin@example.com"],
    memexServicesOrigin: "https://memex.garden",
    backgroundWorkerServiceToken: "worker-token",
    stateRoot,
    operationsDirectory: path.join(stateRoot, "operations"),
    releaseManifestUrl,
    releasePublicKey: "unused-until-the-manifest-arrives",
    upstreams: {
      auth: authOrigin,
      backgroundWorkers: "http://127.0.0.1:1",
      functions: functionsUrl,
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
  const releaseRuntime = createReleaseRuntime({
    config,
    updatePreferencesStorage: new UpdatePreferencesStorage({
      filePath: path.join(stateRoot, "update-preferences.json"),
    }),
  });
  const diagnosticsRuntime = createDiagnosticsRuntime({
    config,
    releaseRuntime,
    logger: {} as never,
  });
  const runtime = createAdminRuntime({
    config,
    releaseRuntime,
    diagnosticsRuntime,
    performanceRuntime: createPerformanceRuntime({
      config,
      storage: new PerformanceSettingsStorage({
        settingsFilePath: path.join(stateRoot, "performance-settings.json"),
        operationsDirectory: config.operationsDirectory,
      }),
    }),
    backupRuntime: createBackupRuntime(config, storage, {
      PATH: process.env.PATH,
      MEMEX_RUNTIME_MODE: "self-hosted",
      MEMEX_ENV_FILE: envPath,
      MEMEX_LAUNCHER_HOME: root,
      MEMEX_REPO_ROOT: root,
      MEMEX_DATABASE_URL: "postgres://127.0.0.1:1/memex",
    }),
    settingsDependencies: {
      storage,
      restartService: {} as never,
      providerVerification: {} as never,
    },
    memexServices: {
      credentials: {
        readCredential: () =>
          Effect.succeed({ kind: "api-key", value: "saved-key" }),
      } as never,
      createClient: () => ({ getAccount }) as never,
    },
  });

  const closed = Promise.withResolvers<void>();
  const origin = await startServer((request, response) => {
    response.once("close", () => closed.resolve());
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void runtime.handle({ request, response, url });
  });
  const call = (pathname: string, init?: { method: string; body: unknown }) =>
    fetch(`${origin}${pathname}`, {
      method: init?.method ?? "GET",
      headers: { Authorization: "Bearer valid-token" },
      ...(init ? { body: JSON.stringify(init.body) } : {}),
    });
  /** Sends the request; the returned function drops the connection. */
  const send = (method: string, pathname: string, body?: unknown) => {
    const request = httpRequest(`${origin}${pathname}`, {
      method,
      headers: { Authorization: "Bearer valid-token" },
    });
    request.on("error", () => undefined);
    request.end(body === undefined ? undefined : JSON.stringify(body));
    return async () => {
      request.destroy();
      await closed.promise;
    };
  };
  return { root, stateRoot, origin, send, call, diagnosticsRuntime };
}

it("stops a read when the client disconnects", async () => {
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const { send } = await setup({
    getAccount: () =>
      Effect.callback(() => {
        started.resolve();
        return Effect.sync(() => stopped.resolve());
      }),
  });
  const disconnect = send("GET", "/api/admin/memex-services");
  await started.promise;
  await disconnect();
  await stopped.promise;
});

it("stores an accepted backup request after the client disconnects", async () => {
  const { root, stateRoot, send } = await setup();
  const settingsPath = path.join(stateRoot, "backup-settings.json");
  const settings = JSON.stringify({ mode: "folder", folder: "/backups" });
  // The request waits on this pipe until the test writes the settings to it.
  await promisify(execFile)("mkfifo", [settingsPath]);

  const disconnect = send("POST", "/api/admin/backups");
  const pipe = await open(settingsPath, "w");
  await disconnect();
  const regular = path.join(root, "backup-settings.json");
  await writeFile(regular, settings);
  await rename(regular, settingsPath);
  await pipe.writeFile(settings);
  await pipe.close();

  const operations = path.join(stateRoot, "operations");
  const requests = await vi.waitFor(async () => {
    const files = (await readdir(operations)).filter((name) =>
      name.endsWith(".json"),
    );
    expect(files).toHaveLength(1);
    return files;
  });
  expect(
    JSON.parse(await readFile(path.join(operations, requests[0]!), "utf8")),
  ).toMatchObject({
    operation: "backup",
    reason: "manual",
    instanceId: "instance-1",
  });
  await vi.waitFor(() => expect(hasRunningBackup()).toBe(false));
});

it.each([429, 500, 503])(
  "does not refuse the admin when Memex Auth answers %i",
  async (status) => {
    const { call } = await setup({
      answerAuth: (response) => response.writeHead(status).end(),
    });
    const response = await call("/api/admin/storage");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "admin_request_failed",
      message: "Memex could not check your session. Try again in a moment.",
    });
  },
);

it("tells an account that is no admin from a foreign origin", async () => {
  const { call, origin } = await setup({
    answerAuth: (response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "reader-1",
          email: "reader@example.com",
          email_confirmed_at: "2026-01-01T00:00:00.000Z",
        }),
      );
    },
  });

  const reader = await call("/api/admin/storage");
  expect(reader.status).toBe(403);
  expect(await reader.json()).toMatchObject({ code: "NOT_INSTANCE_ADMIN" });

  const foreign = await fetch(`${origin}/api/admin/storage`, {
    headers: {
      Authorization: "Bearer valid-token",
      Origin: "https://elsewhere.example",
    },
  });
  expect(foreign.status).toBe(403);
  expect(await foreign.json()).toMatchObject({ code: "ORIGIN_NOT_ALLOWED" });
});

it("refuses a session that Memex Auth refuses", async () => {
  const { call } = await setup({
    answerAuth: (response) => response.writeHead(401).end(),
  });
  const response = await call("/api/admin/storage");
  expect(response.status).toBe(401);
});

it("stops an update check when the client disconnects, and keeps the last result", async () => {
  const requests: ServerResponse[] = [];
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const manifestOrigin = await startServer((_request, response) => {
    requests.push(response);
    if (requests.length === 1) {
      response.writeHead(404).end();
      return;
    }
    response.once("close", () => stopped.resolve());
    started.resolve();
  });
  const { call, send } = await setup({ releaseManifestUrl: manifestOrigin });
  const first: unknown = await (await call("/api/admin/updates")).json();

  const disconnect = send("POST", "/api/admin/updates/check");
  await started.promise;
  await disconnect();
  await stopped.promise;

  expect(await (await call("/api/admin/updates")).json()).toEqual(first);
  expect(requests).toHaveLength(2);
});

it("saves an accepted update choice after the client disconnects", async () => {
  const { root, stateRoot, send } = await setup();
  const preferencesPath = path.join(stateRoot, "update-preferences.json");
  // The save waits on this pipe until the test writes the saved choice to it.
  await promisify(execFile)("mkfifo", [preferencesPath]);

  const disconnect = send("PUT", "/api/admin/updates/preferences", {
    autoUpdates: true,
  });
  const pipe = await open(preferencesPath, "w");
  await disconnect();
  const saved = JSON.stringify({
    schemaVersion: 1,
    autoUpdates: false,
    dismissedVersionsByAdmin: { "admin-2": "1.1.0" },
  });
  const regular = path.join(root, "update-preferences.json");
  await writeFile(regular, saved);
  await rename(regular, preferencesPath);
  await pipe.writeFile(saved);
  await pipe.close();

  await vi.waitFor(async () => {
    expect(JSON.parse(await readFile(preferencesPath, "utf8"))).toEqual({
      schemaVersion: 1,
      autoUpdates: true,
      dismissedVersionsByAdmin: { "admin-2": "1.1.0" },
    });
  });
});

it("queues one performance change when two arrive together", async () => {
  const { stateRoot, call } = await setup();
  const body = {
    preset: "eco",
    values: Object.fromEntries(
      performanceProfiles.settings.map(({ id, values }) => [id, values.eco]),
    ),
  };

  const responses = await Promise.all([
    call("/api/admin/performance", { method: "PUT", body }),
    call("/api/admin/performance", { method: "PUT", body }),
  ]);

  expect(responses.map(({ status }) => status).sort()).toEqual([202, 409]);
  expect(await readdir(path.join(stateRoot, "operations"))).toHaveLength(1);
});

// Root ignores file permissions, so these cases need another user.
it.skipIf(process.getuid?.() === 0).each(["PUT", "GET"])(
  "queues an interrupted performance change at the next %s",
  async (method) => {
    const { stateRoot, call } = await setup();
    const route = "/api/admin/performance";
    const operations = path.join(stateRoot, "operations");
    const eco = {
      preset: "eco",
      values: Object.fromEntries(
        performanceProfiles.settings.map(({ id, values }) => [id, values.eco]),
      ),
    };
    await mkdir(operations);
    await chmod(operations, 0o500);
    const failed = await call(route, { method: "PUT", body: eco });
    expect(failed.ok).toBe(false);
    await chmod(operations, 0o700);

    const next = await call(
      route,
      method === "PUT" ? { method, body: eco } : undefined,
    );

    expect(next.ok).toBe(true);
    const requests = await readdir(operations);
    expect(requests).toHaveLength(1);
    const request = JSON.parse(
      await readFile(path.join(operations, requests[0]!), "utf8"),
    );
    expect(request.values).toEqual(eco.values);
    expect(request.restartServices).toEqual(
      expect.arrayContaining(performanceProfiles.settings[0]!.restartServices),
    );
    expect(await next.json()).toMatchObject({
      current: { preset: "eco" },
      pending: {
        requestId: request.requestId,
        restartServices: request.restartServices,
      },
    });
  },
);

it.skipIf(process.getuid?.() === 0)(
  "warns about an operations folder it cannot read, and reports it once",
  async () => {
    const { stateRoot, call, diagnosticsRuntime } = await setup();
    const operations = path.join(stateRoot, "operations");
    await mkdir(operations);
    await chmod(operations, 0o000);
    onTestFinished(() => chmod(operations, 0o700));

    await call("/api/admin/diagnostics");
    const response = await call("/api/admin/diagnostics");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      checks: {
        operations: {
          ok: false,
          message: "Memex cannot read these operation files: operations",
        },
      },
    });
    // Readiness answers, and the warning is not one of its conditions.
    const readiness = await Effect.runPromise(
      diagnosticsRuntime.publicReadiness(),
    );
    expect(readiness.checks).toHaveProperty("disk");
    expect(readiness.checks).not.toHaveProperty("operations");
    expect(captureBackendSentryException).toHaveBeenCalledWith(
      expect.objectContaining({ code: "EACCES" }),
      { context: "self-hosting:operations-unreadable" },
    );
    expect(captureBackendSentryException).toHaveBeenCalledOnce();
  },
);

it("stops the diagnostics checks when the client disconnects", async () => {
  const started = Promise.withResolvers<void>();
  const onStop = vi.fn();
  const functionsUrl = await startServer((_request, response) => {
    response.once("close", onStop);
    started.resolve();
  });
  const { send } = await setup({ functionsUrl });
  const disconnect = send("GET", "/api/admin/diagnostics");
  await started.promise;
  await disconnect();
  await vi.waitFor(() => expect(onStop).toHaveBeenCalledOnce());
});

it("reports a service that fails its check", async () => {
  const functionsUrl = await startServer((_request, response) =>
    response.writeHead(502).end(),
  );
  const { call } = await setup({ functionsUrl });
  const response = await call("/api/admin/diagnostics");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ready: false,
    checks: {
      disk: { message: expect.stringContaining("1 GiB free") },
      functions: { ok: false, message: "Functions runtime returned 502" },
      migrations: {
        ok: false,
        message: "Migration completion marker is missing",
      },
    },
  });
});

it.each([
  { pathname: "/api/admin/memex-services", service: "answerAuth" },
  { pathname: "/api/admin/diagnostics", service: "functionsUrl" },
  { pathname: "/api/admin/updates", service: "releaseManifestUrl" },
])(
  "stops the $service answer of $pathname that is still arriving",
  async ({ pathname, service }) => {
    const arriving = Promise.withResolvers<void>();
    const onStop = vi.fn();
    const answerSlowly = (response: ServerResponse) => {
      response.once("close", onStop);
      response.writeHead(200, { "content-type": "application/json" });
      response.write("{", () => arriving.resolve());
    };
    const { send } = await setup(
      service === "answerAuth"
        ? { answerAuth: answerSlowly }
        : {
            [service]: await startServer((_request, response) =>
              answerSlowly(response),
            ),
          },
    );
    const disconnect = send("GET", pathname);
    await arriving.promise;
    // The server reads the headers before the client leaves.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await disconnect();
    await vi.waitFor(() => expect(onStop).toHaveBeenCalledOnce());
  },
);

it.each([
  ["PUT", "/api/admin/performance", {}, 400, "invalid_admin_request"],
  ["PUT", "/api/admin/backups", { mode: "tape" }, 400, "admin_request_failed"],
  ["PUT", "/api/admin/storage", undefined, 400, "admin_request_failed"],
  [
    "PUT",
    "/api/admin/storage",
    "x".repeat(17 * 1024),
    413,
    "admin_request_failed",
  ],
  ["DELETE", "/api/admin/storage", {}, 405, "method_not_allowed"],
  ["POST", "/api/admin/unknown", {}, 405, "method_not_allowed"],
  ["PUT", "/api/admin/memex-services", {}, 409, "admin_request_failed"],
  ["POST", "/api/admin/restart", {}, 409, "admin_operation_failed"],
  // These credentials cannot be removed: the call throws.
  ["DELETE", "/api/admin/memex-services", {}, 500, "admin_features_failed"],
])(
  "answers %s %s with a reason when it fails",
  async (method, pathname, body, status, error) => {
    const { call } = await setup();
    const response = await call(pathname, { method, body });
    expect(await response.json()).toMatchObject({ error });
    expect(response.status).toBe(status);
  },
);

it("distinguishes a missing backup directory from a failed listing", async () => {
  const { call, stateRoot } = await setup();
  const route = "/api/admin/backups";
  const missing = await call(route);
  expect(missing.status).toBe(200);
  expect(await missing.json()).toMatchObject({ backups: [] });

  await writeFile(path.join(stateRoot, "backups"), "");
  const failed = await call(route);
  expect(failed.status).toBe(409);
  expect(await failed.json()).toEqual({
    error: "admin_operation_failed",
    message: "Memex could not list the backups.",
  });
});

it("directs Docker admins to Compose instead of the native updater", async () => {
  const { call } = await setup({ dockerIngress: "proxy" });
  expect(await (await call("/api/admin/updates")).json()).toMatchObject({
    state: {
      updateAvailable: false,
      managedBy: "docker",
      error: null,
    },
  });
});
