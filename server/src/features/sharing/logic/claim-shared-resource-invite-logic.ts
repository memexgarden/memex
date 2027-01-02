import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type {
  ClaimSharedResourceInviteInput,
  ClaimSharedResourceInviteOutput,
} from "@app/common/features/sharing/types";
import type { FunctionHandlerDeps } from "~/features/core/handlers/types";
import type { SharedResourceInviteRow } from "../types";
import { normalizeInviteEmail } from "../utils/sharing-utils";
import {
  SharedInviteCheckUnavailableError,
  SharedInviteError,
} from "../utils/shared-invite-error";
import { signInFailureCause } from "../utils/sign-in-failure-cause";

export class ClaimSharedResourceInviteLogic extends Logic<
  FunctionHandlerDeps,
  Record<string, never>
> {
  constructor(deps: FunctionHandlerDeps) {
    super({ deps, initialState: {} });
  }

  execute({
    input,
    userId,
  }: {
    input: ClaimSharedResourceInviteInput;
    userId: string;
  }): Effect.Effect<ClaimSharedResourceInviteOutput, unknown> {
    const { sharing } = this.deps.storage;
    return Effect.gen({ self: this }, function* () {
      const invite = yield* this.readClaimableInvite(input.inviteId, userId);
      if (invite.invited_email_normalized != null) {
        yield* this.requireInvitedEmail(
          invite.invited_email_normalized,
          userId,
        );
      }

      // The claim goes before the grant, so that only its account can get
      // access. When the grant fails, the same account can claim again.
      const acceptedAt =
        invite.accepted_by_user_id == null || invite.accepted_at == null
          ? yield* sharing.acceptSharedResourceInvite({
              inviteId: invite.id,
              acceptedByUserId: userId,
            })
          : invite.accepted_at;
      if (acceptedAt == null) {
        // Fails with its own reason when the owner revoked the invite.
        yield* this.readClaimableInvite(input.inviteId, userId);
        return yield* Effect.fail(
          new SharedInviteError("SHARED_INVITE_ALREADY_CLAIMED"),
        );
      }
      const hasAccess = yield* this.grantAccess(invite, userId, acceptedAt);
      if (!hasAccess) {
        return yield* Effect.fail(
          new SharedInviteError("SHARED_INVITE_NOT_FOUND"),
        );
      }
      return { sharedResourceId: invite.shared_resource_id };
    }).pipe(Effect.uninterruptible);
  }

  /**
   * False when the owner removed the person after the invite was made. Each
   * write has its own condition, so a removal at the same time wins.
   */
  private grantAccess(
    { shared_resource_id, role, created_at }: SharedResourceInviteRow,
    granteeUserId: string,
    acceptedAt: string,
  ): Effect.Effect<boolean, unknown> {
    const { sharing } = this.deps.storage;
    const grantee = { sharedResourceId: shared_resource_id, granteeUserId };
    return Effect.gen({ self: this }, function* () {
      yield* sharing.createSharedResourceGrantIfMissing({ ...grantee, role });
      yield* sharing.restoreSharedResourceGrant({
        ...grantee,
        role,
        revokedBefore: created_at,
      });
      if (role === "writer" && (yield* this.canPromote(grantee, created_at))) {
        // A removal and a new invite can come between the check and this write.
        yield* sharing.promoteActiveSharedResourceGrant({
          ...grantee,
          changedBefore: acceptedAt,
        });
      }
      return (yield* sharing.getActiveGrant(grantee)) != null;
    });
  }

  /**
   * An older invite must not raise the role of a person who came back after a
   * removal. The only writes to an active viewer grant are its insert, which
   * sets both times alike, and its restore.
   */
  private canPromote(
    grantee: { sharedResourceId: string; granteeUserId: string },
    invitedAt: string,
  ): Effect.Effect<boolean, unknown> {
    const { sharing } = this.deps.storage;
    return Effect.gen(function* () {
      const changed = yield* sharing.getSharedResourceGrantChangedSince({
        ...grantee,
        since: invitedAt,
      });
      const isRestored =
        changed != null && changed.updated_at !== changed.created_at;
      if (!isRestored) return true;
      // The owner can send a second invite before the person accepts the first.
      return !(yield* sharing.hasAcceptedInviteCreatedAfter({
        ...grantee,
        createdAfter: invitedAt,
      }));
    });
  }

  private readClaimableInvite(
    inviteId: string,
    userId: string,
  ): Effect.Effect<SharedResourceInviteRow, unknown> {
    return this.deps.storage.sharing
      .getActiveSharedResourceInviteById(inviteId)
      .pipe(
        Effect.flatMap((invite) => {
          if (invite == null) {
            return Effect.fail(
              new SharedInviteError("SHARED_INVITE_NOT_FOUND"),
            );
          }
          return invite.accepted_by_user_id == null ||
            invite.accepted_by_user_id === userId
            ? Effect.succeed(invite)
            : Effect.fail(
                new SharedInviteError("SHARED_INVITE_ALREADY_CLAIMED"),
              );
        }),
      );
  }

  private requireInvitedEmail(
    invitedEmail: string,
    userId: string,
  ): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { user, error } = yield* Effect.tryPromise({
        try: () => this.deps.services.authAdmin.getUserById(userId),
        catch: (cause) => cause,
      });
      if (error) {
        const cause = signInFailureCause(error);
        return yield* Effect.fail(
          "status" in cause && cause.status === 404
            ? new Error("Authenticated user is missing an email address", {
                cause,
              })
            : new SharedInviteCheckUnavailableError({ cause }),
        );
      }
      // A guest account has no address.
      if (!user?.email || normalizeInviteEmail(user.email) !== invitedEmail) {
        return yield* Effect.fail(
          new SharedInviteError("SHARED_INVITE_FOR_OTHER_EMAIL"),
        );
      }
    });
  }
}
