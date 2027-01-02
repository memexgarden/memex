import { createHash } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  AUTH_TEST_ORIGIN as ORIGIN,
  createPgliteAuthHarness,
  stubGoogleOAuth,
} from "../storage/test-memex-auth-pglite";

const SIGNUP_CLOSED_CODE = "signup_disabled";
const SIGNUP_CLOSED_MESSAGE =
  "Sign-up is closed on this server. Ask the administrator to open it.";
const SERVICE_UNAVAILABLE_CODE = "service_unavailable";
const FUNCTIONS_ORIGIN = "http://127.0.0.1:18085";

const createHarness = (
  opts: Omit<Parameters<typeof createPgliteAuthHarness>[0], "runEffect"> = {},
) => createPgliteAuthHarness({ ...opts, runEffect: Effect.runPromise });

describe("self-hosted sign-up closure in Memex Auth", () => {
  it("completes the first email and OAuth sign-ups on a one-connection pool", async () => {
    const emailHarness = await createHarness({
      adminEmails: "first@example.com",
    });
    const firstEmail = await emailHarness.request("/signup", {
      method: "POST",
      body: { email: "first@example.com", password: "first-password-123" },
    });
    expect(firstEmail.status).toBe(200);

    const oauthHarness = await createHarness({
      adminEmails: "oauth-admin@example.com",
    });
    stubGoogleOAuth({
      sub: "google-first-admin",
      email: "oauth-admin@example.com",
      name: "OAuth Admin",
    });
    const authorize = await oauthHarness.request(
      `/authorize?provider=google&redirect_to=${encodeURIComponent(`${ORIGIN}/auth`)}`,
    );
    const state = new URL(authorize.headers.get("location")!).searchParams.get(
      "state",
    );
    const cookie = authorize.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    const callback = await oauthHarness.request(
      `/callback?code=provider-code&state=${encodeURIComponent(state!)}`,
      { headers: { cookie } },
    );
    expect(callback.status).toBe(303);
    expect(
      new URLSearchParams(
        new URL(callback.headers.get("location")!).hash.slice(1),
      ).get("access_token"),
    ).toBeTruthy();
  });

  it("refuses every public creation path once the admin exists without revealing existing emails", async () => {
    const harness = await createHarness({
      adminEmails: "admin@example.com",
    });
    await harness.createAdminUser("admin@example.com", "admin-password-123");

    const newEmail = await harness.request("/signup", {
      method: "POST",
      body: { email: "stranger@example.com", password: "a-long-password-123" },
    });
    expect(newEmail.status).toBe(403);
    expect(await newEmail.json()).toEqual({
      code: SIGNUP_CLOSED_CODE,
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const existingEmail = await harness.request("/signup", {
      method: "POST",
      body: { email: "admin@example.com", password: "different-password-123" },
    });
    expect(existingEmail.status).toBe(403);
    expect(await existingEmail.json()).toEqual({
      code: SIGNUP_CLOSED_CODE,
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const anon = await harness.request("/signup", {
      method: "POST",
      body: {},
    });
    expect(anon.status).toBe(403);
    expect(await anon.json()).toEqual({
      code: SIGNUP_CLOSED_CODE,
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const phone = await harness.request("/signup", {
      method: "POST",
      body: { phone: "+15551234567", password: "a-long-password-123" },
    });
    expect(phone.status).toBe(403);
    expect(await phone.json()).toEqual({
      code: SIGNUP_CLOSED_CODE,
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const otp = await harness.request("/otp", {
      method: "POST",
      body: { email: "stranger@example.com" },
    });
    expect(otp.status).toBe(422);

    const nativeEmail = await harness.auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          name: "Stranger",
          email: "native@example.com",
          password: "a-long-password-123",
        }),
      }),
    );
    expect(nativeEmail.status).toBe(403);
    expect(await nativeEmail.json()).toMatchObject({
      code: "SIGNUP_DISABLED",
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const nativeAnon = await harness.auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/anonymous`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({}),
      }),
    );
    expect(nativeAnon.status).toBe(403);

    stubGoogleOAuth({
      sub: "google-stranger-1",
      email: "oauth-stranger@example.com",
      name: "OAuth Stranger",
    });
    const authorize = await harness.request(
      `/authorize?provider=google&redirect_to=${encodeURIComponent(`${ORIGIN}/auth`)}`,
    );
    expect(authorize.status).toBe(303);
    const state = new URL(authorize.headers.get("location")!).searchParams.get(
      "state",
    );
    const cookie = authorize.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    const callback = await harness.request(
      `/callback?code=provider-code&state=${encodeURIComponent(state!)}`,
      { headers: { cookie } },
    );
    expect(callback.status).toBe(303);
    const targetHash = new URLSearchParams(
      new URL(callback.headers.get("location")!).hash.slice(1),
    );
    expect(targetHash.get("error")).toBe(SIGNUP_CLOSED_CODE);
    expect(targetHash.get("error_description")).toBe(SIGNUP_CLOSED_MESSAGE);

    const verifier = "a".repeat(43);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const pkceAuthorize = await harness.request(
      `/authorize?provider=google&redirect_to=${encodeURIComponent(`${ORIGIN}/auth`)}&code_challenge=${challenge}&code_challenge_method=S256`,
    );
    const pkceState = new URL(
      pkceAuthorize.headers.get("location")!,
    ).searchParams.get("state");
    const pkceCookie = pkceAuthorize.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    const pkceCallback = await harness.request(
      `/callback?code=provider-code&state=${encodeURIComponent(pkceState!)}`,
      { headers: { cookie: pkceCookie } },
    );
    const authCode = new URL(
      pkceCallback.headers.get("location")!,
    ).searchParams.get("code");
    const redeemed = await harness.request("/token?grant_type=pkce", {
      method: "POST",
      body: { auth_code: authCode, code_verifier: verifier },
    });
    expect(redeemed.status).toBe(403);
    expect(await redeemed.json()).toEqual({
      code: SIGNUP_CLOSED_CODE,
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const users = await harness.db.query<{ email: string }>(
      'SELECT email FROM memex_auth."user"',
    );
    expect(users.rows).toEqual([{ email: "admin@example.com" }]);
  });

  it("refuses guest conversion after the administrator closes sign-up", async () => {
    const harness = await createHarness();
    const guestSignIn = await harness.request("/signup", {
      method: "POST",
      body: {},
    });
    expect(guestSignIn.status).toBe(200);
    const guestSession = (await guestSignIn.json()) as {
      access_token: string;
      refresh_token: string;
      user: { is_anonymous: boolean };
    };
    expect(guestSession.user.is_anonymous).toBe(true);
    await harness.createAdminUser();

    const claimEmailPassword = await harness.request("/user", {
      method: "PUT",
      headers: { authorization: `Bearer ${guestSession.access_token}` },
      body: { email: "guest@example.com", password: "guest-password-123" },
    });
    expect(claimEmailPassword.status).toBe(403);
    expect(await claimEmailPassword.json()).toEqual({
      code: SIGNUP_CLOSED_CODE,
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const claimEmailOnly = await harness.request("/user", {
      method: "PUT",
      headers: { authorization: `Bearer ${guestSession.access_token}` },
      body: { email: "guest@example.com" },
    });
    expect(claimEmailOnly.status).toBe(403);
    expect(await claimEmailOnly.json()).toEqual({
      code: SIGNUP_CLOSED_CODE,
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const linkOAuth = await harness.request(
      `/user/identities/authorize?provider=google&redirect_to=${encodeURIComponent(`${ORIGIN}/auth`)}`,
      { headers: { authorization: `Bearer ${guestSession.access_token}` } },
    );
    expect(linkOAuth.status).toBe(403);
    expect(await linkOAuth.json()).toEqual({
      code: SIGNUP_CLOSED_CODE,
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const nativeLink = await harness.auth.handler(
      new Request(`${ORIGIN}/api/auth/link-social`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          authorization: `Bearer ${guestSession.refresh_token}`,
        },
        body: JSON.stringify({ provider: "google" }),
      }),
    );
    expect(nativeLink.status).toBe(403);
    expect(await nativeLink.json()).toMatchObject({
      code: "SIGNUP_DISABLED",
      message: SIGNUP_CLOSED_MESSAGE,
    });

    const timeZoneOnly = await harness.request("/user", {
      method: "PUT",
      headers: { authorization: `Bearer ${guestSession.access_token}` },
      body: { data: { memex_client_time_zone: "UTC" } },
    });
    expect(timeZoneOnly.status).toBe(200);
  });

  it("lets existing accounts sign in, reset passwords, link providers, change email, use sign-in links, and keeps admin creation working", async () => {
    const sendResetPassword = vi.fn(async () => {});
    const sendVerificationEmail = vi.fn(async () => {});
    const harness = await createHarness({
      adminEmails: "admin@example.com",
      sendResetPassword,
      sendVerificationEmail,
    });
    await harness.createAdminUser("admin@example.com", "admin-password-123");

    const login = await harness.request("/token?grant_type=password", {
      method: "POST",
      body: { email: "admin@example.com", password: "admin-password-123" },
    });
    expect(login.status).toBe(200);
    const session = (await login.json()) as { access_token: string };

    const issuedLink = await harness.request("/sign-in-link", {
      method: "POST",
      headers: { authorization: `Bearer ${session.access_token}` },
    });
    expect(issuedLink.status).toBe(200);
    const { url: linkUrl } = (await issuedLink.json()) as { url: string };
    const linkToken = new URLSearchParams(new URL(linkUrl).hash.slice(1)).get(
      "token",
    );
    const exchanged = await harness.request(
      "/token?grant_type=one_time_token",
      {
        method: "POST",
        body: { token: linkToken },
      },
    );
    expect(exchanged.status).toBe(200);

    const recover = await harness.request("/recover", {
      method: "POST",
      body: { email: "admin@example.com" },
    });
    expect(recover.status).toBe(200);
    expect(sendResetPassword).toHaveBeenCalledOnce();

    stubGoogleOAuth({
      sub: "google-admin-1",
      email: "admin@example.com",
      name: "Admin",
    });
    const linkStart = await harness.request(
      `/user/identities/authorize?provider=google&redirect_to=${encodeURIComponent(`${ORIGIN}/auth`)}`,
      { headers: { authorization: `Bearer ${session.access_token}` } },
    );
    expect(linkStart.status).toBe(200);
    const { url: authorizeUrl } = (await linkStart.json()) as { url: string };
    const linkState = new URL(authorizeUrl).searchParams.get("state");
    const linkCookie = linkStart.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    const linkDone = await harness.request(
      `/callback?code=provider-code&state=${encodeURIComponent(linkState!)}`,
      { headers: { cookie: linkCookie } },
    );
    expect(linkDone.status).toBe(303);
    expect(
      new URLSearchParams(
        new URL(linkDone.headers.get("location")!).hash.slice(1),
      ).get("access_token"),
    ).toBeTruthy();

    const oauthLoginStart = await harness.request(
      `/authorize?provider=google&redirect_to=${encodeURIComponent(`${ORIGIN}/auth`)}`,
    );
    const oauthState = new URL(
      oauthLoginStart.headers.get("location")!,
    ).searchParams.get("state");
    const oauthCookie = oauthLoginStart.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    const oauthLoginDone = await harness.request(
      `/callback?code=provider-code&state=${encodeURIComponent(oauthState!)}`,
      { headers: { cookie: oauthCookie } },
    );
    expect(
      new URLSearchParams(
        new URL(oauthLoginDone.headers.get("location")!).hash.slice(1),
      ).get("access_token"),
    ).toBeTruthy();

    const emailChange = await harness.request("/user", {
      method: "PUT",
      headers: { authorization: `Bearer ${session.access_token}` },
      body: { email: "admin-renamed@example.com" },
    });
    expect(emailChange.status).toBe(200);
    expect(sendVerificationEmail).toHaveBeenCalledOnce();

    const adminCreated = await harness.request("/admin/users", {
      method: "POST",
      headers: { authorization: `Bearer ${harness.adminKey}` },
      body: {
        email: "invited@example.com",
        password: "invited-password-123",
        email_confirm: true,
      },
    });
    expect(adminCreated.status).toBe(200);
  });

  it("remembers a claimed admin durably, returns 503 when dependencies fail, and reopens when switched on", async () => {
    const harness = await createHarness({
      adminEmails: "",
      withEnvFile: true,
      serverlessFunctionsOrigin: FUNCTIONS_ORIGIN,
      fetchFn: async () => Response.json({ error: "Down" }, { status: 503 }),
    });
    await harness.createAdminUser(
      "owner@example.com",
      "owner-password-123",
      {},
    );
    expect(await (await harness.request("/settings")).json()).toMatchObject({
      sign_up_open: true,
    });

    await writeFile(harness.envFile!, "MEMEX_ADMIN_EMAILS=owner@example.com\n");
    expect(await (await harness.request("/settings")).json()).toMatchObject({
      sign_up_open: false,
    });

    // Clearing MEMEX_ADMIN_EMAILS must not reopen sign-up once an admin was seen.
    await writeFile(harness.envFile!, "MEMEX_ADMIN_EMAILS=\n");
    expect(await (await harness.request("/settings")).json()).toMatchObject({
      sign_up_open: false,
    });

    const inviteOutage = await harness.request("/signup", {
      method: "POST",
      body: { shared_invite_key: "valid-token" },
    });
    expect(inviteOutage.status).toBe(503);
    expect(await inviteOutage.json()).toMatchObject({
      code: SERVICE_UNAVAILABLE_CODE,
    });

    await harness.setSignUpSetting("{broken json");
    const corruptSettings = await harness.request("/settings");
    expect(corruptSettings.status).toBe(503);
    expect(await corruptSettings.json()).toMatchObject({
      code: SERVICE_UNAVAILABLE_CODE,
    });
    const corruptSignup = await harness.request("/signup", {
      method: "POST",
      body: { email: "second@example.com", password: "second-password-123" },
    });
    expect(corruptSignup.status).toBe(503);
    expect(await corruptSignup.json()).toMatchObject({
      code: SERVICE_UNAVAILABLE_CODE,
    });
    expect(harness.logger.warn).toHaveBeenCalled();

    await harness.setSignUpSetting(JSON.stringify({ allowSignUp: false }));
    await rm(harness.envFile!);
    const missingEnvFile = await harness.request("/signup", {
      method: "POST",
      body: { email: "second@example.com", password: "second-password-123" },
    });
    expect(missingEnvFile.status).toBe(503);
    expect(await missingEnvFile.json()).toMatchObject({
      code: SERVICE_UNAVAILABLE_CODE,
    });

    await harness.setSignUpSetting(JSON.stringify({ allowSignUp: true }));
    expect((await harness.request("/settings")).status).toBe(503);
    await writeFile(harness.envFile!, "MEMEX_ADMIN_EMAILS=owner@example.com\n");
    expect(await (await harness.request("/settings")).json()).toMatchObject({
      sign_up_open: true,
    });

    const reopened = await harness.request("/signup", {
      method: "POST",
      body: { email: "second@example.com", password: "second-password-123" },
    });
    expect(reopened.status).toBe(200);
  });

  it("leaves hosted Memex and local runtime mode unchanged", async () => {
    const hosted = await createHarness({
      selfHosted: false,
      adminEmails: "admin@example.com",
    });
    await hosted.createAdminUser("admin@example.com", "admin-password-123");
    await hosted.setSignUpSetting(JSON.stringify({ allowSignUp: false }));

    expect(
      (
        await hosted.request("/signup", {
          method: "POST",
          body: {
            email: "hosted-user@example.com",
            password: "hosted-password-123",
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (await hosted.request("/signup", { method: "POST", body: {} })).status,
    ).toBe(200);

    const local = await createHarness({
      selfHosted: true,
      runtimeMode: "local",
      adminEmails: "admin@example.com",
    });
    await local.createAdminUser("admin@example.com", "admin-password-123");
    await local.setSignUpSetting(JSON.stringify({ allowSignUp: false }));

    expect(
      (
        await local.request("/signup", {
          method: "POST",
          body: {
            email: "local-user@example.com",
            password: "local-password-123",
          },
        })
      ).status,
    ).toBe(200);
  });
});
