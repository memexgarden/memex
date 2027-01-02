import { Effect } from "effect";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  AUTH_TEST_ORIGIN as ORIGIN,
  createPgliteAuthHarness,
} from "../storage/test-memex-auth-pglite";

const FUNCTIONS_ORIGIN = "http://127.0.0.1:18085";

const createHarness = (
  opts: Omit<Parameters<typeof createPgliteAuthHarness>[0], "runEffect"> = {},
) => createPgliteAuthHarness({ ...opts, runEffect: Effect.runPromise });

function mockInviteResolver(
  handler: (key: string) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${FUNCTIONS_ORIGIN}/api/v1/functions/resolve-shared-invite`) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { key?: string };
      return handler(body.key ?? "");
    }
    throw new Error(`Unexpected fetch in test: ${url}`);
  }) as typeof fetch;
}

describe("self-hosted sign-up policy edge cases", () => {
  it("still detects a configured admin when a concurrent update leaves the CTE empty", async () => {
    const harness = await createHarness({ adminEmails: "owner@example.com" });
    await harness.createAdminUser(
      "owner@example.com",
      "owner-password-123",
      {},
    );

    // Simulates Read Committed Tx 2: UPDATE skips the already-updated row while
    // the statement snapshot still sees the pre-marker row.
    await harness.db.exec(`
      CREATE FUNCTION memex_auth.skip_concurrent_update() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER skip_concurrent_update_trigger
        BEFORE UPDATE ON memex_auth."user"
        FOR EACH ROW EXECUTE FUNCTION memex_auth.skip_concurrent_update();
    `);

    const settings = await harness.request("/settings");
    expect(settings.status).toBe(200);
    expect(await settings.json()).toMatchObject({ sign_up_open: false });
  });

  it.each(["first admin", "setting change", "corrupt setting"])(
    "rejects OAuth creation after %s during exchange with one pool connection",
    async (change) => {
      const harness = await createHarness({
        adminEmails: change === "first admin" ? "" : "admin@example.com",
        withEnvFile: true,
      });
      if (change !== "first admin") {
        await harness.createAdminUser(
          "admin@example.com",
          "admin-password-123",
        );
        await harness.setSignUpSetting(JSON.stringify({ allowSignUp: true }));
      }

      const encode = (value: object) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const idToken = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
        sub: "google-race-1",
        email: "race@example.com",
        email_verified: true,
        name: "Race User",
      })}.signature`;

      vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
        const target = String(input instanceof Request ? input.url : input);
        if (target.startsWith("https://oauth2.googleapis.com/token")) {
          if (change === "first admin") {
            await harness.createAdminUser();
          } else {
            await harness.setSignUpSetting(
              change === "corrupt setting"
                ? "{corrupt"
                : JSON.stringify({ allowSignUp: false }),
            );
          }
          return Response.json({
            access_token: "google-access-token",
            id_token: idToken,
            token_type: "Bearer",
            expires_in: 3600,
          });
        }
        throw new Error(`Unexpected external fetch in test: ${target}`);
      });
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });

      const authorize = await harness.request(
        `/authorize?provider=google&redirect_to=${encodeURIComponent(`${ORIGIN}/auth`)}`,
      );
      const state = new URL(
        authorize.headers.get("location")!,
      ).searchParams.get("state");
      const cookie = authorize.headers
        .getSetCookie()
        .map((entry) => entry.split(";")[0])
        .join("; ");
      const callback = await harness.request(
        `/callback?code=provider-code&state=${encodeURIComponent(state!)}`,
        { headers: { cookie } },
      );
      expect(callback.status).toBe(303);
      const hash = new URLSearchParams(
        new URL(callback.headers.get("location")!).hash.slice(1),
      );
      expect(hash.get("error")).toBe(
        change === "corrupt setting"
          ? "service_unavailable"
          : "signup_disabled",
      );

      const users = await harness.db.query<{ email: string }>(
        'SELECT email FROM memex_auth."user"',
      );
      expect(users.rows).toEqual([{ email: "admin@example.com" }]);
    },
  );

  it("distinguishes missing routes and generic errors from a resolver key error", async () => {
    const harness = await createHarness({
      adminEmails: "admin@example.com",
      serverlessFunctionsOrigin: FUNCTIONS_ORIGIN,
      fetchFn: mockInviteResolver((key) => {
        if (key === "missing-function") {
          return Response.json(
            {
              error: "function_not_found",
              message: "Function route not found",
            },
            { status: 404 },
          );
        }
        if (key === "generic-400") {
          return Response.json({ error: "Bad request" }, { status: 400 });
        }
        if (key === "empty-key") {
          return Response.json(
            {
              error: "Shared invite key is required",
              message: "Shared invite key is required",
              errorCode: "SHARED_INVITE_KEY_REQUIRED",
            },
            { status: 400 },
          );
        }
        throw new Error("Unexpected transport failure case");
      }),
    });
    await harness.createAdminUser("admin@example.com", "admin-password-123");

    const missingFn = await harness.request("/signup", {
      method: "POST",
      body: { shared_invite_key: "missing-function" },
    });
    expect(missingFn.status).toBe(503);
    expect(await missingFn.json()).toMatchObject({
      code: "service_unavailable",
    });

    const generic400 = await harness.request("/signup", {
      method: "POST",
      body: { shared_invite_key: "generic-400" },
    });
    expect(generic400.status).toBe(503);
    expect(await generic400.json()).toMatchObject({
      code: "service_unavailable",
    });

    const requiredKey = await harness.request("/signup", {
      method: "POST",
      body: { shared_invite_key: "empty-key" },
    });
    expect(requiredKey.status).toBe(403);
    expect(await requiredKey.json()).toMatchObject({ code: "signup_disabled" });
  });

  it("returns 503 when session lookup fails on conversion routes instead of skipping the guest check", async () => {
    const harness = await createHarness({ adminEmails: "admin@example.com" });
    await harness.createAdminUser("admin@example.com", "admin-password-123");

    const noSession = await harness.auth.handler(
      new Request(`${ORIGIN}/api/auth/link-social`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          authorization: "Bearer invalid-token.signature",
        },
        body: JSON.stringify({ provider: "google" }),
      }),
    );
    expect(noSession.status).toBe(401);

    const originalQuery = harness.pool.query;
    const originalConnect = harness.pool.connect;
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    let failSessionRead = false;
    const checkSessionFailure = (textOrConfig: unknown) => {
      const sql =
        typeof textOrConfig === "string"
          ? textOrConfig
          : (textOrConfig as { text: string }).text;
      if (failSessionRead && /"session"/i.test(sql)) {
        throw new Error("Database connection lost");
      }
    };
    harness.pool.query = async (textOrConfig: unknown, values?: unknown[]) => {
      checkSessionFailure(textOrConfig);
      return originalQuery(textOrConfig, values);
    };
    harness.pool.connect = async () => {
      const client = await originalConnect();
      return {
        ...client,
        query: async (textOrConfig: unknown, values?: unknown[]) => {
          checkSessionFailure(textOrConfig);
          return client.query(textOrConfig, values);
        },
      };
    };
    try {
      const login = await harness.request("/token?grant_type=password", {
        method: "POST",
        body: { email: "admin@example.com", password: "admin-password-123" },
      });
      const { refresh_token } = (await login.json()) as {
        refresh_token: string;
      };
      failSessionRead = true;
      const failedRead = await harness.auth.handler(
        new Request(`${ORIGIN}/api/auth/link-social`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            authorization: `Bearer ${refresh_token}`,
          },
          body: JSON.stringify({ provider: "google" }),
        }),
      );
      expect(failedRead.status).toBe(503);
      expect(await failedRead.json()).toMatchObject({
        code: "SERVICE_UNAVAILABLE",
      });
    } finally {
      failSessionRead = false;
      harness.pool.query = originalQuery;
      harness.pool.connect = originalConnect;
      consoleError.mockRestore();
    }
  });
});
