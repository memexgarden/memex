/**
 * Sign-in with a password hash that came from the old database, with the real
 * service and database.
 */
import { randomUUID } from "node:crypto";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import { Pool } from "pg";
import { expect, it, onTestFinished } from "vitest";
import { newTestUserCredentials, resolveTestStack } from "../../core/tests";
import { jsonRequest, startMemexAuth } from "./test-memex-auth";

it("accepts an old password only when it matches and the email is confirmed", async () => {
  const { databaseUrl } = await resolveTestStack();
  const { url, adminKey } = await startMemexAuth(databaseUrl);
  const db = new Pool({ connectionString: databaseUrl, max: 1 });
  const id = randomUUID();
  onTestFinished(async () => {
    await db.query('delete from memex_auth."user" where id = $1', [id]);
    await db.end();
  });
  const { email, password } = newTestUserCredentials();
  const created = await fetch(
    `${url}/admin/users`,
    jsonRequest("POST", { id, email, password, email_confirm: true }, adminKey),
  );
  expect(created.status).toBe(200);
  await db.query(
    `update memex_auth.account
        set password = extensions.crypt($2, extensions.gen_salt('bf'))
      where "userId" = $1`,
    [id, password],
  );
  const signIn = async (attempted: string) => {
    const { status } = await fetch(
      `${url}/token?grant_type=password`,
      jsonRequest("POST", { email, password: attempted }),
    );
    const { rows } = await db.query(
      'select 1 from memex_auth.session where "userId" = $1',
      [id],
    );
    return { status, sessions: rows.length };
  };

  const wrong = await withExpectedConsoleCalls({
    expectations: [
      { method: "warn", messageIncludes: "Invalid password", maxCalls: 1 },
    ],
    run: () => signIn(`${password}-wrong`),
  });
  expect(wrong).toEqual({ status: 401, sessions: 0 });

  await db.query(
    'update memex_auth."user" set "emailVerified" = false where id = $1',
    [id],
  );
  await db.query(
    "insert into memex_auth.unconfirmed_legacy_password values ($1)",
    [id],
  );
  expect(await signIn(password)).toEqual({ status: 403, sessions: 0 });

  await db.query(
    'update memex_auth."user" set "emailVerified" = true where id = $1',
    [id],
  );
  expect(await signIn(password)).toEqual({ status: 200, sessions: 1 });
});
