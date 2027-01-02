import { Effect } from "effect";
import type { BackendDatabaseClient } from "~/features/core/database/database";
import { readPostgrestEffect } from "~/features/core/storage/backend-read-query";
import { readByIdsEffect } from "~/features/core/storage/read-by-ids";
import type { SharedResourceGrantRole } from "@app/common/features/sharing/types";
import { writePostgrestEffect } from "../../core/utils/postgrest-write";
import type { SharedResourceGrantRow } from "../types";

export function hasWriterGrantForViews(
  db: BackendDatabaseClient,
  params: { userId: string; viewIds: string[] },
) {
  return readByIdsEffect(params.viewIds, (ids, signal) =>
    db
      .from("shared_resource_grants")
      .select("id,shared_resources!inner(view_id)")
      .eq("grantee_user_id", params.userId)
      .eq("role", "writer")
      .is("revoked_at", null)
      .eq("shared_resources.resource_type", "view")
      .in("shared_resources.view_id", ids)
      .limit(1)
      .abortSignal(signal),
  ).pipe(Effect.map((rows) => rows.length > 0));
}

export function listActiveWriterGrantsForResource(
  db: BackendDatabaseClient,
  sharedResourceId: string,
): Effect.Effect<SharedResourceGrantRow[], unknown> {
  return readPostgrestEffect((signal) =>
    db
      .from("shared_resource_grants")
      .select("*")
      .eq("shared_resource_id", sharedResourceId)
      .eq("role", "writer")
      .is("revoked_at", null)
      .order("created_at", { ascending: true })
      .abortSignal(signal),
  );
}

export function listActiveGrantsForResources(
  db: BackendDatabaseClient,
  sharedResourceIds: string[],
): Effect.Effect<SharedResourceGrantRow[], unknown> {
  return Effect.gen(function* () {
    const ids = [
      ...new Set(
        sharedResourceIds.map((id) => id.trim()).filter((id) => id.length > 0),
      ),
    ];

    if (ids.length === 0) {
      return [];
    }

    // The order holds in a batch, and a batch has all grants of its links.
    return yield* readByIdsEffect(ids, (batch, signal) =>
      db
        .from("shared_resource_grants")
        .select("*")
        .in("shared_resource_id", batch)
        .is("revoked_at", null)
        .order("created_at", { ascending: true })
        .abortSignal(signal),
    );
  });
}

export function listActiveGrantsForResource(
  db: BackendDatabaseClient,
  sharedResourceId: string,
): Effect.Effect<SharedResourceGrantRow[], unknown> {
  return readPostgrestEffect((signal) =>
    db
      .from("shared_resource_grants")
      .select("*")
      .eq("shared_resource_id", sharedResourceId)
      .is("revoked_at", null)
      .order("created_at", { ascending: true })
      .abortSignal(signal),
  );
}

type Grantee = { sharedResourceId: string; granteeUserId: string };

export function createGrantIfMissing(
  db: BackendDatabaseClient,
  params: Grantee & { role: SharedResourceGrantRole },
): Effect.Effect<void, unknown> {
  return writePostgrestEffect(() =>
    db.from("shared_resource_grants").upsert(
      {
        shared_resource_id: params.sharedResourceId,
        grantee_user_id: params.granteeUserId,
        role: params.role,
      },
      {
        onConflict: "shared_resource_id,grantee_user_id",
        ignoreDuplicates: true,
      },
    ),
  ).pipe(Effect.asVoid);
}

/** Raises the role of an active grant. `changedBefore` skips a later grant. */
export function promoteActiveGrant(
  db: BackendDatabaseClient,
  params: Grantee & { changedBefore?: string },
): Effect.Effect<void, unknown> {
  return writePostgrestEffect(() => {
    const update = db
      .from("shared_resource_grants")
      .update({ role: "writer" })
      .eq("shared_resource_id", params.sharedResourceId)
      .eq("grantee_user_id", params.granteeUserId)
      .eq("role", "viewer")
      .is("revoked_at", null);
    return params.changedBefore == null
      ? update
      : update.lt("updated_at", params.changedBefore);
  }).pipe(Effect.asVoid);
}

/** Gives a grant back that ended before `revokedBefore`, with this role. */
export function restoreGrant(
  db: BackendDatabaseClient,
  params: Grantee & { role: SharedResourceGrantRole; revokedBefore: string },
): Effect.Effect<void, unknown> {
  return writePostgrestEffect(() =>
    db
      .from("shared_resource_grants")
      .update({ role: params.role, revoked_at: null })
      .eq("shared_resource_id", params.sharedResourceId)
      .eq("grantee_user_id", params.granteeUserId)
      .lt("revoked_at", params.revokedBefore),
  ).pipe(Effect.asVoid);
}

/** The grant, active or not, when its last change was at or after `since`. */
export function getGrantChangedSince(
  db: BackendDatabaseClient,
  params: Grantee & { since: string },
): Effect.Effect<SharedResourceGrantRow | null, unknown> {
  return readPostgrestEffect((signal) =>
    db
      .from("shared_resource_grants")
      .select("*")
      .eq("shared_resource_id", params.sharedResourceId)
      .eq("grantee_user_id", params.granteeUserId)
      .gte("updated_at", params.since)
      .abortSignal(signal)
      .maybeSingle(),
  );
}

/** A revoked invite does not count: a removal revokes the used invites. */
export function hasAcceptedInviteCreatedAfter(
  db: BackendDatabaseClient,
  params: Grantee & { createdAfter: string },
): Effect.Effect<boolean, unknown> {
  return readPostgrestEffect((signal) =>
    db
      .from("shared_resource_invites")
      .select("id")
      .eq("shared_resource_id", params.sharedResourceId)
      .eq("accepted_by_user_id", params.granteeUserId)
      .is("revoked_at", null)
      .gt("created_at", params.createdAfter)
      .limit(1)
      .abortSignal(signal),
  ).pipe(Effect.map((invites) => invites.length > 0));
}

/** Cancels the used invites first, so that a failed removal can run again. */
export function revokeAccess(
  db: BackendDatabaseClient,
  { sharedResourceId, granteeUserId }: Grantee,
): Effect.Effect<boolean, unknown> {
  return Effect.gen(function* () {
    const revoked_at = new Date().toISOString();
    yield* writePostgrestEffect(() =>
      db
        .from("shared_resource_invites")
        .update({ revoked_at })
        .eq("shared_resource_id", sharedResourceId)
        .eq("accepted_by_user_id", granteeUserId)
        .is("revoked_at", null),
    );
    const revoked = yield* writePostgrestEffect(() =>
      db
        .from("shared_resource_grants")
        .update({ revoked_at })
        .eq("shared_resource_id", sharedResourceId)
        .eq("grantee_user_id", granteeUserId)
        .is("revoked_at", null)
        .select("id"),
    );
    return revoked.length > 0;
  });
}
