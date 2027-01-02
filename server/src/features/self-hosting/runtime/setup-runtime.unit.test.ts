import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { InstanceSetupStorage } from "../storage/instance-setup-storage";
import type { SelfHostedServerConfig } from "./config";
import { createInstanceAuthAdminService } from "./instance-auth-service";
import { createProviderVerification } from "./provider-verification";
import { createSetupRuntime } from "./setup-runtime";

const ADMIN = { email: "admin@example.com", password: "a-long-password" };
const GITHUB = {
  provider: "github",
  clientId: "github-client",
  clientSecret: "github-secret",
};
const FEATURES = {
  socialProviderMode: "disabled",
  githubClientId: GITHUB.clientId,
  githubClientSecret: GITHUB.clientSecret,
};

async function startServer(handler: RequestListener): Promise<string> {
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

/** Holds one request to Memex Auth until the test lets it continue. */
type Hold = { arrived: () => void; answer: Promise<void> };

type AuthAnswer = { status: number; body: unknown };

/** The real setup routes, files and Auth calls on a temporary installation. */
async function setup({
  initialEnv = "",
  adminEmails = [] as string[],
  authAnswers = {} as Record<string, AuthAnswer>,
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "memex-setup-runtime-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const stateRoot = path.join(root, "state");
  const envPath = path.join(root, "memex.env");
  await mkdir(stateRoot);
  await writeFile(envPath, initialEnv);

  const authCalls: string[] = [];
  const authBodies: Record<string, unknown[]> = {};
  const holds = new Map<string, Hold>();
  const abortedAuthCalls: string[] = [];
  const auth = await startServer((request: IncomingMessage, response) => {
    const call = `${request.method} ${new URL(request.url!, "http://auth").pathname.split("/").at(-1)}`;
    authCalls.push(call);
    response.once("close", () => {
      if (!response.writableFinished) abortedAuthCalls.push(call);
    });
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.once("end", () => {
      if (chunks.length) {
        try {
          (authBodies[call] ??= []).push(
            JSON.parse(Buffer.concat(chunks).toString("utf8")),
          );
        } catch {
          // Ignore non-JSON bodies.
        }
      }
      const hold = holds.get(call);
      hold?.arrived();
      void Promise.resolve(hold?.answer).then(() =>
        answerAuth(call, response, authAnswers[call]),
      );
    });
  });
  const config = {
    allowedCorsOrigins: [],
    allowedExtensionOrigins: [],
    adminEmails,
    upstreams: { auth },
    discovery: {
      publicOrigin: "http://127.0.0.1",
      publishableKey: "pub-key",
      capabilities: { oauthProviders: [] },
    },
  } as unknown as SelfHostedServerConfig;
  const storage = new InstanceSetupStorage({
    stateRoot,
    envPath,
    database: {} as never,
  });
  const authAdmin = createInstanceAuthAdminService(config, "service-key");
  const restart = vi.fn((): Effect.Effect<void, unknown> => Effect.void);
  const runtime = createSetupRuntime({
    config,
    storage,
    authAdmin,
    providerVerification: createProviderVerification(authAdmin),
    restartService: { restart, managedBySystemd: () => Effect.succeed(false) },
  });
  const origin = await startServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void runtime.handle({ request, response, url });
  });
  const headers = { Authorization: "Bearer valid-token" };
  const call = async (method: string, pathname: string, body?: unknown) => {
    const response = await fetch(`${origin}/api/setup/${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  /** Sends a request and drops its connection while Auth holds `authCall`. */
  const leaveDuring = async (
    authCall: string,
    [method, pathname, body]: [string, string, unknown?],
  ) => {
    const arrived = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    holds.set(authCall, { arrived: arrived.resolve, answer: answer.promise });
    const request = httpRequest(`${origin}/api/setup/${pathname}`, {
      method,
      headers,
    });
    request.on("error", () => undefined);
    request.end(body === undefined ? undefined : JSON.stringify(body));
    await arrived.promise;
    request.destroy();
    return () => {
      holds.delete(authCall);
      answer.resolve();
    };
  };
  return {
    origin,
    storage,
    restart,
    authCalls,
    authBodies,
    abortedAuthCalls,
    call,
    leaveDuring,
    readEnv: () => readFile(envPath, "utf8"),
  };
}

function answerAuth(
  call: string,
  response: ServerResponse,
  answer?: AuthAnswer,
) {
  const answers: Record<string, unknown> = {
    "GET settings": {
      memex_auth_provider: "better-auth",
      sign_up_open: true,
    },
    "GET user": {
      id: "admin-1",
      email: ADMIN.email,
      email_confirmed_at: "2026-01-01T00:00:00.000Z",
    },
    "POST users": { id: "admin-1" },
    "PUT admin-1": { id: "admin-1" },
    "POST setup-provider-verification": {
      id: "check-1",
      url: "https://github.com/login/oauth/authorize",
    },
    "GET setup-provider-verification": { status: "verified" },
  };
  response.writeHead(answer?.status ?? 200, {
    "content-type": "application/json",
  });
  response.end(JSON.stringify(answer?.body ?? answers[call]));
}

it("requires the installer's private link for the first public claim and retires it with the admin", async () => {
  const token = randomBytes(32).toString("base64url");
  const { origin, call, authCalls, readEnv } = await setup({
    initialEnv: `MEMEX_SETUP_TOKEN=${token}\n`,
  });
  const start = (value: string) =>
    fetch(`${origin}/api/setup/start?token=${value}`, { redirect: "manual" });
  const claim = (cookie: string, input = ADMIN) =>
    fetch(`${origin}/api/setup/admin`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(input),
    });

  expect(JSON.stringify(await call("GET", "state"))).not.toContain(token);
  const refused = await call("POST", "admin", ADMIN);
  expect(refused.status).toBe(403);
  expect(refused.body.message).toContain(
    "sudo /opt/memex/current/bin/memex setup",
  );
  const wrong = await start(randomBytes(32).toString("base64url"));
  expect(wrong.status).toBe(403);
  expect(wrong.headers.has("set-cookie")).toBe(false);
  const link = await start(token);
  expect(link.status).toBe(303);
  expect(link.headers.get("location")).toBe("/get-started");
  expect(link.headers.get("referrer-policy")).toBe("no-referrer");
  expect(link.headers.get("cache-control")).toBe("no-store");
  const setCookie = link.headers.get("set-cookie")!;
  expect(setCookie).not.toContain(token);
  expect(setCookie).toContain("Path=/api/setup/admin");
  expect(setCookie).toContain("HttpOnly");
  expect(setCookie).toContain("Secure");
  expect(setCookie).toContain("SameSite=Strict");
  const [cookie] = setCookie.split(";");
  const [name] = cookie.split("=");
  expect((await claim(`${name}=${token}`)).status).toBe(403);
  expect((await claim(cookie, { ...ADMIN, password: "" })).status).toBe(400);
  expect(authCalls).toEqual(["GET settings"]);
  expect(await readEnv()).toContain(token);
  const claimed = await claim(cookie);
  expect(claimed.status).toBe(201);
  expect(claimed.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(await readEnv()).not.toContain(token);
  expect(await readEnv()).toContain(ADMIN.email);
  expect((await start(token)).status).toBe(403);
  expect((await claim(cookie)).status).toBe(409);
  expect(authCalls).toEqual(["GET settings", "POST users"]);
});

it("sets up an instance from its admin to its sign-up provider", async () => {
  const { call, readEnv, restart } = await setup();

  expect((await call("GET", "state")).body).toMatchObject({
    needsAdmin: true,
    instanceSetupPending: false,
  });
  expect(await call("POST", "admin", ADMIN)).toEqual({
    status: 201,
    body: { email: ADMIN.email },
  });
  expect((await call("POST", "features", FEATURES)).status).toBe(400);
  expect((await call("POST", "provider-verification", GITHUB)).body.id).toBe(
    "check-1",
  );
  expect(await call("GET", "provider-verification?id=check-1")).toEqual({
    status: 200,
    body: { status: "verified" },
  });
  expect(await call("POST", "features", FEATURES)).toEqual({
    status: 202,
    body: { restarting: true },
  });

  expect(restart).toHaveBeenCalledTimes(1);
  expect(await readEnv()).toContain(GITHUB.clientId);
  expect((await call("GET", "state")).status).toBe(503);
  expect((await call("GET", "unknown")).status).toBe(404);
});

it.each([
  { mode: "memex", pending: true },
  { mode: "public", pending: false },
])(
  "keeps the correct setup step after claiming an instance in $mode mode",
  async ({ mode, pending }) => {
    const initialEnv = `MEMEX_SOCIAL_PROVIDER_MODE=${mode}`;
    const { call, readEnv } = await setup({ initialEnv: initialEnv + "\n" });
    expect((await call("POST", "admin", ADMIN)).status).toBe(201);
    expect((await call("GET", "state")).body).toMatchObject({
      needsAdmin: false,
      instanceSetupPending: pending,
    });
    expect(await readEnv()).toContain(initialEnv);
  },
);

const EXISTING_ACCOUNT = {
  "POST users": { status: 422, body: { message: "Email already registered" } },
  "POST logout": { status: 200, body: {} },
};

it("makes an existing account the admin when its password is right", async () => {
  const { authCalls, authBodies, call, readEnv } = await setup({
    authAnswers: {
      ...EXISTING_ACCOUNT,
      "POST token": {
        status: 200,
        body: {
          access_token: "token",
          user: {
            id: "admin-1",
            email_confirmed_at: "2026-01-01T00:00:00.000Z",
          },
        },
      },
    },
  });

  expect((await call("POST", "admin", ADMIN)).status).toBe(201);
  expect(await readEnv()).toContain(ADMIN.email);
  expect(authCalls).toEqual([
    "POST users",
    "POST token",
    "POST logout",
    "PUT admin-1",
  ]);
  expect(authBodies["PUT admin-1"]).toEqual([
    { user_metadata: { selfHostedAdmin: true } },
  ]);
});

it.each([
  { authStatus: 400, status: 409, error: "setup_request_failed" },
  { authStatus: 503, status: 502, error: "setup_failed" },
])(
  "does not make an existing account the admin when its sign-in gives $authStatus",
  async ({ authStatus, status, error }) => {
    const { call, readEnv } = await setup({
      authAnswers: {
        ...EXISTING_ACCOUNT,
        "POST token": { status: authStatus, body: {} },
      },
    });

    expect(await call("POST", "admin", ADMIN)).toMatchObject({
      status,
      body: { error },
    });
    expect(await readEnv()).toBe("");
  },
);

it("makes one admin when the browser leaves during the claim", async () => {
  const { authCalls, call, leaveDuring, readEnv, storage } = await setup();

  const continueAuth = await leaveDuring("POST users", [
    "POST",
    "admin",
    ADMIN,
  ]);
  expect((await call("POST", "admin", ADMIN)).status).toBe(409);
  continueAuth();

  await expect.poll(readEnv).toContain(ADMIN.email);
  expect(await Effect.runPromise(storage.isInstanceSetupPending())).toBe(true);
  expect((await call("POST", "admin", ADMIN)).status).toBe(409);
  expect(authCalls).toEqual(["POST users"]);
});

it("keeps the settings step open when the restart fails", async () => {
  const { call, restart, storage } = await setup();
  await call("POST", "admin", ADMIN);
  restart.mockReturnValueOnce(Effect.fail(new Error("no launcher")));

  const failed = await call("POST", "features", {
    socialProviderMode: "disabled",
    openRouterApiKey: "key",
  });

  expect(failed).toMatchObject({
    status: 500,
    body: { error: "setup_restart_failed" },
  });
  expect(await Effect.runPromise(storage.isInstanceSetupPending())).toBe(true);
});

it("names the reason when an account may not change the setup", async () => {
  const { call, origin } = await setup({ adminEmails: ["other@example.com"] });

  expect(await call("POST", "features", {})).toMatchObject({
    status: 403,
    body: { error: "setup_request_failed", code: "NOT_INSTANCE_ADMIN" },
  });
  const foreign = await fetch(`${origin}/api/setup/state`, {
    headers: { Origin: "https://elsewhere.example" },
  });
  expect(foreign.status).toBe(403);
  expect(await foreign.json()).toMatchObject({ code: "ORIGIN_NOT_ALLOWED" });
});

it("stops the provider status check when the browser leaves", async () => {
  const { abortedAuthCalls, call, leaveDuring } = await setup({
    adminEmails: [ADMIN.email],
  });
  await call("POST", "provider-verification", GITHUB);

  await leaveDuring("GET setup-provider-verification", [
    "GET",
    "provider-verification?id=check-1",
  ]);

  await expect
    .poll(() => abortedAuthCalls)
    .toEqual(["GET setup-provider-verification"]);
});

it("reports Memex Auth sign_up_open in setup state without local guesses and surfaces 503 failures", async () => {
  const openWithAdminConfigured = await setup({
    adminEmails: [ADMIN.email],
    authAnswers: {
      "GET settings": {
        status: 200,
        body: { memex_auth_provider: "better-auth", sign_up_open: true },
      },
    },
  });
  expect(await openWithAdminConfigured.call("GET", "state")).toMatchObject({
    status: 200,
    body: { needsAdmin: false, signUpOpen: true },
  });

  const closed = await setup({
    adminEmails: [ADMIN.email],
    authAnswers: {
      "GET settings": {
        status: 200,
        body: { memex_auth_provider: "better-auth", sign_up_open: false },
      },
    },
  });
  expect(await closed.call("GET", "state")).toMatchObject({
    status: 200,
    body: { needsAdmin: false, signUpOpen: false },
  });

  const unavailable = await setup({
    adminEmails: [ADMIN.email],
    authAnswers: {
      "GET settings": {
        status: 503,
        body: { code: "service_unavailable", message: "Unavailable" },
      },
    },
  });
  const unavailableAnswer = await unavailable.call("GET", "state");
  expect(unavailableAnswer).toMatchObject({
    status: 503,
    body: { error: "setup_request_failed" },
  });
  expect(unavailableAnswer.body.message).toMatch(/sign-up/i);
  expect(unavailableAnswer.body.message).not.toMatch(/session/i);
});
