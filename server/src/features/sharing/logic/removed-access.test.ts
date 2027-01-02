/** Who gets back in after the owner removes them. Storage and database are real. */
import { createHash, randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import type { SharedResourceGrantRole } from "@app/common/features/sharing/types";
import type { FunctionHandlerDeps } from "~/features/core/handlers/types";
import { runBoundaryEffect } from "~/features/core/utils/boundary-effect";
import { createViewsWorkflow } from "../../core/live/create-views-workflow";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";
import { createTestBackendServices } from "../../core/tests/test-services";
import { ViewsStorage } from "../../views/storage/views-storage";
import { SharingStorage } from "../storage/sharing-storage";
import { ClaimSharedResourceInviteLogic } from "./claim-shared-resource-invite-logic";
import { SharingLogic } from "./sharing-logic";

const TOKEN = "a-public-view-link";
const NOT_FOUND = { errorCode: "SHARED_INVITE_NOT_FOUND" };

async function setup() {
  const database = await openIsolatedDatabase();
  onTestFinished(() => database.close());
  const { db, query } = database;
  const owner = await database.createUser();
  const guest = await database.createUser();
  const sharing = new SharingStorage({ db });
  const views = new ViewsStorage({ db });
  const services = createTestBackendServices({ db });
  const viewsWorkflow = createViewsWorkflow({
    db,
    services,
    storage: {
      sharing,
      views,
      user: { getPublicUserProfilesByIds: () => Effect.succeed([]) },
    } as never,
    viewReadAccess: {
      resolveViewAccessById: () => Effect.fail(new Error("Not used")),
    },
    resolveViewExpressionContentEntityIds: async () => [],
  });
  const { view } = await runBoundaryEffect(
    viewsWorkflow.createView(
      {
        title: "Web pages",
        scope: {
          version: 1,
          expression: { type: "contentType", contentType: "web" },
        },
      },
      owner,
    ),
  );
  const sharedResourceId = randomUUID();
  await query(
    `insert into public.shared_resources
       (id, owner_user_id, resource_type, view_id, access_mode, metadata,
        public_token, public_token_hash)
     values ($1, $2, 'view', $3, 'public_link', '{}', $4, $5)`,
    [
      sharedResourceId,
      owner,
      view.id,
      TOKEN,
      createHash("sha256").update(TOKEN).digest("hex"),
    ],
  );
  const depsOf = (userId: string) =>
    ({
      userId,
      db,
      services,
      storage: { sharing },
    }) as unknown as FunctionHandlerDeps;

  return {
    query,
    sharedResourceId,
    guest,
    invite: async (role: SharedResourceGrantRole) => {
      const id = randomUUID();
      await query(
        `insert into public.shared_resource_invites
           (id, shared_resource_id, invited_by_user_id, role)
         values ($1, $2, $3, $4)`,
        [id, sharedResourceId, owner, role],
      );
      return id;
    },
    claim: (inviteId: string) =>
      runBoundaryEffect(
        new ClaimSharedResourceInviteLogic(depsOf(guest)).execute({
          input: { inviteId },
          userId: guest,
        }),
      ),
    remove: () =>
      runBoundaryEffect(
        new SharingLogic(depsOf(owner)).deleteSharedResourceGrant({
          sharedResourceId,
          granteeUserId: guest,
        }),
      ),
    openViewLink: () =>
      viewsWorkflow.joinView({ token: TOKEN, role: "viewer" }, guest),
    /** The one access row of the guest. */
    access: async () => {
      const rows = await query<{ role: string; active: boolean }>(
        `select role, revoked_at is null as active
           from public.shared_resource_grants
          where shared_resource_id = $1 and grantee_user_id = $2`,
        [sharedResourceId, guest],
      );
      return rows;
    },
  };
}

test("refuses the old invite of a removed person", async () => {
  const { invite, claim, remove, access } = await setup();
  const accepted = await invite("writer");
  const neverUsed = await invite("writer");
  await claim(accepted);
  expect(await access()).toEqual([{ role: "writer", active: true }]);

  await remove();

  await expect(claim(accepted)).rejects.toMatchObject(NOT_FOUND);
  await expect(claim(neverUsed)).rejects.toMatchObject(NOT_FOUND);
  expect(await access()).toEqual([{ role: "writer", active: false }]);
}, 60_000);

test("refuses an invite that stayed open when the person was removed earlier", async () => {
  const { invite, claim, access, query, guest } = await setup();
  const accepted = await invite("writer");
  await claim(accepted);
  // Before this rule a removal changed only the access row.
  await query(
    "update public.shared_resource_grants set revoked_at = now() where grantee_user_id = $1",
    [guest],
  );

  await expect(claim(accepted)).rejects.toMatchObject(NOT_FOUND);
  expect(await access()).toEqual([{ role: "writer", active: false }]);

  await claim(await invite("viewer"));
  expect(await claim(accepted)).toMatchObject({});
  expect(await access()).toEqual([{ role: "viewer", active: true }]);
}, 60_000);

test("lets a removed person back in with a new invite and its role", async () => {
  const { invite, claim, remove, access, sharedResourceId } = await setup();
  await claim(await invite("writer"));
  await remove();
  const next = await invite("viewer");

  expect(await claim(next)).toEqual({ sharedResourceId });
  expect(await claim(next)).toEqual({ sharedResourceId });
  expect(await access()).toEqual([{ role: "viewer", active: true }]);
}, 60_000);

test.each(["an invite", "the view link"])(
  "does not raise a re-invited viewer with an older unused invite: joined with %s",
  async (joined) => {
    const { invite, claim, openViewLink, remove, access } = await setup();
    const unused = await invite("writer");
    await (joined === "an invite"
      ? claim(await invite("writer"))
      : openViewLink());
    await remove();
    await claim(await invite("viewer"));

    await claim(unused);
    expect(await access()).toEqual([{ role: "viewer", active: true }]);

    await claim(await invite("writer"));
    expect(await access()).toEqual([{ role: "writer", active: true }]);
  },
  60_000,
);

test("raises a re-invited viewer with a newer invite that was sent before the return", async () => {
  const { invite, claim, remove, access } = await setup();
  await claim(await invite("viewer"));
  await remove();
  const first = await invite("viewer");
  const second = await invite("writer");

  await claim(first);
  expect(await access()).toEqual([{ role: "viewer", active: true }]);
  await claim(second);
  expect(await access()).toEqual([{ role: "writer", active: true }]);
}, 60_000);

test("does not restore the access of a removed person who opens a view link", async () => {
  const { openViewLink, remove, access } = await setup();
  await openViewLink();
  expect(await access()).toEqual([{ role: "viewer", active: true }]);
  await remove();

  await expect(openViewLink()).rejects.toMatchObject({
    httpStatus: 403,
    errorCode: "removed_from_view",
  });

  expect(await access()).toEqual([{ role: "viewer", active: false }]);
}, 60_000);

test("keeps the higher role of a person who opens a view link or a viewer invite", async () => {
  const { invite, claim, openViewLink, access } = await setup();
  await claim(await invite("viewer"));
  await claim(await invite("writer"));
  expect(await access()).toEqual([{ role: "writer", active: true }]);

  await openViewLink();
  await claim(await invite("viewer"));

  expect(await access()).toEqual([{ role: "writer", active: true }]);
}, 60_000);
