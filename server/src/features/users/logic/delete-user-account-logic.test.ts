/**
 * An account deletion while one of its steps fails, on the isolated backend.
 * Stripe, PostHog and Sentry are test doubles.
 */
import { expect, onTestFinished, test } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { TestAuthAdminService } from "../../auth/services/test-auth-admin-service";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendWorkflows } from "../../core/tests/test-workflows";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { createTestTwitterBot } from "../../twitter-bot/utils/test-twitter-bot-backend";

/** An account with one note. */
async function setupAccount() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const { id } = await backend.createUser();
  await backend.db.query(
    `with note as (
       insert into public.content_entities (type, user_id, metadata)
       values ('annotation', $1, '{}') returning id
     )
     insert into public.user_content_entities (user_id, content_id)
     select $1, id from note`,
    [id],
  );
  return {
    id,
    /** Deletes the account and returns the outcome with the reports. */
    remove: async ({
      qdrantUrl = backend.stack.qdrantUrl,
      authKey = backend.stack.serviceRoleKey,
    } = {}) => {
      const { storage, services, reports } = createTestTwitterBot({
        stack: { ...backend.stack, qdrantUrl },
      });
      const { usersWorkflow } = createTestBackendWorkflows({
        db: backend.serviceClient,
        storage,
        services: {
          ...services,
          authAdmin: new TestAuthAdminService({
            authApiUrl: backend.stack.authApiUrl,
            serviceRoleKey: authKey,
          }),
          logger: new MemoryLoggerService(),
        },
        getServerTimestamp: Date.now,
      });
      const result = await runBoundaryEffect(
        usersWorkflow.deleteUserAccount.execute(id),
      ).catch((error: Error) => error.message);
      return { result, reports };
    },
    count: async () => {
      const { rows } = await backend.db.query(
        `select
           (select count(*)::int from memex_auth."user" where id = $1) as sign_ins,
           (select count(*)::int from public.user_profiles where id = $1) as profiles,
           (select count(*)::int from public.content_entities where user_id = $1) as notes,
           (select count(*)::int from public.user_content_entities where user_id = $1) as library`,
        [id],
      );
      return rows[0];
    },
  };
}

test("an account is deleted when the search index is down", async () => {
  const account = await setupAccount();
  expect(await account.count()).toEqual({
    sign_ins: 1,
    profiles: 1,
    notes: 1,
    library: 1,
  });

  const { result, reports } = await account.remove({
    // Nothing listens on this port.
    qdrantUrl: "http://127.0.0.1:1",
  });

  expect(result).toEqual({ success: true });

  expect(await account.count()).toEqual({
    sign_ins: 0,
    profiles: 0,
    notes: 0,
    library: 0,
  });
  expect(reports).toEqual([
    {
      error: expect.any(Error),
      options: {
        context: "delete-user-account:search-index",
        extras: { userId: account.id },
      },
    },
  ]);
});

test("a sign-in that cannot be deleted fails the deletion", async () => {
  const account = await setupAccount();

  const { result, reports } = await account.remove({ authKey: "wrong-key" });

  expect(result).toBe("Failed to delete user account");
  expect(await account.count()).toMatchObject({ sign_ins: 1 });
  expect(reports).toMatchObject([
    { options: { context: "delete-user-account" } },
  ]);
});
