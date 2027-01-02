/**
 * A change of the reader's own X keys, on the isolated backend with the real
 * Storage and X sync. Only the answers of X are test doubles.
 */
import { expect, it } from "vitest";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import {
  createXSyncReader,
  createXSyncWorld,
  OWN_BEARER_TOKEN,
  OWN_KEYS,
  query,
  setupXSyncTests,
} from "../../x-sync/utils/test-x-sync-world";

setupXSyncTests(createTestBackend);

type World = Awaited<ReturnType<typeof createXSyncWorld>>;

/** Saves new keys. X says that they belong to `xUserId`. */
function saveNewKeys(world: World, xUserId: string) {
  const context = setupDatabaseDeps({
    services: {
      ...createTestBackendServices(),
      xOwnKeys: {
        requestAppBearerToken: async () => OWN_BEARER_TOKEN,
        getAuthenticatedAccount: async () => ({ xUserId, username: "other_x" }),
      },
    },
  });
  return context.twitterWorkflow.manageXDeveloperCredentials(
    {
      action: "save",
      credentials: {
        ...OWN_KEYS,
        accessToken: "new-token",
      },
    },
    {
      ...context,
      userId: world.userId,
      request: new Request("http://memex.test"),
      getApiUrl: () => "http://memex.test",
      // The listener calls of the real X sync reach the X double of the world.
      createXOwnKeysSyncWorkflow: (deps) => ({
        ...context.createXOwnKeysSyncWorkflow(deps),
        beforeOwnKeysChange: world.logic.beforeOwnKeysChange,
        afterOwnKeysChange: world.logic.afterOwnKeysChange,
      }),
    },
  );
}

const readStoredKeys = (userId: string) =>
  query<{ status: string; api_key_ciphertext: string }>(
    `select status, api_key_ciphertext from public.model_provider_credentials
      where user_id = $1`,
    [userId],
  );

it("refuses keys of another X account and starts the listener again with the old keys", async () => {
  const world = await createXSyncWorld({
    hasOwnKeys: true,
    enabled: ["like"],
    connection: {
      auth_mode: "own_keys",
      like_subscription_id: "subscription-9",
      own_webhook_id: "webhook-9",
      own_webhook_key: "key-9",
    },
  });
  const oldKeys = await readStoredKeys(world.userId);
  expect(oldKeys).toHaveLength(1);

  await expect(saveNewKeys(world, "x-other")).rejects.toMatchObject({
    httpStatus: 400,
    message:
      "These X API keys belong to @other_x, but X sync is connected to @reader_x. Disconnect X sync before you save them.",
  });

  expect(await readStoredKeys(world.userId)).toEqual(oldKeys);
  expect(world.xWrites().map(([name]) => name)).toEqual([
    "deleteSubscription",
    "deleteWebhook",
    "createWebhook",
    "createLikeSubscription",
  ]);
  expect(await world.connection()).toMatchObject({
    auth_mode: "own_keys",
    enabled: true,
    own_webhook_id: "webhook-1",
    like_subscription_id: "subscription-1",
  });
});

it("saves no keys and changes nothing while the X connection is unreadable", async () => {
  const world = await createXSyncWorld({
    connection: { like_subscription_id: "subscription-9" },
  });
  const readRow = () =>
    query("select * from public.x_sync_connections where user_id = $1", [
      world.userId,
    ]);
  // As after a change of the encryption key of the server.
  await query(
    `update public.x_sync_connections set refresh_token_ciphertext = 'AAAA'
      where user_id = $1`,
    [world.userId],
  );
  const before = await readRow();

  await expect(saveNewKeys(world, world.xUserId)).rejects.toMatchObject({
    httpStatus: 503,
    errorCode: "x_connection_unreadable",
    cause: expect.any(Error),
  });

  expect(await readStoredKeys(world.userId)).toEqual([]);
  expect(await readRow()).toEqual(before);
  expect(world.xWrites()).toEqual([]);
});

it("saves keys of the connected X account and moves X sync to them", async () => {
  const world = await createXSyncWorld({ connection: {} });

  await expect(saveNewKeys(world, world.xUserId)).resolves.toMatchObject({
    credential: { configured: true, valid: true },
  });

  expect(await readStoredKeys(world.userId)).toMatchObject([
    { status: "valid" },
  ]);
  expect(await world.connection()).toMatchObject({ auth_mode: "own_keys" });
});

it("saves keys of any X account when only another reader connected X sync", async () => {
  const world = await createXSyncWorld();
  const other = await createXSyncReader({ connection: {} });

  await saveNewKeys(world, "x-other");

  expect(await readStoredKeys(world.userId)).toMatchObject([
    { status: "valid" },
  ]);
  expect(await world.connection()).toBeNull();
  expect(await other.connection()).toMatchObject({ auth_mode: "memex" });
});
