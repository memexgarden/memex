/**
 * Agent actions while the X activity of their user cannot be written, on the
 * isolated backend. The functions run in the test process; only Sentry is a
 * test double.
 */
import { expect, it, onTestFinished } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { requestJson } from "../../core/tests";
import { generateTestApiKey } from "../../core/tests/test-app-paths";
import { startTestFunctionRuntime } from "../../core/tests/test-function-runtime";
import { TestBackendSentryService } from "../../error-handling/services/test-backend-sentry-service";

const LONG_AGO = "2026-01-01T00:00:00+00:00";

/** A user with an X connection whose row another session holds. */
async function setup() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const user = await backend.createUser();
  await backend.db.query(
    `insert into public.x_sync_connections
       (user_id, x_user_id, auth_mode, enabled, last_active_at, last_memex_active_at)
     values ($1, $2, 'own_keys', false, $3, $3)`,
    [user.id, `x-${user.id}`, LONG_AGO],
  );
  await backend.db.query(
    `update public.user_profiles
        set settings = settings || '{"searchResultDateFormat":{"shortDatePattern":"dd.MM."}}'
      where id = $1`,
    [user.id],
  );
  const apiKey = await generateTestApiKey(user);
  const backendSentry = new TestBackendSentryService();
  const runtime = await startTestFunctionRuntime(backend.stack, {
    backendSentry,
  });
  onTestFinished(() => runtime.close());

  const session = await backend.db.connect();
  onTestFinished(() => session.release(true));
  await session.query("begin");
  await session.query(
    "select 1 from public.x_sync_connections where user_id = $1 for update",
    [user.id],
  );
  const {
    rows: [holder],
  } = await session.query<{ pid: number }>("select pg_backend_pid() as pid");

  return {
    backend,
    user,
    reports: backendSentry.reports,
    execute: (request: { actionId: string; input: object }) =>
      requestJson<{ output: unknown }>(
        `${runtime.functionsUrl}/execute-action`,
        {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "content-type": "application/json",
          },
          body: JSON.stringify(request),
        },
      ),
    /** Ends the activity write that waits for the held row, as an operator can. */
    cancelActivityWrite: () =>
      backend.waitFor(
        async () => {
          const { rows } = await backend.db.query(
            `select pg_cancel_backend(pid) from pg_stat_activity
              where $1 = any(pg_blocking_pids(pid))`,
            [holder!.pid],
          );
          return rows.length > 0;
        },
        { description: "the blocked activity write", intervalMs: 50 },
      ),
  };
}

type World = Awaited<ReturnType<typeof setup>>;

it.each<{
  kind: string;
  request: { actionId: string; input: object };
  check: (world: World, output: unknown) => Promise<void> | void;
}>([
  {
    kind: "a write",
    request: {
      actionId: "profile.update",
      input: { displayName: "Reader", bio: "Reads a lot" },
    },
    check: async ({ backend, user }) => {
      const { rows } = await backend.db.query(
        `select display_name, bio from public.user_public_profiles
          where user_id = $1`,
        [user.id],
      );
      expect(rows).toEqual([{ display_name: "Reader", bio: "Reads a lot" }]);
    },
  },
  {
    kind: "a read",
    request: { actionId: "profile.get", input: {} },
    check: ({ user }, output) =>
      expect(output).toMatchObject({
        profilesByUserId: { [user.id]: { userId: user.id } },
      }),
  },
  {
    kind: "an account action",
    request: {
      actionId: "settings.get",
      input: { sections: ["searchResultDateFormat"] },
    },
    check: (_world, output) =>
      expect(output).toMatchObject({
        searchResultDateFormat: { config: { shortDatePattern: "dd.MM." } },
      }),
  },
])(
  "reports a failed X activity write and still runs $kind",
  async ({ request, check }) => {
    const world = await setup();

    const [answer] = await Promise.all([
      world.execute(request),
      world.cancelActivityWrite(),
    ]);

    expect(answer).toMatchObject({
      status: 200,
      body: { status: "completed", actionId: request.actionId },
    });
    await check(world, answer.body.output);
    expect(world.reports).toEqual([
      {
        error: expect.objectContaining({
          message: expect.stringContaining("record X sync activity"),
        }),
        options: {
          context: "agent-actions.touch-x-sync-activity",
          extras: { userId: world.user.id },
        },
      },
    ]);
    const { rows } = await world.backend.db.query(
      `select last_memex_active_at = $2 as unchanged
         from public.x_sync_connections where user_id = $1`,
      [world.user.id, LONG_AGO],
    );
    expect(rows).toEqual([{ unchanged: true }]);
  },
);
