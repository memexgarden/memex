import { Effect } from "effect";
import { Pool } from "pg";
import { expect, it, onTestFinished } from "vitest";
import { MEMEX_API_KEY_HEADER } from "@app/common/features/core/utils/public-endpoints";
import type { CreateSharedSearchScopeOutput } from "@app/common/features/sharing/types";
import {
  initializeUser,
  initializeUserOptions,
} from "../../auth/handlers/initialize-user";
import { createTestBackend } from "../../core/tests/api";
import { createSharingCaller } from "../../sharing/handlers/test-sharing-caller";
import { createAuthHarness } from "../storage/test-memex-auth-pglite";

it("admits a guest through a live public link, but not a personal invitation or a withdrawn link", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const owner = await backend.createUser();
  const link = await backend.callFunction<CreateSharedSearchScopeOutput>(
    "create-shared-search-scope",
    {
      as: owner,
      body: { accessMode: "public_link", definition: { query: "sourdough" } },
    },
  );
  expect(link.status).toBe(200);
  const { sharedResourceId, publicToken } = link.body;
  if (!publicToken) throw new Error("Expected a public link");

  const personalId = crypto.randomUUID();
  const privateSearch = crypto.randomUUID();
  await backend.db.query(
    `insert into public.shared_resources
       (id, owner_user_id, resource_type, access_mode, metadata)
     values ($1, $2, 'search_scope', 'granted', '{}')`,
    [privateSearch, owner.id],
  );
  await backend.db.query(
    `insert into public.shared_resource_invites
       (id, shared_resource_id, invited_by_user_id, invited_email, invited_email_normalized)
     values ($1, $2, $3, $4, $4)`,
    [personalId, privateSearch, owner.id, "member@example.com"],
  );

  // The namespace runs in local mode. Use its database and resolver with
  // a self-hosted auth process so the registration switch applies.
  const pool = new Pool({
    connectionString: backend.stack.databaseUrl,
    options: "-c search_path=memex_auth,pg_catalog",
    max: 1,
  });
  onTestFinished(() => pool.end());
  let requests = 0;
  const auth = await createAuthHarness({
    pool,
    runEffect: Effect.runPromise,
    runtimeMode: "self-hosted",
    adminEmails: owner.email,
    serverlessFunctionsOrigin: backend.stack.baseUrl,
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      request.headers.set(MEMEX_API_KEY_HEADER, backend.stack.publishableKey);
      requests++;
      return fetch(request);
    },
  });
  const visit = (key: string) =>
    auth.request("/signup", {
      method: "POST",
      body: { shared_invite_key: key },
    });

  const opened = await visit(publicToken);
  expect(opened.status).toBe(200);
  const { user, access_token } = (await opened.json()) as {
    access_token: string;
    user: { id: string; is_anonymous: boolean };
  };
  onTestFinished(async () => {
    await backend.serviceClient.auth.admin.deleteUser(user.id);
  });
  expect(user.is_anonymous).toBe(true);
  expect(requests).toBe(1);
  const visitor = createSharingCaller({ backend, userId: user.id });
  await visitor.call(
    initializeUser,
    { sharedInviteKey: publicToken },
    initializeUserOptions,
  );
  const grants = await backend.db.query(
    `select role from public.shared_resource_grants
       where shared_resource_id = $1 and grantee_user_id = $2 and revoked_at is null`,
    [sharedResourceId, user.id],
  );
  expect(grants.rows).toEqual([{ role: "viewer" }]);

  const conversion = await auth.request("/user", {
    method: "PUT",
    headers: { authorization: `Bearer ${access_token}` },
    body: { email: "guest@example.com", password: "guest-password-123" },
  });
  expect(conversion.status).toBe(403);
  expect(await conversion.json()).toMatchObject({ code: "signup_disabled" });

  const invitation = await backend.callFunction("resolve-shared-invite", {
    body: { key: personalId },
  });
  expect(invitation.body).toMatchObject({
    kind: "shared_resource_invite",
    inviteId: personalId,
  });
  const personal = await visit(personalId);
  expect(personal.status).toBe(403);
  expect(await personal.json()).toMatchObject({ code: "signup_disabled" });
  expect(requests).toBe(2);

  const removed = await backend.callFunction("delete-shared-search-link", {
    as: owner,
    body: { sharedResourceId },
  });
  expect(removed.status).toBe(200);
  const withdrawn = await visit(publicToken);
  expect(withdrawn.status).toBe(403);
  expect(await withdrawn.json()).toMatchObject({ code: "signup_disabled" });
  expect(requests).toBe(3);
  const unknown = await visit(crypto.randomUUID());
  expect(unknown.status).toBe(403);
  expect(await unknown.json()).toEqual({
    code: "signup_disabled",
    message:
      "Sign-up is closed on this server. Ask the administrator to open it.",
  });
  expect(requests).toBe(4);
});
